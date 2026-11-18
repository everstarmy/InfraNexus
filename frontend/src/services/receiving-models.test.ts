import { describe, expect, it, vi } from "vitest"
import { api } from "./api"
import { deviceModelsService } from "./receiving-models"

vi.mock("./api", () => ({ api: { put: vi.fn(), post: vi.fn(), get: vi.fn() } }))

describe("device model API", () => {
  it("saves physical specs independently of purchase configurations", async () => {
    const physicalSpec = {
      mounting_type: "rack" as const,
      height_u: 2,
      rated_power_w: 800,
      spec: { schema_version: 1 },
    }
    await deviceModelsService.updatePhysicalSpec("model-id", 3, physicalSpec)
    await deviceModelsService.updateRevision("model-id", "revision-id", 6, {
      name: "256 GB 配置",
      description: "",
      standard_components: [{ part_model_revision_id: "part-id", quantity: 8, required: true }],
    })

    expect(api.put).toHaveBeenNthCalledWith(1, "/model-management/device-models/model-id/physical-spec", {
      expected_version: 3, data: physicalSpec,
    })
    expect(api.put).toHaveBeenNthCalledWith(2, "/model-management/device-models/model-id/revisions/revision-id", {
      expected_version: 6,
      data: {
        name: "256 GB 配置",
        description: "",
        standard_components: [{ part_model_revision_id: "part-id", quantity: 8, required: true }],
      },
    })
  })

  it("appends a compatibility record to the model and queries candidates for the selected configuration", async () => {
    const compatibility = { part_model_revision_id: "part-id", evidence_note: "厂商兼容清单" }
    await deviceModelsService.appendCompatibility("model-id", compatibility, "request-key")
    await deviceModelsService.listCompatibleComponents("model-id", "revision-id", { page: 1 })

    expect(api.post).toHaveBeenCalledWith("/model-management/device-models/model-id/compatibilities", compatibility, {
      headers: { "Idempotency-Key": "request-key" },
    })
    expect(api.get).toHaveBeenCalledWith("/model-management/device-models/model-id/revisions/revision-id/compatible-components", {
      params: { page: 1 }, signal: undefined,
    })
  })
})
