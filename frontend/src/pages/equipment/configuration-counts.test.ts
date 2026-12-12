import { expect, it } from "vitest"
import { configurationCounts } from "./configuration-counts"

it("分别统计实收、验收装机和当前在位，保留计划缺件及同类不同版本的换件", () => {
  const memory = { part_model_revision_id: "v1", snapshot: { name: "内存" } }
  expect(
    configurationCounts(
      [
        { part_model_revision_id: "v1", quantity: 2 },
        { part_model_revision_id: "v3", quantity: 1 },
      ],
      [
        { ...memory, original_placement: "stored" },
        { ...memory, original_placement: "installed" },
      ],
      [{ revision_id: "v2", name: "内存", quantity: 1 }],
    ),
  ).toMatchObject([
    { id: "v1", planned: 2, received: 2, installed: 1, current: 0 },
    { id: "v3", planned: 1, received: 0, installed: 0, current: 0 },
    { id: "v2", planned: 0, received: 0, installed: 0, current: 1 },
  ])
})
