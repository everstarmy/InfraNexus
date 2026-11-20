// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"
import { getReceivingError, isNetworkOrUnknownError, isVersionConflict } from "@/lib/api-error"
import {
  BYTES_PER_GB,
  CAPACITY_GB_PRESETS,
  bytesToGB,
  formatBytesAsGBInput,
  gbToBytes,
  normalizeSpecPayload,
  toLocationInput,
  type SpecSchemaDTO,
} from "@/services/receiving-metadata"
import { formatCompatibleComponentLabel, formatRevisionTitle } from "@/services/receiving-models"
import { formatSpecSummary, getSpecHighlightTokens, hasAllowedAction, labelSpecField } from "./receiving-meta"
import { validateSpecAgainstSchema } from "./spec-schema-editor"

const memorySchema: SpecSchemaDTO = {
  schema_version: 1,
  fields: [
    { name: "schema_version", type: "integer", required: true, nullable: false, minimum: 1, maximum: 1 },
    { name: "capacity_bytes", type: "integer", required: true, nullable: false, unit: "bytes", minimum: 1 },
    {
      name: "memory_generation",
      type: "string",
      required: true,
      nullable: false,
      enum: ["DDR3", "DDR4", "DDR5"],
    },
    { name: "speed_mt_s", type: "integer", required: true, nullable: false, unit: "MT/s", minimum: 1 },
    { name: "ecc", type: "boolean", required: false, nullable: true },
  ],
}

describe("Receiving domain helpers", () => {
  it("combines RBAC permission with backend allowed_actions", () => {
    expect(hasAllowedAction(["update", "open"], "open", true)).toBe(true)
    expect(hasAllowedAction(["update", "open"], "open", false)).toBe(false)
    expect(hasAllowedAction(["update"], "open", true)).toBe(false)
    expect(hasAllowedAction(undefined, "open", true)).toBe(false)
  })

  it("extracts structured ReceivingError and version conflict metadata", () => {
    const err = {
      isAxiosError: true,
      response: {
        status: 409,
        data: {
          code: 409001,
          message: "内容已被修改，请重新加载后确认",
          request_id: "req-123",
          data: {
            reason: "VERSION_CONFLICT",
            current_version: 7,
          },
        },
      },
    }
    expect(isVersionConflict(err)).toBe(true)
    expect(getReceivingError(err)?.current_version).toBe(7)
    expect(isNetworkOrUnknownError(err)).toBe(false)

    const timeoutErr = { isAxiosError: true }
    expect(isNetworkOrUnknownError(timeoutErr)).toBe(true)
  })

  it("validates and normalizes dynamic spec against metadata schema", () => {
    expect(validateSpecAgainstSchema({ schema_version: 1, memory_generation: "DDR5" }, memorySchema)).toContain(
      "容量",
    )

    const valid = {
      schema_version: 1,
      capacity_bytes: "68719476736",
      memory_generation: "DDR5",
      speed_mt_s: "4800",
      ecc: true,
    }
    expect(validateSpecAgainstSchema(valid, memorySchema)).toBeNull()
    expect(normalizeSpecPayload(valid, memorySchema)).toEqual({
      schema_version: 1,
      capacity_bytes: 68719476736,
      memory_generation: "DDR5",
      speed_mt_s: 4800,
      ecc: true,
    })
  })

  it("strips read-only fields from location payload", () => {
    expect(
      toLocationInput({
        warehouse_id: "wh-1",
        bin_id: "bin-1",
        warehouse_name: "WH-A",
        bin_name: "B-1",
        path: "WH-A/B-1",
      }),
    ).toEqual({
      warehouse_id: "wh-1",
      bin_id: "bin-1",
    })
    expect(toLocationInput(null)).toBeNull()
  })

  it("formats device revision title and compatible component labels", () => {
    expect(formatRevisionTitle({ name: "512 GB 内存 / 4 盘", revision_no: 2 })).toBe("512 GB 内存 / 4 盘 · v2")
    expect(formatRevisionTitle({ name: "  ", revision_no: 1 })).toBe("v1")
    expect(formatRevisionTitle({ revision_no: 3 })).toBe("v3")
    expect(
      formatCompatibleComponentLabel({
        part_model_id: "pm-1",
        part_model_revision_id: "pr-1",
        manufacturer_id: "m-1",
        name: "Samsung DDR5 32G",
        part_no: "M321R4GA3BB0",
        kind: "memory",
        revision_no: 2,
        spec: { schema_version: 1 },
      }),
    ).toBe("Samsung DDR5 32G (M321R4GA3BB0) · v2")
  })

  it("converts capacity between GB input and bytes payload", () => {
    expect(CAPACITY_GB_PRESETS).toEqual([4, 8, 16, 32, 64, 128, 256, 512])
    expect(labelSpecField(memorySchema.fields[1])).toBe("容量 (GB)")
    expect(gbToBytes(32)).toBe(32 * BYTES_PER_GB)
    expect(gbToBytes(512)).toBe(512 * BYTES_PER_GB)
    expect(bytesToGB(68719476736)).toBe(64)
    expect(formatBytesAsGBInput(34359738368)).toBe("32")
    expect(formatBytesAsGBInput(null)).toBe("")
    expect(validateSpecAgainstSchema({ schema_version: 1, capacity_bytes: 0 }, memorySchema)).toContain("必须大于 0")
  })

  it("extracts concise configuration parameter tokens across component kinds", () => {
    expect(
      getSpecHighlightTokens({
        schema_version: 1,
        cores: 64,
        threads: 128,
        base_frequency_mhz: 2400,
        socket: "LGA4677",
      }),
    ).toEqual(["64C", "128T", "2400 MHz", "LGA4677"])

    expect(
      getSpecHighlightTokens({
        schema_version: 1,
        memory_generation: "DDR5",
        capacity_bytes: 64 * BYTES_PER_GB,
        speed_mt_s: 4800,
        ecc: true,
      }),
    ).toEqual(["DDR5", "64 GB", "4800 MT/s", "ECC"])

    expect(
      formatSpecSummary({
        schema_version: 1,
        speed_mbps: 25000,
        port_count: 2,
        protocol: "Ethernet",
      }),
    ).toBe("Ethernet · 2 口 · 25 Gbps")
  })
})
