import { describe, it, vi, expect } from "vitest"
import { api } from "./api"
import {
  matchReceivingPhotos,
  sendQuickEntry,
  serialRange,
  splitQuickSubmission,
} from "./quick-receiving"

describe("快捷收货", () => {
  it("保留前导零和超出 Number 精度的数字后缀", () => {
    expect(serialRange("DEV-0008", "DEV-0010")).toEqual(["DEV-0008", "DEV-0009", "DEV-0010"])
    expect(serialRange("X9007199254740992", "X9007199254740993")).toHaveLength(2)
    for (const end of ["B00001", "A01", "A00000", "A10001"])
      expect(() => serialRange("A00001", end)).toThrow()
  })
  it("照片按订单明细和完整 SN 关联，拒绝未匹配或超限的照片", () => {
    const device = {
      id: "device",
      line_id: "line",
      serial_number: "SN-0001",
      operator_id: "operator",
      photo_count: 0,
      receipt_id: null,
      version: 1,
    }
    const file = new File(["photo"], "sn-0001.JPG", { type: "image/jpeg" })
    const entries = matchReceivingPhotos(
      [file],
      [device, { ...device, id: "other", line_id: "other" }],
      "line",
    )
    expect(entries[0].command).toMatchObject({
      kind: "photo",
      device: { id: "device", serial: "SN-0001" },
      file,
    })
    expect(() => matchReceivingPhotos([file], [device], "other")).toThrow()
    expect(() => matchReceivingPhotos([file], [{ ...device, photo_count: 20 }], "line")).toThrow()
  })
  it("1200 台按设备与组件上限拆分，仅包含未入库且有照片的设备", () => {
    const rows = serialRange("SN0001", "SN1200").map((id) => ({
      id,
      serial_number: id,
      version: 3,
      line_id: "line",
      operator_id: "operator",
      photo_count: 1,
      receipt_id: null as string | null,
    }))
    rows[0].photo_count = 0
    rows[1].receipt_id = "received"
    for (const [components, limit] of [
      [16, 50],
      [100, 40],
    ]) {
      const groups = splitQuickSubmission(rows, new Map([["line", components]]))
      expect(groups).toHaveLength(Math.ceil(1198 / limit))
      expect(groups.every((group) => group.length <= limit)).toBe(true)
      expect(groups.flat().map((item) => item.id)).toEqual(rows.slice(2).map((item) => item.id))
    }
  })

  it("更新前保存的批次仍按原地址和幂等键重放", async () => {
    const receipt = { receipt_id: "existing-receipt", accepted_device_count: 1 }
    vi.mocked(api.post).mockResolvedValueOnce({ data: receipt })
    await expect(
      sendQuickEntry("order", {
        key: "old-key",
        command: { kind: "submit", items: [{ id: "device", version: 2 }] },
      }),
    ).resolves.toEqual({ receipt, issues: [] })
    expect(api.post).toHaveBeenLastCalledWith(
      "/receiving-jobs/order/submit",
      { items: [{ id: "device", version: 2 }] },
      expect.objectContaining({ headers: { "Idempotency-Key": "old-key" } }),
    )
  })

  it("单 SN 重复登记保留服务端返回的原登记人", async () => {
    const device = {
      id: "existing",
      serial_number: "SN-0001",
      line_id: "line",
      operator_id: "first-operator",
      already_registered: true,
    }
    vi.mocked(api.post).mockResolvedValueOnce({ data: device })
    const location = { warehouse_id: "warehouse", bin_id: null }
    await expect(
      sendQuickEntry("order", {
        key: "second-key",
        command: {
          kind: "scan",
          device: {
            key: "second-key",
            data: { serial_number: "sn-0001", line_id: "line", location },
          },
        },
      }),
    ).resolves.toEqual({ duplicate: device, issues: [] })
  })
})

vi.mock("./api", () => ({ api: { post: vi.fn() } }))
