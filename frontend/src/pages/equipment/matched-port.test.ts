import { expect, it } from "vitest"
import type { DevicePort } from "@/services/device-ports"
import { buildPanel, type Installed } from "./brocade"
import { matchedPort } from "./matched-port"

function port(numbers: string[]) {
  return { protocol: "FC", terminations: numbers.map((number) => ({ number })) } as DevicePort
}

it("面板只链接唯一且顺序一致的完整 FC 通道组", () => {
  const face = buildPanel("G620", []).faces[0]
  const cell = face.cages.find((c) => c.ports[0] === 48)!
  const p = port(["48", "49", "50", "51"])
  expect(matchedPort([p], face, cell)).toBe(p)
  expect(matchedPort([p, p], face, cell)).toBeUndefined()
  expect(matchedPort([port(["48", "50", "49", "51"])], face, cell)).toBeUndefined()
  expect(matchedPort([port(["48"])], face, cell)).toBeUndefined()
  expect(matchedPort([{ ...p, protocol: "Ethernet" }], face, cell)).toBeUndefined()
})

it("刀片必须与当前安装记录一致，重复槽位不跳转", () => {
  const card = {
    slot: "3",
    kind: "other",
    model: { name: "FC64-48" },
    row: { id: "allocation", part: { id: "card" } },
  } as Installed
  const face = buildPanel("X7-8", [card]).faces.find((f) => f.slot === 3)!
  const cell = face.cages[0]
  const p = { ...port(cell.ports.map(String)), part_item_id: "card", allocation_id: "allocation" }
  expect(matchedPort([p], face, cell)).toBe(p)
  expect(matchedPort([{ ...p, allocation_id: "old" }], face, cell)).toBeUndefined()
  expect(matchedPort([p], { ...face, conflict: true }, cell)).toBeUndefined()
})
