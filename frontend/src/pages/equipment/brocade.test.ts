import { brocadeModel, panelSummary } from "@/lib/brocade-models"
import { describe, expect, it } from "vitest"
import {
  linkStatuses,
  bladeRows,
  buildPanel,
  directorSlots,
  fixedRows,
  type Installed,
} from "./brocade"

function item(slot: string, name?: string): Installed {
  return { slot, kind: name ? "other" : "optical_module", model: { name } } as Installed
}
function port(name: string, attributes: Record<string, string>) {
  return { kind: "port", name, attributes, context: "", members: [] }
}

describe("Brocade 端口面", () => {
  it("只匹配明确的机型，不用端口数推断", () => {
    expect(brocadeModel("Brocade G720 64口")).toBe("G720")
    expect(brocadeModel("X7-8 Director")).toBe("X7-8")
    for (const s of ["G7300", "G720 / G730", "SNS3664E", "SNS3664 / G720", "64口"])
      expect(brocadeModel(s)).toBeUndefined()
  })
  it.each([
    ["SNS2224", "6505"],
    ["SNS2248", "6510"],
    ["SNS3096", "6520"],
    ["华为 OceanStor SNS3664", "G620"],
    ["Huawei SNS-3664", "G620"],
    ["sns 3664", "G620"],
    ["OceanStor SNS3696E", "G630"],
    ["Brocade G620", "G620"],
    ["Dell DS-6620B-V2", "G620"],
    ["IBM SAN24B-5", "6505"],
    ["HPE SN6000B", "6510"],
    ["DS-6520B", "6520"],
    ["SAN512B-7", "X7-8"],
    ["SNS3664 / G620", "G620"],
  ])("型号代码 %s 解析为 %s", (code, expected) => expect(brocadeModel(code)).toBe(expected))
  it("手动指定优先，通用视图和未知配置不启用猜测", () => {
    expect(brocadeModel("SNS3664", "G720")).toBe("G720")
    expect(brocadeModel("OEM-24", "6505")).toBe("6505")
    expect(brocadeModel("SNS3664", "GENERIC")).toBeUndefined()
    expect(brocadeModel("SNS3664", "invalid")).toBeUndefined()
    expect(brocadeModel("SNS3664", "")).toBe("G620")
  })
  it.each([
    ["6505", 24, 24],
    ["6510", 48, 48],
    ["6520", 96, 96],
    ["G610", 24, 24],
    ["G620", 52, 64],
    ["G630", 104, 128],
    ["G720", 56, 64],
    ["G730", 112, 128],
  ] as const)("%s 每个逻辑端口只对应一个物理插位", (model, count, ports) => {
    const cells = fixedRows(model).flat()
    expect(cells).toHaveLength(count)
    expect(cells.flatMap((c) => c.ports).sort((a, b) => a - b)).toEqual(
      Array.from({ length: ports }, (_, i) => i),
    )
    expect(cells[4].ports).toEqual([8])
  })
  it("第五代只生成 SFP+，各组按上四下四排列", () => {
    for (const model of ["6505", "6510", "6520"] as const) {
      const rows = fixedRows(model)
      expect(rows.flat().every((c) => c.media === "SFP+")).toBe(true)
      expect(rows[1][4].ports).toEqual([12])
      expect(panelSummary(model)).not.toContain("DD")
    }
    expect(fixedRows("6520")[2][0].ports).toEqual([48])
    expect(fixedRows("6505")[1][11].ports).toEqual([23])
  })
  it("G620 和 G720 共用前 48 口，扩展插位按实际介质拆分", () => {
    const sfp = (m: "G620" | "G720") => fixedRows(m).map((row) => row.slice(0, 24))
    expect(sfp("G620")).toEqual(sfp("G720"))
    expect(fixedRows("G620").map((r) => r.slice(-2).map((c) => c.index))).toEqual([
      [0, 2],
      [1, 3],
    ])
    expect(
      fixedRows("G630")[3]
        .slice(-2)
        .map((c) => c.ports),
    ).toEqual([
      [116, 117, 118, 119],
      [124, 125, 126, 127],
    ])
    const p = buildPanel(
      "G620",
      [item("QSFP0")],
      [port("FC-51", { Index: "156" }), port("QSFP0", { index: "25" })],
    )
    expect(p.findIndex(25)).toBeUndefined()
    expect(p.locate("FC-48")?.cell).toBe(p.locate("QSFP0")?.cell)
    expect(p.locate("QSFP-4")).toBeUndefined()
    expect(p.findIndex(156)).toMatchObject({ port: 51, cell: { modules: [item("QSFP0")] } })
    expect(p.locate("FC-51")?.cell.ports).toEqual([48, 49, 50, 51])
    expect(buildPanel("G720", []).locate("FC-51")?.cell.ports).toEqual([50, 51])
  })
  it("DD 双通道按手册分组，两路独立查询但共用光模块", () => {
    expect(
      fixedRows("G720")[0]
        .slice(-4)
        .map((c) => c.ports),
    ).toEqual([
      [48, 49],
      [50, 51],
      [56, 57],
      [58, 59],
    ])
    expect(
      fixedRows("G730")[3]
        .slice(-4)
        .map((c) => c.ports),
    ).toEqual([
      [116, 117],
      [118, 119],
      [124, 125],
      [126, 127],
    ])
    const p = buildPanel("G730", [item("FC-126")], [port("FC-127", { Index: "0" })])
    expect(p.findIndex(0)).toMatchObject({ port: 127, cell: { modules: [item("FC-126")] } })
    expect(p.locate("FC-128")).toBeUndefined()
  })
  it("X7 机箱有各自的核心槽，未知业务刀片不假定为 48 口", () => {
    expect(
      directorSlots("X7-4")
        .filter((f) => f.role === "CR")
        .map((f) => f.slot),
    ).toEqual([5, 6])
    expect(
      directorSlots("X7-8")
        .filter((f) => f.role === "CR")
        .map((f) => f.slot),
    ).toEqual([7, 8])
    const p = buildPanel("X7-4", [item("3/1"), item("SLOT-5", "CR64-8")])
    expect(p.faces[4].conflict).toBe(true)
    expect(p.faces[5].cages).toHaveLength(8)
    expect(p.remaining).toEqual([item("3/1")])
    expect(p.locate("3/1")).toBeUndefined()
    expect(p.locate("6/1")).toBeUndefined()
    expect(p.locate("6/QSFP1")?.cell.media).toBe("ICL")
  })
  it("刀片按丝印方向排布", () => {
    expect(bladeRows("FC64-48").map((r) => r[23].ports)).toEqual([[24], [0]])
    expect(bladeRows("FC64-64").map((r) => r.slice(0, 3).map((c) => c.index))).toEqual([
      [31, 30, 27],
      [29, 28, 25],
    ])
    expect(bladeRows("FC32-64")[0][0].ports).toEqual([60, 61, 62, 63])
    expect(bladeRows("SX6").map((r) => r[7].ports)).toEqual([[4], [0]])
  })
  it("区分同号端口，核对台账与采集的 Index", () => {
    const p = buildPanel(
      "X7-8",
      [item("SLOT-3", "Brocade FC64-48"), item("3/12 #108")],
      [
        port("host", { slot: "9", port: "12", index: "80", blade_model: "FC64-64" }),
        port("3/12", { port_index: "108" }),
      ],
    )
    expect(p.findIndex(108)).toMatchObject({ slot: 3, port: 12 })
    expect(p.findIndex(80)).toMatchObject({ slot: 9, port: 12 })
    expect(p.findIndex(12)).toBeUndefined()
    expect(p.locate("3/48")).toBeUndefined()
    expect(p.locate("9/48")).toBeDefined()
  })
  it("不静默合并冲突 Index 和刀片型号", () => {
    const p = buildPanel(
      "G720",
      [item("0 #67")],
      [port("0", { index: "68" }), port("1", { index: "68" })],
    )
    expect(p.findIndex(67)).toBe("conflict")
    expect(p.findIndex(68)).toBe("conflict")
    const x = buildPanel(
      "X7-8",
      [item("SLOT-3", "FC64-48")],
      [port("3/0", { blade_model: "FC64-64" })],
    )
    expect(x.faces[2].conflict).toBe(true)
    expect(x.locate("3/0")).toBeUndefined()
  })
})

describe("Brocade 物理状态灯", () => {
  it.each([
    ["Online", "online"],
    ["OFFLINE", "offline"],
    ["No_Module", "no_module"],
    ["no-module", "no_module"],
    ["No_Light", "inactive"],
    ["Disabled", "inactive"],
    ["unreported", "unknown"],
  ])("physical-states %s 优先于普通状态", (raw, want) => {
    const panel = buildPanel("G730", [], [port("0", { "physical-states": raw, state: "Offline" })])
    expect(linkStatuses(panel.faces[0].cages[0])[0]).toBe(want)
  })
  it("光模块关联与仅含 Index 的记录不能作为上线依据", () => {
    const panel = buildPanel("G730", [item("FC-00")], [port("0", { index: "0" })])
    expect(linkStatuses(panel.faces[0].cages[0])[0]).toBe("unknown")
  })
  it.each([
    ["G730", "96", "97"],
    ["G720", "48", "49"],
  ] as const)(" %s 双通道分别判断，缺失或冲突仅影响对应灯", (model, left, right) => {
    const a = port(left, { "physical-states": "online" })
    const b = port(right, { State: "Offline" })
    const states = (...records: ReturnType<typeof port>[]) =>
      linkStatuses(buildPanel(model, [], records).locate(left)!.cell)
    expect(states(a)).toEqual(["online", "unknown"])
    expect(states(b)).toEqual(["unknown", "offline"])
    expect(states(a, b)).toEqual(["online", "offline"])
    expect(states(a, b, port(right, { state: "Online" }))).toEqual(["online", "conflict"])
    expect(states(a, port(right, { state: "no_module" }))).toEqual(["online", "no_module"])
  })
  it.each([
    ["G620", 48],
    ["G630", 96],
  ] as const)("%s 的四个 QSFP 通道独立显示状态", (model, start) => {
    const panel = buildPanel(
      model,
      [],
      [
        port(String(start), { "physical-states": "online" }),
        port(String(start + 1), { state: "offline" }),
        port(String(start + 2), { state: "no_module" }),
        port("QSFP0", { state: "offline" }),
      ],
    )
    expect(linkStatuses(panel.locate("QSFP0")!.cell)).toEqual([
      "online",
      "offline",
      "no_module",
      "unknown",
    ])
  })
  it("FC32-64 的 QSFP 通道独立处理来源冲突，核心刀片仍按 ICL 插位显示", () => {
    const panel = buildPanel(
      "X7-4",
      [item("SLOT-3", "FC32-64")],
      [
        port("3/63", { state: "online" }),
        port("3/60", { state: "online" }),
        port("3/60", { state: "offline" }),
      ],
    )
    expect(linkStatuses(panel.locate("3/63")!.cell)).toEqual([
      "conflict",
      "unknown",
      "unknown",
      "online",
    ])
    expect(linkStatuses(panel.locate("5/QSFP0")!.cell)).toHaveLength(1)
  })
})
