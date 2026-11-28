import { useMemo, useState } from "react"
import {
  AlertCircle,
  Check,
  Clock,
  Layers,
  RefreshCw,
  Server,
  Sparkles,
  Wand2,
} from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import type { RackUnit } from "@/services/locations"

export interface RackPreviewPlacement {
  startUnit: number
  heightU: number
  label: string
  sublabel?: string
  /** Distinguishes the currently focused/selected placement from other items in the same plan */
  active?: boolean
}

export type RackBlockKind = "free" | "in_use" | "reserved" | "planned" | "unavailable"

export interface RackElevationBlock {
  key: string
  kind: RackBlockKind
  /** Lower U number (physical bottom of device, 1-indexed) */
  startUnit: number
  /** Upper U number (physical top of device, inclusive) */
  endUnit: number
  heightU: number
  label: string
  sublabel?: string
  subjectId?: string | null
  orderNumber?: string
  active?: boolean
  /** True when slot is occupied by one of the devices currently being relocated */
  selfRelocatable?: boolean
}

export function formatUnitRange(startUnit: number, heightU: number): string {
  const endUnit = startUnit + Math.max(1, heightU) - 1
  const s = `U${String(startUnit).padStart(2, "0")}`
  if (heightU <= 1) return s
  return `${s}–U${String(endUnit).padStart(2, "0")}`
}

export function computeRackStats(heightU: number, units: RackUnit[]) {
  const byUnit = new Map<number, RackUnit>()
  for (const u of units) byUnit.set(u.unit, u)

  let inUse = 0
  let reserved = 0
  let free = 0
  let unavailable = 0

  for (let u = 1; u <= heightU; u++) {
    const slot = byUnit.get(u)
    if (!slot) {
      free++
    } else if (slot.available) {
      free++
    } else if (slot.state === "in_use") {
      inUse++
    } else if (slot.state === "reserved") {
      reserved++
    } else {
      unavailable++
    }
  }
  const usagePercent = heightU > 0 ? Math.round(((inUse + reserved) / heightU) * 100) : 0
  return { inUse, reserved, free, unavailable, usagePercent }
}

export function checkPlacementFit({
  startUnit,
  requiredHeightU,
  heightU,
  units,
  blockedUnits,
  allowSelfSubjectIds,
}: {
  startUnit: number
  requiredHeightU: number
  heightU: number
  units: RackUnit[]
  blockedUnits?: ReadonlySet<number>
  allowSelfSubjectIds?: ReadonlySet<string>
}): { ok: true; endUnit: number; rangeLabel: string } | { ok: false; reason: string } {
  const h = Math.max(1, requiredHeightU)
  const endUnit = startUnit + h - 1
  if (startUnit < 1 || endUnit > heightU) {
    return { ok: false, reason: `超出机柜总高度 (${heightU}U)` }
  }
  const byUnit = new Map<number, RackUnit>()
  for (const u of units) byUnit.set(u.unit, u)

  for (let u = startUnit; u <= endUnit; u++) {
    if (blockedUnits?.has(u)) {
      return { ok: false, reason: `U${String(u).padStart(2, "0")} 已被本单其他设备占用` }
    }
    const slot = byUnit.get(u)
    if (slot && !slot.available) {
      const isSelf =
        slot.state === "in_use" &&
        Boolean(slot.subject_id) &&
        Boolean(allowSelfSubjectIds?.has(slot.subject_id!))
      if (!isSelf) {
        const who = slot.device_label || (slot.state === "reserved" ? "工单预留" : "已有设备")
        return {
          ok: false,
          reason: `U${String(u).padStart(2, "0")} 不可用（${who}）`,
        }
      }
    }
  }
  return { ok: true, endUnit, rangeLabel: formatUnitRange(startUnit, h) }
}

export function findFirstAvailableStartUnit({
  heightU,
  requiredHeightU,
  units,
  blockedUnits,
  allowSelfSubjectIds,
}: {
  heightU: number
  requiredHeightU: number
  units: RackUnit[]
  blockedUnits?: ReadonlySet<number>
  allowSelfSubjectIds?: ReadonlySet<string>
}): number | null {
  const h = Math.max(1, requiredHeightU)
  for (let u = 1; u <= heightU - h + 1; u++) {
    const res = checkPlacementFit({
      startUnit: u,
      requiredHeightU: h,
      heightU,
      units,
      blockedUnits,
      allowSelfSubjectIds,
    })
    if (res.ok) return u
  }
  return null
}

/**
 * Groups raw per-U slots and live planned placements into contiguous physical chassis blocks
 * sorted top-to-bottom (highest U down to U1, matching real EIA-310 rack cabinets).
 */
export function buildRackElevationBlocks(
  heightU: number,
  units: RackUnit[],
  previewPlacements: RackPreviewPlacement[] = [],
  allowSelfSubjectIds?: ReadonlySet<string>,
): RackElevationBlock[] {
  const byUnit = new Map<number, RackUnit>()
  for (const u of units) byUnit.set(u.unit, u)

  const plannedByUnit = new Map<number, RackPreviewPlacement>()
  for (const p of previewPlacements) {
    if (p.startUnit < 1) continue
    for (let u = p.startUnit; u < p.startUnit + Math.max(1, p.heightU); u++) {
      if (u <= heightU) plannedByUnit.set(u, p)
    }
  }

  const blocks: RackElevationBlock[] = []
  let cursor = heightU

  while (cursor >= 1) {
    const planned = plannedByUnit.get(cursor)
    if (planned) {
      let bottom = cursor
      while (bottom > 1 && plannedByUnit.get(bottom - 1) === planned) {
        bottom--
      }
      blocks.push({
        key: `planned-${bottom}-${cursor}`,
        kind: "planned",
        startUnit: bottom,
        endUnit: cursor,
        heightU: cursor - bottom + 1,
        label: planned.label,
        sublabel: planned.sublabel,
        active: planned.active,
      })
      cursor = bottom - 1
      continue
    }

    const slot = byUnit.get(cursor)
    const isFree = !slot || slot.available
    if (isFree) {
      blocks.push({
        key: `free-${cursor}`,
        kind: "free",
        startUnit: cursor,
        endUnit: cursor,
        heightU: 1,
        label: "空闲",
      })
      cursor--
      continue
    }

    const kind: RackBlockKind =
      slot.state === "in_use"
        ? "in_use"
        : slot.state === "reserved"
          ? "reserved"
          : "unavailable"

    const selfRelocatable =
      kind === "in_use" &&
      Boolean(slot.subject_id) &&
      Boolean(allowSelfSubjectIds?.has(slot.subject_id!))

    // Merge consecutive units with identical state & subject_id into a single chassis block
    let bottom = cursor
    if (slot.subject_id) {
      while (bottom > 1 && !plannedByUnit.has(bottom - 1)) {
        const below = byUnit.get(bottom - 1)
        if (
          below &&
          !below.available &&
          below.state === slot.state &&
          below.subject_id === slot.subject_id
        ) {
          bottom--
        } else {
          break
        }
      }
    }

    const label =
      slot.device_label ||
      (kind === "reserved"
        ? slot.order_number
          ? `预留 · ${slot.order_number}`
          : "工单预留"
        : kind === "in_use"
          ? "已上架设备"
          : "不可用")

    blocks.push({
      key: `${kind}-${bottom}-${cursor}-${slot.subject_id ?? ""}`,
      kind,
      startUnit: bottom,
      endUnit: cursor,
      heightU: cursor - bottom + 1,
      label,
      sublabel: slot.order_number ? `单号 ${slot.order_number}` : undefined,
      subjectId: slot.subject_id,
      orderNumber: slot.order_number,
      selfRelocatable,
    })
    cursor = bottom - 1
  }

  return blocks
}

export function RackOccupancyBar({
  heightU,
  freeUnits,
  inUseUnits,
  reservedUnits,
  className,
}: {
  heightU: number
  freeUnits: number
  inUseUnits?: number
  reservedUnits?: number
  className?: string
}) {
  const safeTotal = Math.max(1, heightU)
  const used =
    inUseUnits !== undefined
      ? inUseUnits
      : Math.max(0, safeTotal - Math.max(0, freeUnits) - (reservedUnits ?? 0))
  const reserved = reservedUnits ?? 0
  const usedPct = Math.min(100, Math.round((used / safeTotal) * 100))
  const resPct = Math.min(100 - usedPct, Math.round((reserved / safeTotal) * 100))

  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
        {usedPct > 0 && <div className="h-full bg-primary" style={{ width: `${usedPct}%` }} />}
        {resPct > 0 && <div className="h-full bg-warning" style={{ width: `${resPct}%` }} />}
      </div>
    </div>
  )
}

export function RackElevation({
  rackName,
  rackSubtitle,
  heightU,
  units,
  loading = false,
  error,
  onRetry,
  onRefresh,
  isRefreshing = false,
  interactive = false,
  requiredHeightU = 1,
  selectedStartUnit,
  onSelectStartUnit,
  allowSelfSubjectIds,
  previewPlacements = [],
  blockedUnits,
  compact = false,
  maxHeightClassName,
}: {
  rackName: string
  rackSubtitle?: string
  heightU: number
  units: RackUnit[]
  loading?: boolean
  error?: unknown
  onRetry?: () => void
  onRefresh?: () => void
  isRefreshing?: boolean
  interactive?: boolean
  requiredHeightU?: number
  selectedStartUnit?: number | null
  onSelectStartUnit?: (startUnit: number) => void
  allowSelfSubjectIds?: ReadonlySet<string>
  previewPlacements?: RackPreviewPlacement[]
  blockedUnits?: ReadonlySet<number>
  compact?: boolean
  maxHeightClassName?: string
}) {
  const [filterMode, setFilterMode] = useState<"all" | "free" | "occupied">("all")
  const [hoverUnit, setHoverUnit] = useState<number | null>(null)

  const stats = useMemo(() => computeRackStats(heightU, units), [heightU, units])
  const blocks = useMemo(
    () => buildRackElevationBlocks(heightU, units, previewPlacements, allowSelfSubjectIds),
    [heightU, units, previewPlacements, allowSelfSubjectIds],
  )

  const visibleBlocks = useMemo(() => {
    if (filterMode === "all") return blocks
    if (filterMode === "free") {
      return blocks.filter(
        (b) => b.kind === "free" || b.kind === "planned" || b.selfRelocatable,
      )
    }
    return blocks.filter((b) => b.kind !== "free")
  }, [blocks, filterMode])

  const hoverCheck = useMemo(() => {
    if (!interactive || hoverUnit === null) return null
    return {
      startUnit: hoverUnit,
      endUnit: hoverUnit + Math.max(1, requiredHeightU) - 1,
      result: checkPlacementFit({
        startUnit: hoverUnit,
        requiredHeightU,
        heightU,
        units,
        blockedUnits,
        allowSelfSubjectIds,
      }),
    }
  }, [interactive, hoverUnit, requiredHeightU, heightU, units, blockedUnits, allowSelfSubjectIds])

  const firstFreeStart = useMemo(() => {
    if (!interactive) return null
    return findFirstAvailableStartUnit({
      heightU,
      requiredHeightU,
      units,
      blockedUnits,
      allowSelfSubjectIds,
    })
  }, [interactive, heightU, requiredHeightU, units, blockedUnits, allowSelfSubjectIds])

  const rowUnitPx = compact ? 22 : 28

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {/* Top Rack Cabinet Telemetry & Controls */}
      <div className="flex flex-col gap-2.5 rounded-xl border bg-surface/60 p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="inline-flex size-2 shrink-0 rounded-full bg-success" />
              <span className="truncate text-sm font-semibold text-foreground" title={rackName}>
                {rackName}
              </span>
              <Badge variant="outline" className="shrink-0 font-mono">
                {heightU}U
              </Badge>
              <Badge variant="secondary" className="shrink-0 font-mono tabular-nums">
                空闲 {stats.free}U
              </Badge>
            </div>
            {rackSubtitle && (
              <p className="truncate text-xs text-muted-foreground" title={rackSubtitle}>
                {rackSubtitle}
              </p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {interactive && firstFreeStart !== null && onSelectStartUnit && (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                onClick={() => onSelectStartUnit(firstFreeStart)}
              >
                <Wand2 data-icon="inline-start" />
                推荐 {formatUnitRange(firstFreeStart, requiredHeightU)}
              </Button>
            )}
            {onRefresh && (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="刷新机柜 U 位"
                onClick={onRefresh}
              >
                <RefreshCw className={cn(isRefreshing && "animate-spin")} />
              </Button>
            )}
          </div>
        </div>

        <RackOccupancyBar
          heightU={heightU}
          freeUnits={stats.free}
          inUseUnits={stats.inUse}
          reservedUnits={stats.reserved}
        />

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-3 text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <span className="size-2 rounded-xs bg-primary" />
              在用 <strong className="font-mono text-foreground tabular-nums">{stats.inUse}</strong>
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="size-2 rounded-xs bg-warning" />
              预留{" "}
              <strong className="font-mono text-foreground tabular-nums">{stats.reserved}</strong>
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="size-2 rounded-xs border border-border bg-background" />
              空闲 <strong className="font-mono text-foreground tabular-nums">{stats.free}</strong>
            </span>
            {previewPlacements.length > 0 && (
              <span className="inline-flex items-center gap-1">
                <span className="size-2 rounded-xs bg-success" />
                本次规划
              </span>
            )}
          </div>

          <ToggleGroup
            variant="outline"
            size="sm"
            spacing={0}
            value={[filterMode]}
            aria-label="筛选机柜 U 位视图"
            onValueChange={(vals) => {
              const next = vals[0] as "all" | "free" | "occupied" | undefined
              if (next) setFilterMode(next)
            }}
          >
            <ToggleGroupItem value="all" className="h-6 px-2 text-xs">
              全部
            </ToggleGroupItem>
            <ToggleGroupItem value="free" className="h-6 px-2 text-xs">
              空闲 ({stats.free})
            </ToggleGroupItem>
            <ToggleGroupItem value="occupied" className="h-6 px-2 text-xs">
              已占 ({stats.inUse + stats.reserved})
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        {interactive && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-background/80 px-2.5 py-1.5 text-xs">
            <span className="text-muted-foreground">
              {hoverCheck ? (
                hoverCheck.result.ok ? (
                  <span className="font-medium text-success">
                    点击将放置于 {hoverCheck.result.rangeLabel}（{requiredHeightU}U）
                  </span>
                ) : (
                  <span className="font-medium text-destructive">
                    无法放置于 U{String(hoverCheck.startUnit).padStart(2, "0")}：
                    {hoverCheck.result.reason}
                  </span>
                )
              ) : selectedStartUnit ? (
                <span>
                  当前起始位：
                  <strong className="font-mono text-foreground">
                    {formatUnitRange(selectedStartUnit, requiredHeightU)}
                  </strong>
                  （点击下方任意空闲 U 位可切换）
                </span>
              ) : (
                `点击下方空闲 U 位选定起始位置（需连续 ${requiredHeightU}U）`
              )}
            </span>
          </div>
        )}
      </div>

      {/* Rack Elevation Body */}
      {loading ? (
        <div className="flex flex-col gap-1.5 rounded-xl border bg-card p-3">
          {Array.from({ length: 10 }, (_, idx) => (
            <Skeleton key={idx} className="h-6 w-full rounded" />
          ))}
        </div>
      ) : error ? (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertDescription className="flex items-center justify-between gap-2 text-xs">
            <span>机柜 U 位占用数据加载失败</span>
            {onRetry && (
              <Button type="button" size="xs" variant="outline" onClick={onRetry}>
                重试
              </Button>
            )}
          </AlertDescription>
        </Alert>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border bg-card shadow-2xs">
          {/* Cabinet Top Rail */}
          <div className="flex items-center justify-between border-b bg-muted/60 px-3 py-1.5 font-mono text-[11px] font-medium text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <Layers className="size-3" />
              顶部 U{String(heightU).padStart(2, "0")}
            </span>
            <span>EIA-310 立面视图</span>
          </div>

          <div
            className={cn(
              "divide-y divide-border/50 overflow-y-auto",
              maxHeightClassName ?? "max-h-[460px]",
            )}
            onMouseLeave={() => setHoverUnit(null)}
          >
            {visibleBlocks.map((block) => {
              const isInHoverRange =
                hoverCheck !== null &&
                block.startUnit <= hoverCheck.endUnit &&
                block.endUnit >= hoverCheck.startUnit
              const isSelectedStart =
                interactive &&
                selectedStartUnit != null &&
                block.startUnit <= selectedStartUnit + Math.max(1, requiredHeightU) - 1 &&
                block.endUnit >= selectedStartUnit

              const canClickBlock =
                interactive &&
                Boolean(onSelectStartUnit) &&
                (block.kind === "free" || block.kind === "planned" || block.selfRelocatable)

              const minHeight = Math.max(rowUnitPx, block.heightU * rowUnitPx)

              const rangeText = formatUnitRange(block.startUnit, block.heightU)

              const handleSelectBlock = () => {
                if (!canClickBlock || !onSelectStartUnit) return
                const check = checkPlacementFit({
                  startUnit: block.startUnit,
                  requiredHeightU,
                  heightU,
                  units,
                  blockedUnits,
                  allowSelfSubjectIds,
                })
                if (check.ok) {
                  onSelectStartUnit(block.startUnit)
                }
              }

              const rowContent = (
                <div
                  style={{ minHeight }}
                  className={cn(
                    "group relative flex items-stretch text-xs transition-colors",
                    block.kind === "free" && "bg-background hover:bg-primary/5",
                    block.kind === "in_use" && "bg-primary/[0.06]",
                    block.kind === "reserved" && "bg-warning/10",
                    block.kind === "planned" &&
                      (block.active
                        ? "bg-success/15 ring-1 ring-inset ring-success/50"
                        : "bg-primary/12 ring-1 ring-inset ring-primary/35"),
                    block.kind === "unavailable" && "bg-muted/70 opacity-75",
                    isInHoverRange &&
                      hoverCheck?.result.ok &&
                      "bg-success/15 ring-1 ring-inset ring-success/60",
                    isInHoverRange &&
                      hoverCheck &&
                      !hoverCheck.result.ok &&
                      "bg-destructive/15 ring-1 ring-inset ring-destructive/60",
                    isSelectedStart &&
                      block.kind === "free" &&
                      "bg-primary/10 ring-1 ring-inset ring-primary/50",
                    canClickBlock && "cursor-pointer",
                  )}
                  onMouseEnter={() => {
                    if (interactive) setHoverUnit(block.startUnit)
                  }}
                  onClick={block.kind === "free" ? undefined : handleSelectBlock}
                >
                  {/* Left Mounting Rail U-Number Ticks */}
                  <div className="flex w-11 shrink-0 flex-col justify-between border-r bg-muted/35 px-1.5 py-0.5 text-right font-mono text-[10px] font-semibold text-muted-foreground tabular-nums select-none">
                    <span>{String(block.endUnit).padStart(2, "0")}</span>
                    {block.heightU > 1 && (
                      <span className="opacity-70">{String(block.startUnit).padStart(2, "0")}</span>
                    )}
                  </div>

                  {/* Left Status Color Bar */}
                  <div
                    className={cn(
                      "w-1 shrink-0",
                      block.kind === "in_use" && "bg-primary",
                      block.kind === "reserved" && "bg-warning",
                      block.kind === "planned" && (block.active ? "bg-success" : "bg-primary"),
                      block.kind === "unavailable" && "bg-muted-foreground/40",
                      block.kind === "free" && "bg-transparent",
                    )}
                  />

                  {/* Main Chassis Slot Content */}
                  <div className="flex min-w-0 flex-1 items-center justify-between gap-2 px-2.5 py-1">
                    {block.kind === "free" ? (
                      <div className="flex min-w-0 flex-1 items-center gap-2 text-muted-foreground/75">
                        <span className="h-px flex-1 border-t border-dashed border-border/70" />
                        <span className="shrink-0 text-[11px] group-hover:text-primary">
                          {isInHoverRange && hoverCheck?.result.ok
                            ? `放置 ${hoverCheck.result.rangeLabel}`
                            : "空闲"}
                        </span>
                        <span className="h-px flex-1 border-t border-dashed border-border/70" />
                      </div>
                    ) : (
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        {block.kind === "in_use" && (
                          <Server className="size-3.5 shrink-0 text-primary" />
                        )}
                        {block.kind === "reserved" && (
                          <Clock className="size-3.5 shrink-0 text-warning" />
                        )}
                        {block.kind === "planned" && (
                          <Sparkles
                            className={cn(
                              "size-3.5 shrink-0",
                              block.active ? "text-success" : "text-primary",
                            )}
                          />
                        )}
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate font-medium text-foreground">
                            {block.label}
                          </span>
                          {block.sublabel && (
                            <span className="truncate text-[11px] text-muted-foreground">
                              {block.sublabel}
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="flex shrink-0 items-center gap-1.5">
                      {block.kind !== "free" && (
                        <Badge
                          variant={
                            block.kind === "planned"
                              ? "default"
                              : block.kind === "reserved"
                                ? "outline"
                                : "secondary"
                          }
                          className={cn(
                            "font-mono",
                            block.kind === "reserved" && "border-warning/50 text-warning",
                            block.kind === "planned" &&
                              block.active &&
                              "bg-success text-success-foreground",
                          )}
                        >
                          {block.kind === "planned"
                            ? `规划 ${block.heightU}U`
                            : block.kind === "reserved"
                              ? `预留 ${block.heightU}U`
                              : block.selfRelocatable
                                ? `本单迁出 ${block.heightU}U`
                                : `${block.heightU}U`}
                        </Badge>
                      )}
                      {isSelectedStart && block.kind === "free" && (
                        <Check className="size-3.5 text-primary" />
                      )}
                    </div>
                  </div>
                </div>
              )

              if (block.kind === "free") {
                return (
                  <button
                    key={block.key}
                    type="button"
                    disabled={!canClickBlock}
                    aria-label={`U${block.startUnit} 空闲槽位`}
                    onClick={handleSelectBlock}
                    className="block w-full text-left focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    {rowContent}
                  </button>
                )
              }

              return (
                <Tooltip key={block.key}>
                  <TooltipTrigger render={<div />}>{rowContent}</TooltipTrigger>
                  <TooltipContent side="left" className="max-w-xs">
                    <div className="flex flex-col gap-0.5 text-xs">
                      <span className="font-mono font-semibold">
                        {rangeText}（{block.heightU}U）
                      </span>
                      <span>{block.label}</span>
                      {block.sublabel && <span className="opacity-80">{block.sublabel}</span>}
                    </div>
                  </TooltipContent>
                </Tooltip>
              )
            })}
          </div>

          {/* Cabinet Base Footer */}
          <div className="flex items-center justify-between border-t bg-muted/60 px-3 py-1 font-mono text-[11px] text-muted-foreground">
            <span>底部 U01</span>
            <span>使用率 {stats.usagePercent}%</span>
          </div>
        </div>
      )}
    </div>
  )
}
