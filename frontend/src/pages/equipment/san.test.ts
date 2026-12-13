import { expect, it } from "vitest"
import type { LogicalObject as Row } from "@/services/assets"
import { tracePort, parseActive, activeText, expandZone } from "./san"

function row(
  kind: string,
  name: string,
  members: string[] = [],
  attributes: Record<string, string> = {},
): Row {
  return { context: "A", fid: 10, kind, name, attributes, members }
}
const host = "10:00:00:00:00:00:00:01"
const target = "50:00:00:00:00:00:00:02"
const port = row("port", "3/12", [], { domain: "2", index: "0" })
const server = row("endpoint", host, [], {
  port: "3/12",
  role: "initiator",
  server: "db01",
  hba: "PCIe 1",
})
const npiv = row("endpoint", "1000000000000003", [], {
  port: "3/12",
  role: "initiator",
  login: "NPIV",
})
const array = row("endpoint", target, [], { role: "target", storage: "array01", port: "4/1" })
const alias = row("alias", "db_hba", ["10-00-00-00-00-00-00-01"])
const zone = row("zone", "db", ["db_hba", target])
const active = row("active_config", "cfg", ["db"])
const effective = row("effective_zone", "db", ["1000000000000001", target])
const mapping = row("mapping", "LUN 7", [host, target])
const base = [port, server, npiv, array, alias, zone, row("defined_config", "cfg", ["db"])]

it("仅定义、仅有生效名称及其他 Fabric / FID 的同名成员均不推断存储访问", () => {
  const result = tracePort(port, [
    ...base,
    active,
    { ...effective, fid: 11 },
    { ...effective, context: "B" },
    { ...mapping, fid: 11 },
  ])
  expect(result.incomplete).toBe(true)
  expect(result.paths[0]).toMatchObject({
    aliases: [alias],
    defined: [zone],
    effective: [],
    peers: [],
  })
  expect(result.paths[1]).toMatchObject({ aliases: [], defined: [], effective: [], peers: [] })
})
it("生效成员独立保留，NPIV 不继承物理端点的分区和映射", () => {
  const rows = [
    ...base.filter((r) => r !== alias),
    { ...alias, members: [npiv.name] },
    active,
    effective,
  ]
  const { paths } = tracePort(port, rows)
  expect(paths[0]).toMatchObject({
    defined: [],
    effective: [effective],
    peers: [{ peer: array, shared: [effective], volumes: [] }],
  })
  expect(paths[1]).toMatchObject({ defined: [zone], peers: [] })
  expect(tracePort(port, [...rows, mapping]).paths[0].peers[0].volumes).toEqual([mapping])
})
it("可从存储反查主机，映射本身不证明共同生效分区", () => {
  const p = row("port", "4/1")
  expect(tracePort(p, [...base, p, mapping]).paths[0].peers).toEqual([
    { peer: server, shared: [], volumes: [mapping] },
  ])
})
it("展开定义仅供人工核对，支持 Domain,Index 并拒绝未展开的生效成员", () => {
  expect(expandZone(zone, base)).toEqual([alias.members[0], target])
  const text = "db = 2,0; " + target
  const snapshot = parseActive(active, text)
  expect(activeText(snapshot[0], snapshot)).toBe(text)
  expect(tracePort(port, [...base, ...snapshot]).paths[0].effective[0].name).toBe("db")
  expect(() => parseActive(active, "db = db_hba; " + target)).toThrow()
})
