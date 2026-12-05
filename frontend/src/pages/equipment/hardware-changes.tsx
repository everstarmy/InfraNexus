import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  ArrowRight,
  Clock,
  GitCompareArrows,
  History,
  Layers,
  Minus,
  Plus,
  Wrench,
} from "lucide-react"
import { Link, useNavigate } from "react-router-dom"
import { AssetStatusBadge, labelComponentKind } from "@/components/receiving/receiving-meta"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { fetchAllPages } from "@/lib/fetch-all-pages"
import { formatDateTime } from "@/lib/format"
import { queryKeys } from "@/lib/query-keys"
import { DeviceRepairs } from "@/pages/assets/device-repairs"
import { buildInitialWorkOrderTasks } from "@/pages/assets/server-work-actions"
import { assetsService, type ConfigurationDiffKind } from "@/services/assets"
import { useAuth } from "@/stores/auth-context"
import { BaselineComparisonChart } from "./equipment-charts"
import type { Device } from "./equipment-data"

const DIFF_LABELS: Record<ConfigurationDiffKind, string> = {
  added: "新增装机",
  removed: "已拆离",
  moved: "槽位变更",
  unchanged: "保持一致",
}

const ACTION_LABELS: Record<string, string> = {
  device_configuration_change: "硬件配置变更",
  "receipt.complete": "到货整单验收",
  part_serial_fill: "补录组件序列号",
  device_mount: "设备上架",
  device_relocate: "设备移机",
  device_offboard: "设备下架",
  device_management_ip: "管理地址变更",
  device_warranty: "维保登记",
}

export function HardwareChanges({ device }: { device: Device }) {
  const { can } = useAuth()
  const navigate = useNavigate()
  const canHistory = can("assets:devices:history")
  const canReadComponents = can("assets:components:read")
  const canWorkOrder =
    can("work-orders:plan") &&
    can("work-orders:change") &&
    ["in_stock", "in_service"].includes(device.lifecycle_state)

  const [filter, setFilter] = useState<"changed" | "all" | ConfigurationDiffKind>("changed")

  const originalQuery = useQuery({
    queryKey: queryKeys.assetDeviceOriginal(device.id),
    queryFn: ({ signal }) => assetsService.getOriginalConfiguration(device.id, signal),
  })

  const diffQuery = useQuery({
    queryKey: queryKeys.assetDeviceDiff(device.id, {
      all: true,
      page_size: 100,
      expected_configuration_version: device.configuration_version,
    }),
    queryFn: ({ signal }) =>
      fetchAllPages((page) =>
        assetsService.getConfigurationDiff(
          device.id,
          {
            page,
            page_size: 100,
            expected_configuration_version: device.configuration_version,
          },
          signal,
        ),
      ),
  })

  const originalItemsQuery = useQuery({
    queryKey: queryKeys.assetDeviceOriginalItems(device.id, {
      all: true,
      page_size: 100,
      include_current_identity: true,
    }),
    queryFn: ({ signal }) =>
      fetchAllPages((page) =>
        assetsService.listOriginalConfigurationItems(
          device.id,
          { page, page_size: 100, include_current_identity: true },
          signal,
        ),
      ),
  })

  const currentItemsQuery = useQuery({
    queryKey: queryKeys.assetDeviceCurrentItems(device.id, {
      all: true,
      page_size: 100,
      expected_configuration_version: device.configuration_version,
    }),
    queryFn: ({ signal }) =>
      fetchAllPages((page) =>
        assetsService.listCurrentConfigurationItems(
          device.id,
          {
            page,
            page_size: 100,
            expected_configuration_version: device.configuration_version,
          },
          signal,
        ),
      ),
  })

  const historyQuery = useQuery({
    queryKey: queryKeys.assetDeviceHistory(device.id, 1),
    queryFn: ({ signal }) =>
      assetsService.getDeviceHistory(device.id, { page: 1, page_size: 20 }, signal),
    enabled: canHistory,
  })

  const original = originalQuery.data?.data
  const diffItems = useMemo(() => diffQuery.data ?? [], [diffQuery.data])
  const originalItems = useMemo(() => originalItemsQuery.data ?? [], [originalItemsQuery.data])
  const currentItems = useMemo(() => currentItemsQuery.data ?? [], [currentItemsQuery.data])

  const counts = useMemo(() => {
    const c = { added: 0, removed: 0, moved: 0, unchanged: 0 }
    for (const row of diffItems) {
      c[row.change]++
    }
    return c
  }, [diffItems])

  const visibleDiff = useMemo(() => {
    if (filter === "all") return diffItems
    if (filter === "changed") return diffItems.filter((r) => r.change !== "unchanged")
    return diffItems.filter((r) => r.change === filter)
  }, [diffItems, filter])

  const categoryDeltas = useMemo(() => {
    const map = new Map<string, { kind: string; baseline: number; current: number }>()
    for (const g of original?.hardware ?? []) {
      const entry = map.get(g.kind) ?? { kind: g.kind, baseline: 0, current: 0 }
      entry.baseline += g.quantity
      map.set(g.kind, entry)
    }
    for (const g of device.hardware ?? []) {
      const entry = map.get(g.kind) ?? { kind: g.kind, baseline: 0, current: 0 }
      entry.current += g.quantity
      map.set(g.kind, entry)
    }
    return Array.from(map.values())
  }, [original?.hardware, device.hardware])

  const partLookup = useMemo(() => {
    const revisionName = new Map<string, string>()
    for (const g of device.hardware ?? []) revisionName.set(g.revision_id, g.name)
    for (const g of original?.hardware ?? []) {
      if (!revisionName.has(g.revision_id)) revisionName.set(g.revision_id, g.name)
    }
    const map = new Map<
      string,
      { name?: string; internalCode?: string; serialNumber?: string | null }
    >()
    for (const item of originalItems) {
      map.set(item.part_item_id, {
        name: item.snapshot.name,
        internalCode: item.current_identity?.internal_code,
        serialNumber: item.current_identity?.serial_number ?? item.serial_number_at_receipt,
      })
    }
    for (const alloc of currentItems) {
      const prev = map.get(alloc.part_item_id)
      map.set(alloc.part_item_id, {
        name: prev?.name ?? revisionName.get(alloc.part.part_model_revision_id),
        internalCode: alloc.part.internal_code || prev?.internalCode,
        serialNumber: alloc.part.serial_number ?? prev?.serialNumber,
      })
    }
    return map
  }, [device.hardware, original?.hardware, originalItems, currentItems])

  const totalDiff = diffItems.length

  return (
    <div className="w-full min-w-0 space-y-4">
      {/* Version Ribbon & Interactive Diff Stat Cards */}
      <section className="rounded-xl border bg-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <GitCompareArrows size={17} className="text-primary" />
              硬件配置基线对比与变动追踪
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              验收原始基线（{original ? formatDateTime(original.accepted_at, "yyyy-MM-dd HH:mm") : "读取中"}
              ） → 当前在位配置 v{device.configuration_version}
            </p>
          </div>
          {canWorkOrder && (
            <Button
              type="button"
              size="sm"
              onClick={() =>
                navigate("/work-orders/new?task_type=device.configuration", {
                  state: {
                    ...buildInitialWorkOrderTasks([device], "device.configuration"),
                    repairDevice: device.id,
                  },
                })
              }
            >
              <Wrench className="mr-1.5 size-4" />
              发起配置调整 / 换件工单
            </Button>
          )}
        </div>

        {/* Segmented Diff Proportion Bar */}
        {totalDiff > 0 && (
          <div className="space-y-1.5">
            <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
              {counts.added > 0 && (
                <div
                  className="bg-emerald-500"
                  style={{ width: `${(counts.added / totalDiff) * 100}%` }}
                  title={`新增 ${counts.added}`}
                />
              )}
              {counts.moved > 0 && (
                <div
                  className="bg-sky-500"
                  style={{ width: `${(counts.moved / totalDiff) * 100}%` }}
                  title={`槽位变更 ${counts.moved}`}
                />
              )}
              {counts.removed > 0 && (
                <div
                  className="bg-amber-500"
                  style={{ width: `${(counts.removed / totalDiff) * 100}%` }}
                  title={`已拆离 ${counts.removed}`}
                />
              )}
              {counts.unchanged > 0 && (
                <div
                  className="bg-muted-foreground/25"
                  style={{ width: `${(counts.unchanged / totalDiff) * 100}%` }}
                  title={`一致 ${counts.unchanged}`}
                />
              )}
            </div>
          </div>
        )}

        <div className="grid grid-cols-12 gap-3">
          {(
            [
              ["added", "新增装机", counts.added, "text-emerald-600 dark:text-emerald-400"],
              ["removed", "已拆离", counts.removed, "text-amber-600 dark:text-amber-400"],
              ["moved", "槽位变更", counts.moved, "text-sky-600 dark:text-sky-400"],
              ["unchanged", "保持一致", counts.unchanged, "text-muted-foreground"],
            ] as const
          ).map(([kind, label, value, color]) => {
            const active = filter === kind
            return (
              <button
                key={kind}
                type="button"
                onClick={() => setFilter((prev) => (prev === kind ? "changed" : kind))}
                className={
                  "col-span-6 rounded-xl border p-3 text-left transition sm:col-span-3 " +
                  (active ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "bg-background hover:bg-muted/40")
                }
              >
                <span className="text-xs text-muted-foreground">{label}</span>
                <p className={"mt-1 text-2xl font-semibold tabular-nums " + color}>{value}</p>
              </button>
            )
          })}
        </div>
      </section>

      {/* Baseline vs Current Chart */}
      <BaselineComparisonChart rows={categoryDeltas} />

      {/* Category Delta & Component Diff */}
      <div className="grid grid-cols-12 gap-4">
        <section className="col-span-12 min-w-0 rounded-xl border bg-card p-5 lg:col-span-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Layers size={16} className="text-primary" />
            分品类数量变动
          </h3>
          {originalQuery.isLoading ? (
            <div className="flex h-32 items-center justify-center">
              <Spinner />
            </div>
          ) : categoryDeltas.length ? (
            <ul className="mt-3 divide-y text-sm">
              {categoryDeltas.map((row) => {
                const delta = row.current - row.baseline
                return (
                  <li key={row.kind} className="flex items-center justify-between gap-2 py-2.5">
                    <div>
                      <span className="font-medium">{labelComponentKind(row.kind)}</span>
                      <span className="block text-xs text-muted-foreground">
                        验收 {row.baseline} 件 → 当前 {row.current} 件
                      </span>
                    </div>
                    {delta > 0 ? (
                      <span className="inline-flex items-center gap-0.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-xs font-medium text-emerald-700 dark:text-emerald-300">
                        <Plus size={11} />
                        {delta}
                      </span>
                    ) : delta < 0 ? (
                      <span className="inline-flex items-center gap-0.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono text-xs font-medium text-amber-800 dark:text-amber-300">
                        <Minus size={11} />
                        {Math.abs(delta)}
                      </span>
                    ) : (
                      <span className="rounded-full border bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                        无变动
                      </span>
                    )}
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="mt-3 text-xs text-muted-foreground">暂无硬件品类对照数据</p>
          )}
        </section>

        <section className="col-span-12 rounded-xl border bg-card p-5 lg:col-span-8 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">组件明细变动清单</h3>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ["changed", "仅看变动"],
                  ["all", "全部"],
                  ["added", "新增"],
                  ["removed", "已拆离"],
                  ["moved", "槽位变更"],
                  ["unchanged", "一致"],
                ] as const
              ).map(([key, label]) => (
                <Button
                  key={key}
                  type="button"
                  size="xs"
                  variant={filter === key ? "default" : "outline"}
                  onClick={() => setFilter(key)}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>

          {diffQuery.isLoading ? (
            <div className="flex h-36 items-center justify-center">
              <Spinner />
            </div>
          ) : visibleDiff.length === 0 ? (
            <div className="rounded-xl border border-dashed bg-muted/20 px-4 py-8 text-center text-xs text-muted-foreground">
              {filter === "changed"
                ? "当前设备与验收原始基线完全一致，尚无拆装或槽位变更记录。"
                : "当前筛选条件下无匹配组件。"}
            </div>
          ) : (
            <div className="space-y-2">
              {visibleDiff.map((row) => {
                const info = partLookup.get(row.part_item_id)
                return (
                  <div
                    key={row.part_item_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-background px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <AssetStatusBadge state={row.change} />
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium">
                          {DIFF_LABELS[row.change]}
                        </span>
                        <span className="font-mono font-semibold">
                          {info?.internalCode || row.part_item_id}
                        </span>
                        {info?.name && <span className="font-medium">{info.name}</span>}
                        {info?.serialNumber && (
                          <span className="font-mono text-muted-foreground">
                            SN: {info.serialNumber}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                        <span>原始槽位：</span>
                        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                          {row.original_slot_key ?? "未指定"}
                        </span>
                        <ArrowRight size={12} />
                        <span>当前槽位：</span>
                        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                          {row.current_slot_key ?? "已拆离 / 未指定"}
                        </span>
                      </div>
                    </div>
                    {canReadComponents && (
                      <Link
                        to={`/assets/components/${row.part_item_id}`}
                        className="text-xs font-medium text-primary hover:underline"
                      >
                        组件详情
                      </Link>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </section>
      </div>

      {/* Repairs & Audit History */}
      <DeviceRepairs device={device.id} />

      {canHistory && (
        <section className="rounded-xl border bg-card p-5 space-y-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <History size={16} className="text-primary" />
            设备与配置变更审计时间线
          </h3>
          {historyQuery.isLoading ? (
            <div className="flex h-24 items-center justify-center">
              <Spinner />
            </div>
          ) : historyQuery.data?.data.items.length ? (
            <ol className="relative space-y-4 border-l border-border/70 pl-4">
              {historyQuery.data.data.items.map((act) => (
                <li key={act.id} className="relative space-y-1 text-xs">
                  <span className="absolute -left-[21px] top-1 size-2.5 rounded-full border border-background bg-primary" />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Badge variant="outline" className="text-[11px] font-normal">
                      {ACTION_LABELS[act.kind] ?? act.kind}
                    </Badge>
                    <span className="inline-flex items-center gap-1 text-muted-foreground">
                      <Clock size={11} />
                      {formatDateTime(act.created_at)}
                    </span>
                  </div>
                  {act.request_id && (
                    <p className="font-mono text-[11px] text-muted-foreground">
                      Req: {act.request_id}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-xs text-muted-foreground">暂无操作变更记录</p>
          )}
        </section>
      )}
    </div>
  )
}
