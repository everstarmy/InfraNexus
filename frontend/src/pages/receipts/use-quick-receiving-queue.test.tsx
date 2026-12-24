// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { IDBFactory } from "fake-indexeddb"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import { api } from "@/services/api"
import { openStation, queueOperation, type QueueEntry } from "@/services/quick-receiving"
import { useQuickReceivingQueue } from "./use-quick-receiving-queue"

vi.mock("@/services/api", () => ({ api: { post: vi.fn() } }))

let root: Root | undefined
let client: QueryClient | undefined

afterEach(async () => {
  await act(async () => root?.unmount())
  client?.clear()
  Reflect.deleteProperty(navigator, "onLine")
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it("恢复本机失败记录并在刷新后保留分批入库的逐台反馈", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("indexedDB", new IDBFactory())
  let connected = false
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => connected })

  const photo: QueueEntry = {
    key: "upload-key",
    command: {
      kind: "photo",
      device: { id: "photo-device", serial: "SN-PHOTO", line_id: "line" },
      file: new File(["photo"], "SN-PHOTO.jpg", { type: "image/jpeg" }),
    },
    failure: "照片上传失败",
  }
  const batch: QueueEntry = {
    key: "batch-key",
    command: {
      kind: "submit",
      partial: true,
      items: [
        { id: "ok", version: 2, serial_number: "SN-OK", line_id: "line" },
        { id: "stale", version: 3, serial_number: "SN-STALE", line_id: "line" },
      ],
    },
  }
  const db = await openStation("operator", "order")
  await queueOperation(db, "readwrite", (store) => {
    store.add(photo)
    return store.add(batch)
  })
  db.close()

  let station!: ReturnType<typeof useQuickReceivingQueue>
  function Station() {
    station = useQuickReceivingQueue("order", "operator")
    return null
  }
  async function mount() {
    client = new QueryClient()
    root = createRoot(document.createElement("div"))
    await act(async () =>
      root!.render(
        <QueryClientProvider client={client!}>
          <Station />
        </QueryClientProvider>,
      ),
    )
  }
  async function waitForStatus(check: () => void) {
    await vi.waitFor(async () => {
      await act(async () => {})
      check()
    })
  }

  await mount()
  await waitForStatus(() => {
    // The first queue snapshot can arrive while the initial sync still holds its lock.
    expect(station.error).toBe("当前离线，联网后继续同步")
    expect(station.pending).toBe(1)
    expect(station.failures).toMatchObject([
      { kind: "photo", serials: ["SN-PHOTO"], lines: ["line"] },
    ])
  })
  expect(api.post).not.toHaveBeenCalled()

  connected = true
  const receipt = { receipt_id: "receipt", accepted_device_count: 1 }
  vi.mocked(api.post).mockResolvedValueOnce({
    data: {
      receipt,
      issues: [{ item_id: "stale", reason: "VERSION_CONFLICT", message: "重新核对设备" }],
    },
  })
  await act(async () => await station.sync())
  expect(api.post).toHaveBeenCalledExactlyOnceWith(
    "/receiving-jobs/order/submit-batch",
    {
      items: [
        { id: "ok", version: 2 },
        { id: "stale", version: 3 },
      ],
    },
    expect.objectContaining({ headers: { "Idempotency-Key": "batch-key" } }),
  )
  expect(station.recentReceipts).toEqual([receipt])
  expect(station.pending).toBe(0)
  expect(station.failures[1]).toMatchObject({
    serials: ["SN-STALE"],
    issues: [{ item_id: "stale", serial_number: "SN-STALE", reason: "VERSION_CONFLICT" }],
    receipt,
  })

  vi.mocked(api.post).mockResolvedValueOnce({})
  await act(async () => {
    const failure = station.failures[0]
    const entry = await station.getFailedEntry(failure)
    if (!entry) throw new Error("missing stored photo")
    expect(entry.key).toBe("upload-key")
    await station.resolveFailure(failure, entry, { key: entry.key, command: entry.command })
  })
  await waitForStatus(() => {
    expect(station.failures).toHaveLength(1)
    expect(station.pending).toBe(0)
    expect(api.post).toHaveBeenCalledTimes(2)
  })
  expect(api.post).toHaveBeenLastCalledWith(
    "/receiving-jobs/order/items/photo-device/photos",
    expect.any(FormData),
    expect.objectContaining({
      headers: expect.objectContaining({ "Idempotency-Key": "upload-key" }),
    }),
  )

  await act(async () => root?.unmount())
  client?.clear()
  connected = false
  await mount()
  await waitForStatus(() =>
    expect(station.failures).toMatchObject([{ key: "batch-key", serials: ["SN-STALE"], receipt }]),
  )
  expect(api.post).toHaveBeenCalledTimes(2)
})
