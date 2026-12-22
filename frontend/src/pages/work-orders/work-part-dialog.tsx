import { WarrantyRepairFields } from "./warranty-repair-fields"
import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  HardDrive,
  Layers,
  Minus,
  Network,
  Package,
  Plus,
  Search,
  Server,
  ShieldCheck,
  Warehouse,
  X,
  Zap,
} from "lucide-react"
import { AssetLocationPicker } from "@/components/receiving/asset-location-picker"
import {
  getSpecHighlightTokens,
  labelComponentKind,
} from "@/components/receiving/receiving-meta"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { Label } from "@/components/ui/label"
import { getErrorMessage } from "@/lib/api-error"
import { cn } from "@/lib/utils"
import type {
  AssetLocation as AssetLocationDTO,
  AssetSpec,
} from "@/services/receiving-metadata"
import {
  mountsService,
  type WorkPartChange,
  type WorkPartOption,
} from "@/services/work-orders"
import { mountQueries } from "./mount-query"

const KIND_ORDER = [
  "cpu",
  "memory",
  "disk",
  "nic",
  "hba",
  "controller",
  "power_supply",
  "fan",
  "optical_module",
  "other",
]

function kindRank(kind: string): number {
  const idx = KIND_ORDER.indexOf(kind)
  return idx >= 0 ? idx : KIND_ORDER.length + 1
}

function kindIcon(kind: string) {
  switch (kind) {
    case "cpu":
      return Cpu
    case "disk":
      return HardDrive
    case "nic":
    case "hba":
    case "optical_module":
      return Network
    case "power_supply":
      return Zap
    case "memory":
    case "controller":
      return Layers
    default:
      return Package
  }
}

export interface PartModelGroupRow {
  revisionId: string
  kind: string
  modelName: string
  manufacturerName: string
  spec: AssetSpec
  compatible: boolean
  installedParts: WorkPartOption[]
  availableStockParts: WorkPartOption[]
}

function formatPartLabel(part: WorkPartOption): string {
  return [
    part.manufacturer_name ? `${part.manufacturer_name} ${part.model_name}` : part.model_name,
    part.serial_number ? `SN:${part.serial_number}` : part.internal_code || undefined,
    part.slot_key ? `槽位:${part.slot_key}` : part.custody_path || undefined,
  ]
    .filter(Boolean)
    .join(" · ")
}

function formatModelTitle(row: Pick<PartModelGroupRow, "manufacturerName" | "modelName">): string {
  if (!row.manufacturerName) return row.modelName
  if (row.modelName.toLowerCase().includes(row.manufacturerName.toLowerCase())) {
    return row.modelName
  }
  return `${row.manufacturerName} ${row.modelName}`
}

export function WorkPartDialog({
  deviceId,
  initialRepair,
  deviceLabel,
  assetCode,
  initialParts,
  otherParts,
  destination,
  onDestinationChange,
  onApply,
  onClose,
}: {
  deviceId: string
  initialRepair?: boolean
  deviceLabel?: string
  assetCode?: string
  initialParts: WorkPartChange[]
  otherParts: Set<string>
  destination?: AssetLocationDTO | null
  onDestinationChange?: (next?: AssetLocationDTO) => void
  onApply: (parts: WorkPartChange[], destination?: AssetLocationDTO) => void
  onClose: () => void
}) {
  const [repairMode,setRepairMode] = useState(Boolean(initialRepair) || initialParts.some(p=>p.repair))
  const [changes, setChanges] = useState<WorkPartChange[]>(() => [...initialParts])
  const [localDest, setLocalDest] = useState<AssetLocationDTO | undefined>(
    () => destination ?? undefined,
  )
  const [activeKind, setActiveKind] = useState<string>("all")
  const [search, setSearch] = useState("")
  const [onlyStockOrInstalled, setOnlyStockOrInstalled] = useState(false)
  const [expandedRows, setExpandedRows] = useState<Set<string>>(() => new Set())

  const catalogQuery = useQuery({
    queryKey: mountQueries.options("part-catalog", deviceId),
    queryFn: ({ signal }) => mountsService.partCatalog(deviceId, signal),
    staleTime: 15 * 1000,
  })

  // Merge installed parts and confirmed-compatible models into grouped model rows
  const { rows, partLookup } = useMemo(() => {
    const data = catalogQuery.data?.data
    const map = new Map<string, PartModelGroupRow>()
    const lookup = new Map<string, WorkPartOption>()

    if (data) {
      for (const cm of data.compatible_models ?? []) {
        const filteredStock = (cm.stock_parts ?? []).filter((p) => !otherParts.has(p.id))
        for (const p of filteredStock) lookup.set(p.id, p)
        map.set(cm.part_model_revision_id, {
          revisionId: cm.part_model_revision_id,
          kind: cm.kind || "other",
          modelName: cm.model_name,
          manufacturerName: cm.manufacturer_name ?? "",
          spec: cm.spec ?? { schema_version: 1 },
          compatible: true,
          installedParts: [],
          availableStockParts: filteredStock,
        })
      }

      for (const ip of data.installed_parts ?? []) {
        if (otherParts.has(ip.id)) continue
        lookup.set(ip.id, ip)
        const existing = map.get(ip.part_model_revision_id)
        if (existing) {
          existing.installedParts.push(ip)
        } else {
          map.set(ip.part_model_revision_id, {
            revisionId: ip.part_model_revision_id,
            kind: ip.kind || "other",
            modelName: ip.model_name,
            manufacturerName: ip.manufacturer_name ?? "",
            spec: ip.spec ?? { schema_version: 1 },
            compatible: false,
            installedParts: [ip],
            availableStockParts: [],
          })
        }
      }
    }

    const sorted = [...map.values()].sort((a, b) => {
      const kr = kindRank(a.kind) - kindRank(b.kind)
      if (kr !== 0) return kr
      if (b.installedParts.length !== a.installedParts.length) {
        return b.installedParts.length - a.installedParts.length
      }
      if (b.availableStockParts.length !== a.availableStockParts.length) {
        return b.availableStockParts.length - a.availableStockParts.length
      }
      return a.modelName.localeCompare(b.modelName)
    })

    return { rows: sorted, partLookup: lookup }
  }, [catalogQuery.data, otherParts])

  // Index current changes by revisionId
  const changesByRevision = useMemo(() => {
    const installedByRev = new Map<string, WorkPartChange[]>()
    const removedByRev = new Map<string, WorkPartChange[]>()
    for (const ch of changes) {
      const part = partLookup.get(ch.part_id)
      const revId = part?.part_model_revision_id
      if (!revId) continue
      const bucket = ch.operation === "install" ? installedByRev : removedByRev
      const list = bucket.get(revId) ?? []
      list.push(ch)
      bucket.set(revId, list)
    }
    return { installedByRev, removedByRev }
  }, [changes, partLookup])

  const kinds = useMemo(() => {
    const counts = new Map<string, { total: number; changed: number }>()
    for (const row of rows) {
      const cur = counts.get(row.kind) ?? { total: 0, changed: 0 }
      cur.total++
      const inc = changesByRevision.installedByRev.get(row.revisionId)?.length ?? 0
      const dec = changesByRevision.removedByRev.get(row.revisionId)?.length ?? 0
      if (inc > 0 || dec > 0) cur.changed++
      counts.set(row.kind, cur)
    }
    return [...counts.entries()]
      .sort(([a], [b]) => kindRank(a) - kindRank(b))
      .map(([kind, meta]) => ({ kind, ...meta }))
  }, [rows, changesByRevision])

  const term = search.trim().toLowerCase()
  const visibleGroups = useMemo(() => {
    const grouped = new Map<string, PartModelGroupRow[]>()
    for (const row of rows) {
      if (activeKind !== "all" && row.kind !== activeKind) continue
      const inc = changesByRevision.installedByRev.get(row.revisionId)?.length ?? 0
      const dec = changesByRevision.removedByRev.get(row.revisionId)?.length ?? 0
      if (
        onlyStockOrInstalled &&
        row.installedParts.length === 0 &&
        row.availableStockParts.length === 0 &&
        inc === 0 &&
        dec === 0
      ) {
        continue
      }
      if (term) {
        const specText = getSpecHighlightTokens(row.spec).join(" ").toLowerCase()
        const hay = [
          row.modelName,
          row.manufacturerName,
          labelComponentKind(row.kind),
          specText,
          ...row.installedParts.map((p) => `${p.serial_number ?? ""} ${p.internal_code}`),
          ...row.availableStockParts.map((p) => `${p.serial_number ?? ""} ${p.internal_code}`),
        ]
          .join(" ")
          .toLowerCase()
        if (!hay.includes(term)) continue
      }
      const list = grouped.get(row.kind) ?? []
      list.push(row)
      grouped.set(row.kind, list)
    }
    return [...grouped.entries()].sort(([a], [b]) => kindRank(a) - kindRank(b))
  }, [rows, activeKind, onlyStockOrInstalled, term, changesByRevision])

  const totalInstalled = changes.filter((c) => c.operation === "install").length
  const totalRemoved = changes.filter((c) => c.operation === "remove").length
  const missingReturnDest = totalRemoved > 0 && !localDest?.warehouse_id

  function handleIncrement(row: PartModelGroupRow) {
    // 1) If there is a pending removal on this model, undo the latest removal first
    const removedList = changesByRevision.removedByRev.get(row.revisionId) ?? []
    if (removedList.length > 0) {
      const undoId = removedList[removedList.length - 1].part_id
      setChanges((prev) => prev.filter((c) => !(c.part_id === undoId && c.operation === "remove")))
      return
    }
    // 2) Otherwise allocate the next compatible in-stock part (strictly blocked if 0 stock or incompatible)
    if (!row.compatible) return
    const alreadyAdded = new Set(
      (changesByRevision.installedByRev.get(row.revisionId) ?? []).map((c) => c.part_id),
    )
    const nextStock = row.availableStockParts.find((p) => !alreadyAdded.has(p.id))
    if (!nextStock) return
    setChanges((prev) => [
      ...prev,
      {
        part_id: nextStock.id,
        operation: "install",
        label: formatPartLabel(nextStock),
      },
    ])
  }

  function handleDecrement(row: PartModelGroupRow) {
    // 1) If there is a pending install on this model, undo the latest install first
    const installedList = changesByRevision.installedByRev.get(row.revisionId) ?? []
    if (installedList.length > 0) {
      const undoId = installedList[installedList.length - 1].part_id
      setChanges((prev) => prev.filter((c) => !(c.part_id === undoId && c.operation === "install")))
      return
    }
    // 2) Otherwise mark the next currently-installed part for removal (returned to warehouse stock upon acceptance)
    const alreadyRemoved = new Set(
      (changesByRevision.removedByRev.get(row.revisionId) ?? []).map((c) => c.part_id),
    )
    const nextToRemove = row.installedParts.find((p) => !alreadyRemoved.has(p.id))
    if (!nextToRemove) return
    setChanges((prev) => [
      ...prev,
      {
        part_id: nextToRemove.id,
        operation: "remove",
        slot_key: nextToRemove.slot_key ?? undefined,
        label: formatPartLabel(nextToRemove),
      },
    ])
  }

  function updateSlotKey(partId: string, slotKey: string) {
    setChanges((prev) =>
      prev.map((c) =>
        c.part_id === partId && c.operation === "install" ? { ...c, slot_key: slotKey } : c,
      ),
    )
  }

  function toggleRowExpand(revisionId: string) {
    setExpandedRows((prev) => {
      const next = new Set(prev)
      if (next.has(revisionId)) next.delete(revisionId)
      else next.add(revisionId)
      return next
    })
  }

  function handleApply() {
    if (missingReturnDest) return
    onDestinationChange?.(localDest)
    onApply(changes, localDest)
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[calc(100svh-2rem)] flex-col gap-4 sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            <Cpu className="size-4 text-primary" />
            <span>硬件配件变更</span>
            <Badge variant="outline" className="font-normal">
              {deviceLabel || assetCode || deviceId}
            </Badge>
          </DialogTitle>
          <DialogDescription>
            {repairMode ? "登记故障件、替换件来源和故障件去向。" : <>按组件类型通过 <strong className="font-mono text-foreground">- / +</strong> 调整目标数量；仅允许加装与该机型已确认兼容且有可用库存的备件，拆除件在工单验收后自动回库并增加对应库存。</>}
          </DialogDescription>
        </DialogHeader>

        <div className="flex gap-2"><Button variant={repairMode?"outline":"default"} onClick={()=>setRepairMode(false)} disabled={initialParts.some(p=>p.repair)}>配置调整</Button><Button variant={repairMode?"default":"outline"} disabled={!repairMode && changes.length>0} onClick={()=>setRepairMode(true)}>维修换件</Button></div>
{repairMode ? <WarrantyRepairFields catalog={catalogQuery.data?.data} initial={initialParts} otherParts={otherParts} destination={localDest} apply={onApply} /> : <>
        {/* Type filter tabs + search bar */}
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="按组件类型筛选">
              <Button
                type="button"
                size="xs"
                variant={activeKind === "all" ? "default" : "outline"}
                onClick={() => setActiveKind("all")}
              >
                全部类型 ({rows.length})
              </Button>
              {kinds.map(({ kind, total, changed }) => (
                <Button
                  key={kind}
                  type="button"
                  size="xs"
                  variant={activeKind === kind ? "default" : "outline"}
                  onClick={() => setActiveKind(kind)}
                  className="gap-1.5"
                >
                  <span>{labelComponentKind(kind)}</span>
                  <span className="font-mono text-[11px] opacity-80">{total}</span>
                  {changed > 0 && (
                    <span className="size-1.5 rounded-full bg-success" aria-label="有变更" />
                  )}
                </Button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <InputGroup className="w-full sm:w-72">
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                aria-label="搜索组件型号、规格或 SN"
                placeholder="搜索组件型号、规格或 SN"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {search && (
                <InputGroupAddon align="inline-end">
                  <InputGroupButton aria-label="清空搜索" onClick={() => setSearch("")}>
                    <X />
                  </InputGroupButton>
                </InputGroupAddon>
              )}
            </InputGroup>

            <div className="flex items-center gap-2">
              <Switch
                id="parts-only-available"
                checked={onlyStockOrInstalled}
                onCheckedChange={setOnlyStockOrInstalled}
              />
              <Label htmlFor="parts-only-available" className="cursor-pointer text-xs font-normal text-muted-foreground">
                隐藏在位 0 且无库存型号
              </Label>
            </div>
          </div>
        </div>

        {/* Grouped Component List */}
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          {catalogQuery.isPending ? (
            <div className="flex flex-col gap-3">
              {Array.from({ length: 4 }, (_, i) => (
                <Skeleton key={i} className="h-20 w-full rounded-xl" />
              ))}
            </div>
          ) : catalogQuery.error ? (
            <Alert variant="destructive">
              <AlertCircle />
              <AlertDescription className="flex items-center justify-between gap-2 text-xs">
                <span>{getErrorMessage(catalogQuery.error, "兼容配件目录加载失败")}</span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => void catalogQuery.refetch()}
                >
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          ) : visibleGroups.length === 0 ? (
            <Empty className="border py-10">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Server />
                </EmptyMedia>
                <EmptyTitle>未找到匹配的在位或兼容组件</EmptyTitle>
                <EmptyDescription>
                  请确认该设备型号已配置「已确认」状态的组件兼容关系，或放宽筛选条件。
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="flex flex-col gap-4">
              {visibleGroups.map(([kind, groupRows]) => {
                const KindIcon = kindIcon(kind)
                const groupInstalledTotal = groupRows.reduce(
                  (sum, r) => sum + r.installedParts.length,
                  0,
                )
                const groupAdded = groupRows.reduce(
                  (sum, r) => sum + (changesByRevision.installedByRev.get(r.revisionId)?.length ?? 0),
                  0,
                )
                const groupRemoved = groupRows.reduce(
                  (sum, r) => sum + (changesByRevision.removedByRev.get(r.revisionId)?.length ?? 0),
                  0,
                )

                return (
                  <section key={kind} className="flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2 px-1">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        <KindIcon className="size-3.5 text-primary" />
                        <span>{labelComponentKind(kind)}</span>
                        <Badge variant="outline" className="font-mono">
                          在位 {groupInstalledTotal}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-1.5 text-xs">
                        {groupAdded > 0 && (
                          <Badge className="bg-success text-success-foreground font-mono">
                            +{groupAdded} 加装
                          </Badge>
                        )}
                        {groupRemoved > 0 && (
                          <Badge variant="outline" className="border-warning/60 text-warning font-mono">
                            -{groupRemoved} 拆除回库
                          </Badge>
                        )}
                      </div>
                    </div>

                    <div className="divide-y overflow-hidden rounded-xl border bg-card">
                      {groupRows.map((row) => {
                        const addList = changesByRevision.installedByRev.get(row.revisionId) ?? []
                        const remList = changesByRevision.removedByRev.get(row.revisionId) ?? []
                        const installedCount = row.installedParts.length
                        const initialStock = row.availableStockParts.length
                        const remainingStock = initialStock - addList.length
                        const targetQty = installedCount - remList.length + addList.length
                        const delta = targetQty - installedCount

                        const canDecrement = targetQty > 0
                        const canIncrement =
                          remList.length > 0 || (row.compatible && remainingStock > 0)
                        const hasChanges = addList.length > 0 || remList.length > 0
                        const isExpanded = expandedRows.has(row.revisionId) || hasChanges
                        const specTokens = getSpecHighlightTokens(row.spec).slice(0, 4)
                        const title = formatModelTitle(row)

                        return (
                          <div
                            key={row.revisionId}
                            className={cn(
                              "flex flex-col gap-2.5 p-3 transition-colors",
                              delta > 0 && "bg-success/[0.04]",
                              delta < 0 && "bg-warning/[0.05]",
                            )}
                          >
                            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                              {/* Left: Model identity, spec tokens & real-time stock */}
                              <div className="flex min-w-0 flex-1 flex-col gap-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-sm font-semibold text-foreground break-words">
                                    {title}
                                  </span>
                                  {row.compatible ? (
                                    <Badge variant="secondary" className="gap-1 text-[11px]">
                                      <ShieldCheck className="size-3 text-success" />
                                      已确认兼容
                                    </Badge>
                                  ) : (
                                    <Badge variant="outline" className="text-[11px] text-muted-foreground">
                                      当前在位（不可新增）
                                    </Badge>
                                  )}
                                  {delta > 0 && (
                                    <Badge className="bg-success text-success-foreground font-mono">
                                      +{delta} 加装
                                    </Badge>
                                  )}
                                  {delta < 0 && (
                                    <Badge
                                      variant="outline"
                                      className="border-warning/60 text-warning font-mono"
                                    >
                                      {delta} 拆除回库
                                    </Badge>
                                  )}
                                </div>

                                {specTokens.length > 0 && (
                                  <div className="flex flex-wrap gap-1 text-[11px] text-muted-foreground">
                                    {specTokens.map((tok, i) => (
                                      <span
                                        key={i}
                                        className="rounded bg-muted/70 px-1.5 py-0.5 font-mono"
                                      >
                                        {tok}
                                      </span>
                                    ))}
                                  </div>
                                )}

                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                                  <span className="text-muted-foreground">
                                    当前在位：
                                    <strong className="font-mono text-foreground tabular-nums">
                                      {installedCount}
                                    </strong>
                                  </span>
                                  <span
                                    className={cn(
                                      remainingStock > 0
                                        ? "text-muted-foreground"
                                        : "font-medium text-destructive",
                                    )}
                                  >
                                    {remainingStock > 0 ? (
                                      <>
                                        可用库存：
                                        <strong className="font-mono text-success tabular-nums">
                                          {remainingStock}
                                        </strong>
                                        {addList.length > 0 && (
                                          <span className="ml-1 font-mono text-[11px] text-muted-foreground">
                                            （原 {initialStock}）
                                          </span>
                                        )}
                                      </>
                                    ) : (
                                      "无可用库存（不可 +）"
                                    )}
                                  </span>
                                  {remList.length > 0 && (
                                    <span className="font-medium text-info">
                                      验收后回库库存 +{remList.length}（{initialStock} →{" "}
                                      {initialStock + remList.length}）
                                    </span>
                                  )}
                                </div>
                              </div>

                              {/* Right: Intuitive - / Qty / + stepper */}
                              <div className="flex shrink-0 items-center justify-end gap-2 sm:justify-start">
                                <div className="flex items-center rounded-lg border bg-background p-0.5">
                                  <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="ghost"
                                    disabled={!canDecrement}
                                    aria-label={`减少 ${title}`}
                                    title={canDecrement ? "减少数量（低于在位将拆除回库）" : "已为 0"}
                                    onClick={() => handleDecrement(row)}
                                  >
                                    <Minus />
                                  </Button>
                                  <span
                                    aria-label={`${title} 目标数量`}
                                    className={cn(
                                      "min-w-9 text-center font-mono text-sm font-semibold tabular-nums",
                                      delta > 0 && "text-success",
                                      delta < 0 && "text-warning",
                                    )}
                                  >
                                    {targetQty}
                                  </span>
                                  <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="ghost"
                                    disabled={!canIncrement}
                                    aria-label={`增加 ${title}`}
                                    title={
                                      canIncrement
                                        ? "增加数量（自动分配兼容库存备件）"
                                        : !row.compatible
                                          ? "该组件未配置机型兼容关系，不可新装"
                                          : "可用库存为 0，不允许增加"
                                    }
                                    onClick={() => handleIncrement(row)}
                                  >
                                    <Plus />
                                  </Button>
                                </div>

                                <div className="flex w-6 shrink-0 items-center justify-center">
                                  {(installedCount > 0 || initialStock > 0) && !hasChanges && (
                                    <Button
                                      type="button"
                                      size="icon-xs"
                                      variant="ghost"
                                      aria-label={`展开 ${title} 序列号明细`}
                                      onClick={() => toggleRowExpand(row.revisionId)}
                                    >
                                      {isExpanded ? <ChevronDown /> : <ChevronRight />}
                                    </Button>
                                  )}
                                </div>
                              </div>
                            </div>

                            {/* Expanded per-item SN & slot breakdown */}
                            {isExpanded && (addList.length > 0 || remList.length > 0) && (
                              <div className="flex flex-col gap-1.5 rounded-lg border bg-surface/50 p-2.5 text-xs">
                                {addList.map((ch, idx) => {
                                  const part = partLookup.get(ch.part_id)
                                  return (
                                    <div
                                      key={ch.part_id}
                                      className="flex flex-wrap items-center justify-between gap-2"
                                    >
                                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                        <Badge className="bg-success text-success-foreground">
                                          加装 #{idx + 1}
                                        </Badge>
                                        <span className="font-mono text-foreground">
                                          {part?.serial_number
                                            ? `SN: ${part.serial_number}`
                                            : part?.internal_code || ch.part_id}
                                        </span>
                                        {part?.custody_path && (
                                          <span className="text-muted-foreground">
                                            · 领料库位：{part.custody_path}
                                          </span>
                                        )}
                                      </div>
                                      <Input
                                        aria-label={`加装配件 ${idx + 1} 安装槽位`}
                                        className="h-7 w-full bg-background font-mono text-xs sm:w-40"
                                        maxLength={64}
                                        placeholder={part?.kind === "optical_module"
                                          ? "如 FC-0 或 3/12"
                                          : part && ["hba", "nic", "controller"].includes(part.kind)
                                            ? "填写实际板卡槽位"
                                            : "槽位（如 DIMM-A1）"}
                                        value={ch.slot_key ?? ""}
                                        onChange={(e) => updateSlotKey(ch.part_id, e.target.value)}
                                      />
                                    </div>
                                  )
                                })}
                                {remList.map((ch, idx) => {
                                  const part = partLookup.get(ch.part_id)
                                  return (
                                    <div
                                      key={ch.part_id}
                                      className="flex flex-wrap items-center justify-between gap-2"
                                    >
                                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                        <Badge
                                          variant="outline"
                                          className="border-warning/60 text-warning"
                                        >
                                          拆除回库 #{idx + 1}
                                        </Badge>
                                        <span className="font-mono text-foreground">
                                          {part?.serial_number
                                            ? `SN: ${part.serial_number}`
                                            : part?.internal_code || ch.part_id}
                                        </span>
                                        {part?.slot_key && (
                                          <span className="text-muted-foreground">
                                            · 原槽位：{part.slot_key}
                                          </span>
                                        )}
                                      </div>
                                      <span className="text-[11px] text-muted-foreground">
                                        验收后自动入库恢复库存
                                      </span>
                                    </div>
                                  )
                                })}
                              </div>
                            )}

                            {isExpanded && !hasChanges && (
                              <div className="flex flex-wrap gap-1.5 rounded-lg border bg-surface/40 p-2 text-[11px] text-muted-foreground">
                                {row.installedParts.slice(0, 8).map((p) => (
                                  <Badge key={p.id} variant="outline" className="font-mono">
                                    在位 {p.serial_number || p.internal_code}
                                    {p.slot_key ? ` (${p.slot_key})` : ""}
                                  </Badge>
                                ))}
                                {row.installedParts.length > 8 && (
                                  <span>等共 {row.installedParts.length} 件在位</span>
                                )}
                                {row.availableStockParts.slice(0, 6).map((p) => (
                                  <Badge key={p.id} variant="secondary" className="font-mono">
                                    在库 {p.serial_number || p.internal_code}
                                    {p.custody_path ? ` · ${p.custody_path}` : ""}
                                  </Badge>
                                ))}
                                {row.availableStockParts.length > 6 && (
                                  <span>等共 {row.availableStockParts.length} 件在库</span>
                                )}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </section>
                )
              })}
            </div>
          )}
        </div>

        {/* Inline return warehouse picker when any installed parts are removed */}
        {totalRemoved > 0 && (
          <div className="flex flex-col gap-2 rounded-xl border border-warning/40 bg-warning/[0.04] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <Warehouse className="size-3.5 text-warning" />
                拆下配件回库位置（必填 · 本次拆除 {totalRemoved} 件，验收后自动增加该库房可用库存）
              </span>
              {missingReturnDest && (
                <span className="text-xs font-medium text-destructive">请选择回库库房</span>
              )}
            </div>
            <AssetLocationPicker
              value={
                localDest
                  ? { warehouse_id: localDest.warehouse_id, bin_id: localDest.bin_id ?? null }
                  : null
              }
              onChange={(next) =>
                setLocalDest(
                  next?.warehouse_id
                    ? { warehouse_id: next.warehouse_id, bin_id: next.bin_id ?? null }
                    : undefined,
                )
              }
              showLabels={false}
              allowClear
              idPrefix="part-return-dest"
            />
          </div>
        )}

        <DialogFooter className="flex flex-wrap items-center justify-between gap-2 sm:justify-between">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>本次变更汇总：</span>
            <Badge
              variant={totalInstalled > 0 ? "default" : "outline"}
              className={cn(
                "font-mono",
                totalInstalled > 0 && "bg-success text-success-foreground",
              )}
            >
              加装 +{totalInstalled}
            </Badge>
            <Badge
              variant="outline"
              className={cn(
                "font-mono",
                totalRemoved > 0 && "border-warning/60 text-warning",
              )}
            >
              拆除回库 -{totalRemoved}
            </Badge>
          </div>

          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button
              type="button"
              disabled={missingReturnDest}
              onClick={handleApply}
            >
              <CheckCircle2 data-icon="inline-start" />
              应用配件变更
            </Button>
          </div>
        </DialogFooter></>}
      </DialogContent>
    </Dialog>
  )
}
