// @vitest-environment happy-dom
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { IDBFactory } from "fake-indexeddb"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  openStation,
  queueOperation,
  sendQuickEntry,
  type QueueEntry,
} from "@/services/quick-receiving"
import { CameraReceivingDialog } from "./camera-receiving-dialog"

const { decode, get, post } = vi.hoisted(() => ({ decode: vi.fn(), get: vi.fn(), post: vi.fn() }))
vi.mock("@/services/api", () => ({ api: { get, post } }))
vi.mock("@/components/barcode-scanner/barcode-reader", () => ({ createBarcodeReader: () => decode }))

const warehouse = { warehouse_id: "warehouse", bin_id: null }

describe("手机连续收货", () => {
  let root: ReturnType<typeof createRoot>
  let host: HTMLDivElement
  let db: IDBDatabase
  let queryClient: QueryClient
  let frame: string
  let camera: ReturnType<typeof vi.fn>
  let track: EventTarget & { stop: ReturnType<typeof vi.fn> }
  let enqueue: ReturnType<typeof vi.fn<(entries: QueueEntry[]) => Promise<void>>>

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    vi.stubGlobal("indexedDB", new IDBFactory())
    db = await openStation("operator", "order")
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    queryClient = new QueryClient()
    frame = "SN-A0001"
    decode.mockImplementation(() => frame)
    get.mockResolvedValue({ data: { items: [] } })
    track = Object.assign(new EventTarget(), { stop: vi.fn() })
    const stream = Object.assign(new MediaStream(), {
      getTracks: () => [track],
      getVideoTracks: () => [track],
    })
    camera = vi.fn().mockResolvedValue(stream)
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: camera },
    })
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue()
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done, type) => {
      done(new Blob([frame], { type }))
    })
    enqueue = vi.fn(async (entries) => {
      await queueOperation(db, "readwrite", (store) => {
        const requests = entries.map((entry) => store.add(entry))
        return requests[requests.length - 1]
      })
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    queryClient.clear()
    db.close()
    host.remove()
    onlineManager.setOnline(true)
    Reflect.deleteProperty(navigator, "mediaDevices")
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  async function open() {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <CameraReceivingDialog
            order="order"
            orderState="open"
            operatorNames={new Map([["other", "另一位登记员"]])}
            line="line"
            lineName="#1 R760"
            location={warehouse}
            db={db}
            pending={0}
            syncIssue={undefined}
            enqueue={enqueue}
            onClose={() => root.render(null)}
          />
        </QueryClientProvider>,
      ),
    )
    Object.defineProperties(document.querySelector("video")!, {
      readyState: { value: 4 },
      videoWidth: { value: 1920 },
      videoHeight: { value: 1080 },
    })
    await advance(360)
  }

  async function advance(ms: number) {
    await act(async () => vi.advanceTimersByTimeAsync(ms))
  }

  async function press(label: string) {
    const button = Array.from(document.querySelectorAll("button")).find(
      (el) => el.textContent?.trim() === label,
    )
    expect(button?.disabled).toBe(false)
    await act(async () => button?.click())
  }

  it("连续收货不锁定网址，移开后可以扫设备 SN", async () => {
    frame = "https://example.test/product"
    await open()
    expect(document.body.textContent).toContain("这是网址")
    expect(get).not.toHaveBeenCalled()
    decode.mockReturnValue(null)
    await advance(600)
    expect(document.body.textContent).not.toContain("这是网址")
    decode.mockReturnValue("SN-VALID")
    await advance(600)
    expect(document.querySelector("strong")?.textContent).toBe("SN-VALID")
    expect(document.body.textContent).not.toContain("这是网址")
  })

  it("多个码入镜时等待点选，选中的 SN 只在拍照后入队", async () => {
    decode.mockReturnValue({
      image: "data:image/png;base64,AA==",
      aspectRatio: 1.5,
      candidates: [
        { text: "SN-A0001", format: "QRCode", x: 0.25, y: 0.5, width: 0.2, height: 0.2 },
        { text: "SN-B0002", format: "Code128", x: 0.75, y: 0.5, width: 0.2, height: 0.2 },
      ],
    })
    await open()
    expect(document.body.textContent).toContain("识别到 2 个码")
    expect(get).not.toHaveBeenCalled()
    await press("2")
    expect(document.querySelector("strong")?.textContent).toBe("SN-B0002")
    expect(enqueue).not.toHaveBeenCalled()
    await press("拍照并扫下一台")
    expect(enqueue.mock.calls[0][0][0].command).toMatchObject({
      device: { data: { serial_number: "SN-B0002" } },
    })
  })

  it("锁定已识别的 SN，照片入队后继续扫码，并将两张照片分别上传", async () => {
    await open()
    expect(camera).toHaveBeenCalledWith(
      expect.objectContaining({
        audio: false,
        video: expect.objectContaining({ facingMode: { ideal: "environment" } }),
      }),
    )
    expect(document.body.textContent).toContain("当前设备 SN")

    let finishWrite!: () => void
    const commit = new Promise<void>((resolve) => {
      finishWrite = resolve
    })
    enqueue.mockImplementationOnce(() => commit)
    await press("拍照并扫下一台")
    frame = "SN-B0002"
    await advance(900)
    expect(document.body.textContent).toContain("正在保存…")
    expect(document.body.textContent).toContain("SN-A0001")
    expect(enqueue).toHaveBeenCalledTimes(1)
    const first = enqueue.mock.calls[0][0][0]

    frame = "SN-A0001"
    await act(async () => finishWrite())
    await advance(900)
    expect(document.body.textContent).toContain("请将设备 SN 的条码或二维码对准画面中央")
    expect(document.body.textContent).not.toContain("当前设备 SN")
    frame = "SN-B0002"
    await advance(360)
    await press("拍照并扫下一台")
    await advance(50)
    const second = enqueue.mock.calls[1][0][0]
    for (const [entry, serial, itemID] of [
      [first, "SN-A0001", "item-a"],
      [second, "SN-B0002", "item-b"],
    ] as const) {
      expect(entry.command).toMatchObject({
        kind: "photo",
        device: { data: { serial_number: serial, line_id: "line", location: warehouse } },
        file: { name: serial + ".jpg", type: "image/jpeg" },
      })
      if (entry.command.kind !== "photo") throw new Error("expected camera photo")
      expect(await entry.command.file.text()).toBe(serial)
      post.mockResolvedValueOnce({ data: { id: itemID } }).mockResolvedValueOnce({})
      await sendQuickEntry("order", entry)
      const [path, body, config] = post.mock.lastCall!
      expect(path).toBe(`/receiving-jobs/order/items/${itemID}/photos`)
      expect(body.get("file")).toBeInstanceOf(File)
      expect(config.headers["Idempotency-Key"]).toBe(entry.key)
    }
    await press("结束连收")
    expect(track.stop).toHaveBeenCalledOnce()
  })

  it("本机保存失败时保留原照片和 SN，重试后才继续识别", async () => {
    await open()
    enqueue.mockRejectedValueOnce(new DOMException("Full", "QuotaExceededError"))
    await press("拍照并扫下一台")
    expect(document.body.textContent).toContain("照片尚未保存")
    frame = "SN-B0002"
    await advance(540)
    expect(document.body.textContent).not.toContain("SN-B0002")
    await press("重试保存并继续")
    await advance(50)
    expect(enqueue.mock.calls[1][0][0]).toEqual(enqueue.mock.calls[0][0][0])
    expect(document.body.textContent).toContain("已保存 SN-A0001 的验收照片")
  })

  it("再次扫到已拍过的设备时提示服务器照片数，并可跳过设备", async () => {
    get.mockResolvedValue({ data: { items: [{ id: "item", photo_count: 2, receipt_id: null }] } })
    await open()
    await advance(50)
    expect(get).toHaveBeenCalledWith(
      "/receiving-jobs/order/items",
      expect.objectContaining({
        params: { page: 1, page_size: 1, line_id: "line", serial_number: "SN-A0001" },
      }),
    )
    expect(document.body.textContent).toContain("服务端已有 2 张验收照片")
    await press("跳过，扫下一台")
    await advance(360)
    expect(enqueue).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain("当前设备 SN")
  })

  it("离线拍照后重新进入仍能识别本机队列中的同一 SN", async () => {
    onlineManager.setOnline(false)
    await open()
    expect(document.body.textContent).toContain("已有照片数量待联网核对")
    await press("拍照并扫下一台")
    expect(await queueOperation(db, "readonly", (store) => store.count())).toBe(1)
    await press("结束连收")

    frame = "sn-a0001"
    await open()
    await advance(50)
    expect(document.body.textContent).toContain("本机已为此 SN 留存过照片")
    expect(get).not.toHaveBeenCalled()
    await press("跳过，扫下一台")
    expect(enqueue).toHaveBeenCalledOnce()
  })

  it("补拍另一位操作员已登记的设备，断网时可识别同 SN 的本机照片", async () => {
    get.mockResolvedValue({
      data: {
        items: [
          {
            id: "existing",
            serial_number: "SN-A0001",
            line_id: "line",
            photo_count: 0,
            receipt_id: null,
            operator_id: "other",
          },
        ],
      },
    })
    await open()
    await advance(50)
    expect(document.body.textContent).toContain("已登记，服务端已有 0 张验收照片")
    expect(document.body.textContent).toContain("登记人 另一位登记员")
    await press("拍照并扫下一台")
    await act(async () => await enqueue.mock.results[0].value)
    const entry = enqueue.mock.calls[0][0][0]
    expect(entry.command).toMatchObject({
      kind: "photo",
      device: { id: "existing", serial: "SN-A0001", line_id: "line" },
    })
    post.mockResolvedValueOnce({})
    await sendQuickEntry("order", entry)
    expect(post).toHaveBeenCalledExactlyOnceWith(
      "/receiving-jobs/order/items/existing/photos",
      expect.any(FormData),
      expect.objectContaining({
        headers: expect.objectContaining({ "Idempotency-Key": entry.key }),
      }),
    )
    await press("结束连收")
    queryClient.clear()
    onlineManager.setOnline(false)
    await open()
    expect(document.body.textContent).toContain("本机已为此 SN 留存过照片")
  })

  it("切到后台时关闭摄像头，返回后保留当前待拍设备", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get")
    await open()
    visibility.mockReturnValue("hidden")
    await act(async () => document.dispatchEvent(new Event("visibilitychange")))
    expect(track.stop).toHaveBeenCalledOnce()
    expect(document.body.textContent).toContain("摄像头已暂停")
    visibility.mockReturnValue("visible")
    await act(async () => document.dispatchEvent(new Event("visibilitychange")))
    expect(camera).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain("SN-A0001")
    expect(document.body.textContent).toContain("拍照并扫下一台")
  })
})
