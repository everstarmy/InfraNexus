import type { CurrentUser } from "@/services/types"
import type { Warranty } from "@/services/procurement"

export function hasProcurementRole(user: CurrentUser | null) {
  return Boolean(
    user?.is_admin ||
    user?.roles?.some((role) => role.status !== 2 && ["admin", "order-admin"].includes(role.code)),
  )
}

// Keep supplier totals as integers even beyond JavaScript's safe number range.
export function formatYuan(cents: string | number | null | undefined) {
  if (cents == null) return "金额未知"
  const digits = String(cents).padStart(3, "0")
  return "¥" + digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + digits.slice(-2)
}
export function parseUnitPrice(value: string) {
  if (!/^\d+(\.\d{1,2})?$/.test(value.trim())) return null
  const [whole, fraction = ""] = value.trim().split(".")
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"))
  return cents <= 900000000 ? cents : null
}
export function warrantyLabel(w?: Warranty) {
  return (
    [
      w?.start_date && w.end_date
        ? w.start_date + " 至 " + w.end_date
        : w?.months
          ? "验收起 " + w.months + " 个月"
          : "",
      w?.provider,
      w?.contract_no && `合同 ${w.contract_no}`,
      w?.sla && `SLA ${w.sla}`,
    ]
      .filter(Boolean)
      .join(" · ") || "未约定"
  )
}
