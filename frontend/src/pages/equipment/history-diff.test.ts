import { describe, it, expect } from "vitest"
import { differences, observed, installed, configuration } from "./history-diff"
import type { Part, Unit, ConfigVersion } from "@/services/device-history"
describe("设备履历", () => {
  it("同一毫秒内按实际装拆记录还原，交接点只显示新件", () => {
    const at = "2026-11-01T00:00:00.000123Z"
    const rows = [
      { id: "a", recorded_at: "2026-11-01T00:00:00Z", ended_at: at },
      { id: "b", recorded_at: at },
    ] as Part[]
    expect(installed(rows, "2026-11-01T00:00:00.000122Z")[0].id).toBe("a")
    expect(installed(rows, at)).toEqual([rows[1]])
    expect(installed(rows, "")).toEqual([rows[1]])
  })
  it("换件产生拆入两条记录，移位和属性变更保留身份", () => {
    const unit: Unit = { kind: "fan", serial: "F", model: "X", slot: "1", revision: "1" }
    const compare = (p: Partial<Unit>) =>
      differences(observed([unit]), observed([{ ...unit, ...p }]))
    expect(compare({ serial: "G" })).toHaveLength(2)
    expect(compare({ slot: "2" })).toHaveLength(1)
    expect(compare({ revision: "2" })).toHaveLength(1)
    expect(
      observed([
        { ...unit, serial: "" },
        { ...unit, serial: "", slot: "2" },
      ]).size,
    ).toBe(2)
  })
  it("分区同名时按 Fabric 分别比较", () => {
    const v = {
      snapshot: {
        firmware: "9",
        objects: [1, 2].map((fid) => ({
          fid,
          name: "Z",
          kind: "zone",
          members: ["a"],
          context: "",
        })),
      },
    } as ConfigVersion
    const before = configuration(v)
    v.snapshot!.objects[1].members = ["b"]
    const diff = differences(before, configuration(v))
    expect(diff).toHaveLength(1)
    expect(diff[0].key).toContain("FID 2")
  })
})
