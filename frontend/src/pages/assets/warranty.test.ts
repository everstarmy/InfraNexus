import { describe, expect, it } from "vitest"
import { formatWarrantyExport, getWarrantyMeta } from "./warranty"

describe("getWarrantyMeta", () => {
  const ref = new Date(2026, 5, 15, 10, 0, 0) // 2026-06-15 local time

  it("handles unset and months-only warranties", () => {
    expect(getWarrantyMeta(undefined, ref)).toEqual({
      kind: "unset",
      label: "未约定",
      detail: undefined,
      variant: "outline",
    })

    expect(getWarrantyMeta({ months: 36, provider: "原厂维保" }, ref)).toEqual({
      kind: "months_only",
      label: "验收起 36 个月",
      detail: "原厂维保",
      variant: "outline",
    })
  })

  it("classifies expired, pending, expiring soon, and active warranties", () => {
    expect(getWarrantyMeta({ end_date: "2026-06-14", provider: "厂商A" }, ref)).toMatchObject({
      kind: "expired",
      label: "已到期",
      detail: "2026-06-14 到期 · 厂商A",
      variant: "destructive",
    })

    expect(
      getWarrantyMeta({ start_date: "2026-07-01", end_date: "2029-06-30" }, ref),
    ).toMatchObject({
      kind: "pending",
      label: "待生效",
      detail: "2026-07-01 生效 · 2029-06-30 到期",
      variant: "outline",
    })

    expect(getWarrantyMeta({ end_date: "2026-06-15" }, ref)).toMatchObject({
      kind: "expiring_soon",
      label: "今日到期",
      detail: "2026-06-15 到期",
    })

    expect(getWarrantyMeta({ end_date: "2026-07-10" }, ref)).toMatchObject({
      kind: "expiring_soon",
      label: "25 天后到期",
      detail: "2026-07-10 到期",
    })

    expect(getWarrantyMeta({ end_date: "2027-01-01" }, ref)).toMatchObject({
      kind: "active",
      label: "在保",
      detail: "2027-01-01 到期",
      variant: "secondary",
    })
  })

  it("formats export text cleanly", () => {
    expect(formatWarrantyExport({ end_date: "2027-01-01", provider: "戴尔" }, ref)).toBe(
      "在保 (2027-01-01 到期 · 戴尔)",
    )
    expect(formatWarrantyExport(undefined, ref)).toBe("未约定")
  })
})
