import { afterEach, expect, it, vi } from "vitest"
import { parseTraceLabel } from "@/components/receiving/trace-label"
import { lookupTrace } from "./asset-trace"
import { assetsService, type AssetDeviceDTO, type AssetPartDetailDTO } from "./assets"
import { receiptsService } from "./receipts"

vi.mock("./api", () => ({ api: {} }))
afterEach(() => vi.restoreAllMocks())

const origin = "https://inventory.test"
const id = "01a26a0e-959f-773f-b689-4e0995e7989b"
const device = { id: "dev", asset_code: "DEV-A", serial_number: "SN-01" } as AssetDeviceDTO
const component = { id, internal_code: "PART-A", serial_number: "sn-01" } as AssetPartDetailDTO
function page<T>(items: T[], total = items.length) {
  return {
    code: 200000,
    message: "ok",
    request_id: "r",
    data: { page: 1, page_size: 100, total, items },
  }
}

it("仅提取本站白名单详情地址中的 ID，忽略链接参数", () => {
  for (const [path, kind] of [
    ["assets/components", "component"],
    ["receipts", "receipt"],
    ["arrival-orders", "order"],
    ["work-orders", "work"],
    ["assets/fc-switches", "device"],
  ]) {
    expect(
      parseTraceLabel(origin + "/" + path + "/" + id + "?next=https://external.test", origin),
    ).toEqual({ kind, id })
  }
  for (const raw of [
    "https://external.test/assets/components/" + id,
    "/users/" + id,
    "PN: not-an-asset",
    "S/N: https://external.test/",
    "S/N:",
  ]) {
    expect(parseTraceLabel(raw, origin)).toBeNull()
  }
})

it("相同序列号的设备和组件都保留，排除子串命中", async () => {
  vi.spyOn(assetsService, "listDevices").mockResolvedValue(
    page([device, { ...device, serial_number: "SN-010" }]),
  )
  vi.spyOn(assetsService, "listComponents").mockResolvedValue(page([component]))
  const label = parseTraceLabel(" S/N： sn-01 ", origin)!
  const result = await lookupTrace(label, ["component", "device"], new AbortController().signal)
  expect(result.matches).toEqual([
    { kind: "device", record: device },
    { kind: "component", record: component },
  ])
})

it("没有权限的台账和详情链接不会发出请求", async () => {
  const devices = vi.spyOn(assetsService, "listDevices")
  const receipts = vi.spyOn(receiptsService, "get")
  vi.spyOn(assetsService, "listComponents").mockResolvedValue(page([component]))
  const signal = new AbortController().signal
  expect((await lookupTrace({ search: "PART-A" }, ["component"], signal)).matches).toHaveLength(1)
  expect((await lookupTrace({ kind: "receipt", id }, ["component"], signal)).matches).toHaveLength(
    0,
  )
  expect(devices).not.toHaveBeenCalled()
  expect(receipts).not.toHaveBeenCalled()
})

it("某一台账失败时保留其他结果，明确标记截断和请求失败", async () => {
  vi.spyOn(assetsService, "listDevices").mockRejectedValue(new Error("offline"))
  vi.spyOn(assetsService, "listComponents").mockResolvedValue(page([component], 101))
  const result = await lookupTrace(
    { search: "sn-01" },
    ["device", "component"],
    new AbortController().signal,
  )
  expect(result).toEqual({
    matches: [{ kind: "component", record: component }],
    failed: ["device"],
    incomplete: ["component"],
  })
})
