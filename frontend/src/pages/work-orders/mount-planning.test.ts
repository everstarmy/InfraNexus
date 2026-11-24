import { expect, it } from "vitest"
import type { MountPlanItem } from "@/services/work-orders"
import { planRackPositions, type RackPlanTarget } from "./mount-planning"

function device(
  id: string,
  height: number,
  rack_id: string | null = null,
  start_unit = 0,
): MountPlanItem {
  return {
    device_id: id,
    asset_code: id,
    serial_number: id,
    model_name: "",
    source_location: "",
    height_u: height,
    rack_id,
    rack_path: rack_id ?? "",
    start_unit,
    addresses: [],
  }
}

function rack(id: string, height: number, start: number, occupied: number[] = []): RackPlanTarget {
  return {
    rack: { id, path: id, height_u: height },
    start,
    units: Array.from({ length: height }, (_, index) => ({
      unit: index + 1,
      state: occupied.includes(index + 1) ? "reserved" : "free",
      available: !occupied.includes(index + 1),
    })),
  }
}

it("按设备高度寻找连续机位，保留未选设备的草稿 U 位", () => {
  const fixed = device("fixed", 1, "A", 2)
  const items = [fixed, device("tall", 3), device("medium", 2, "A", 5), device("short", 1)]
  const preview = planRackPositions(items, new Set(["tall", "medium", "short"]), [
    rack("A", 7, 1, [4, 7]),
    rack("B", 5, 2),
  ])

  expect(preview.unplaced).toEqual([])
  expect(preview.items[0]).toBe(fixed)
  expect(preview.items.slice(1).map(({ rack_id, start_unit }) => [rack_id, start_unit])).toEqual([
    ["B", 2],
    ["A", 5],
    ["A", 1],
  ])
  expect(items[1].rack_id).toBeNull()
})

it("单台设备保留精确 U 位要求，预览失败时保留原位置", () => {
  const original = device("one", 2, "A", 5)
  const preview = planRackPositions([original], new Set(["one"]), [rack("A", 8, 2, [2])])

  expect(preview.unplaced).toEqual([original])
  expect(preview.items[0]).toBe(original)
  expect(
    planRackPositions([original], new Set(["one"]), [rack("A", 8, 3, [2])]).items[0].start_unit,
  ).toBe(3)
})
