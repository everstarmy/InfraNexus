import { differenceInCalendarDays, format, isValid, parseISO } from "date-fns"
import type { Warranty } from "@/services/procurement"

export type WarrantyStatusKind =
  | "unset"
  | "months_only"
  | "pending"
  | "active"
  | "expiring_soon"
  | "expired"

export interface WarrantyDisplayMeta {
  kind: WarrantyStatusKind
  label: string
  detail?: string
  variant: "default" | "secondary" | "outline" | "destructive"
  className?: string
}

/**
 * Compute warranty status using local calendar dates to avoid UTC day-boundary drift.
 */
export function getWarrantyMeta(
  warranty?: Warranty,
  referenceDate: Date = new Date(),
): WarrantyDisplayMeta {
  const today = format(referenceDate, "yyyy-MM-dd")
  const provider = warranty?.provider?.trim()

  if (!warranty?.end_date) {
    if (warranty?.months) {
      return {
        kind: "months_only",
        label: `验收起 ${warranty.months} 个月`,
        detail: provider || undefined,
        variant: "outline",
        className: "border-border/80 bg-muted/50 text-muted-foreground",
      }
    }
    return {
      kind: "unset",
      label: "未约定",
      detail: provider || undefined,
      variant: "outline",
      className: "border-dashed border-border/80 text-muted-foreground",
    }
  }

  const endDateStr = warranty.end_date
  const detailParts = [endDateStr]
  if (provider) detailParts.push(provider)

  if (endDateStr < today) {
    return {
      kind: "expired",
      label: "已到期",
      detail: detailParts.join(" · "),
      variant: "outline",
      className: "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300",
    }
  }

  if (warranty.start_date && warranty.start_date > today) {
    return {
      kind: "pending",
      label: "待生效",
      detail: [`${warranty.start_date} ~ ${endDateStr}`, provider].filter(Boolean).join(" · "),
      variant: "outline",
      className: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
    }
  }

  const parsedEnd = parseISO(endDateStr)
  if (isValid(parsedEnd)) {
    const remainingDays = differenceInCalendarDays(parsedEnd, referenceDate)
    if (remainingDays <= 30) {
      return {
        kind: "expiring_soon",
        label: remainingDays === 0 ? "今日到期" : `${remainingDays} 天后到期`,
        detail: detailParts.join(" · "),
        variant: "outline",
        className: "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300",
      }
    }
  }

  return {
    kind: "active",
    label: "在保",
    detail: detailParts.join(" · "),
    variant: "outline",
    className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  }
}

export function formatWarrantyExport(
  warranty?: Warranty,
  referenceDate: Date = new Date(),
): string {
  const meta = getWarrantyMeta(warranty, referenceDate)
  return meta.detail ? `${meta.label} (${meta.detail})` : meta.label
}
