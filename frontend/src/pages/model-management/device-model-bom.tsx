import { Link } from "react-router-dom"
import { ArrowUpRight, Trash2 } from "lucide-react"
import {
  ComponentRevisionPicker,
  type ComponentRevisionPickerOption,
} from "@/components/receiving/component-revision-picker"
import {
  COMPONENT_KIND_LABELS,
  formatBytes,
  formatSpecSummary,
  labelComponentKind,
} from "@/components/receiving/receiving-meta"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type {
  ModelStandardComponentInput,
  PublishedRevisionOption,
} from "@/services/receiving-models"

const KIND_ORDER = Object.keys(COMPONENT_KIND_LABELS)

export type BomDraftItem = ModelStandardComponentInput & { quantityText?: string; quantityError?: boolean }

export function parseBomQuantity(text: string): number | null {
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  return value >= 1 && value <= 512 ? value : null
}

export interface StandardComponentGroup {
  kind: string
  totalQty: number
  capabilitySummary?: string
  items: Array<{
    item: BomDraftItem
    index: number
    option?: PublishedRevisionOption
    manufacturerName?: string
  }>
}

export interface BomSummaryData {
  totalKinds: number
  totalQty: number
  totalCores: number
  totalMemoryBytes: number
  totalDiskBytes: number
  groups: StandardComponentGroup[]
}

export function buildBomSummary(
  components: BomDraftItem[],
  optionMap: Map<string, PublishedRevisionOption>,
  companyMap: Map<string, string>,
): BomSummaryData {
  const buckets = new Map<string, StandardComponentGroup["items"]>()
  let totalQty = 0
  let totalCores = 0
  let totalMemoryBytes = 0
  let totalDiskBytes = 0

  components.forEach((item, index) => {
    totalQty += item.quantity
    const option = optionMap.get(item.part_model_revision_id)
    const kind = option?.model.kind ?? "other"
    const manufacturerName = option
      ? (companyMap.get(option.model.manufacturer_id) ?? undefined)
      : undefined

    const spec = option?.revision.spec
    if (kind === "cpu" && typeof spec?.cores === "number") {
      totalCores += spec.cores * item.quantity
    }
    if (kind === "memory" && typeof spec?.capacity_bytes === "number") {
      totalMemoryBytes += spec.capacity_bytes * item.quantity
    }
    if (kind === "disk" && typeof spec?.capacity_bytes === "number") {
      totalDiskBytes += spec.capacity_bytes * item.quantity
    }

    const list = buckets.get(kind) ?? []
    list.push({ item, index, option, manufacturerName })
    buckets.set(kind, list)
  })

  const orderedKinds = [
    ...KIND_ORDER.filter((k) => buckets.has(k)),
    ...Array.from(buckets.keys()).filter((k) => !KIND_ORDER.includes(k)),
  ]

  const groups = orderedKinds.map((kind) => {
    const items = buckets.get(kind) ?? []
    const groupQty = items.reduce((sum, entry) => sum + entry.item.quantity, 0)

    let capabilitySummary: string | undefined
    if (kind === "cpu") {
      const cores = items.reduce(
        (sum, entry) =>
          sum +
          (typeof entry.option?.revision.spec.cores === "number"
            ? entry.option.revision.spec.cores * entry.item.quantity
            : 0),
        0,
      )
      if (cores > 0) capabilitySummary = `共 ${cores}C`
    } else if (kind === "memory" || kind === "disk") {
      const bytes = items.reduce(
        (sum, entry) =>
          sum +
          (typeof entry.option?.revision.spec.capacity_bytes === "number"
            ? entry.option.revision.spec.capacity_bytes * entry.item.quantity
            : 0),
        0,
      )
      if (bytes > 0) capabilitySummary = `共 ${formatBytes(bytes).split(" (")[0]}`
    }

    return { kind, totalQty: groupQty, capabilitySummary, items }
  })

  return {
    totalKinds: components.length,
    totalQty,
    totalCores,
    totalMemoryBytes,
    totalDiskBytes,
    groups,
  }
}

export function DeviceModelBomOverview({
  summary,
  onFocusKind,
}: {
  summary: BomSummaryData
  onFocusKind?: (kind: string) => void
}) {
  if (summary.groups.length === 0) return null

  const hasMetrics =
    summary.totalCores > 0 || summary.totalMemoryBytes > 0 || summary.totalDiskBytes > 0

  return (
    <div className="space-y-2.5">
      {hasMetrics && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {summary.totalCores > 0 && (
            <Badge variant="secondary" className="font-mono font-normal">
              总核数 {summary.totalCores}C
            </Badge>
          )}
          {summary.totalMemoryBytes > 0 && (
            <Badge variant="secondary" className="font-mono font-normal">
              总内存 {formatBytes(summary.totalMemoryBytes).split(" (")[0]}
            </Badge>
          )}
          {summary.totalDiskBytes > 0 && (
            <Badge variant="secondary" className="font-mono font-normal">
              总存储 {formatBytes(summary.totalDiskBytes).split(" (")[0]}
            </Badge>
          )}
        </div>
      )}

      <div className="grid grid-cols-12 gap-2">
        {summary.groups.map((group) => {
          const previewItems = group.items.slice(0, 2)
          const remaining = group.items.length - previewItems.length
          return (
            <button
              key={group.kind}
              type="button"
              onClick={() => onFocusKind?.(group.kind)}
              className="col-span-12 sm:col-span-6 xl:col-span-4 rounded-lg border bg-muted/20 px-3 py-2 text-left transition-colors hover:bg-muted/40"
            >
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-medium text-muted-foreground">
                  {labelComponentKind(group.kind)}
                </span>
                <div className="flex items-center gap-1.5 font-mono">
                  {group.capabilitySummary && (
                    <span className="text-foreground">{group.capabilitySummary}</span>
                  )}
                  <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal">
                    ×{group.totalQty}
                  </Badge>
                </div>
              </div>
              <div className="mt-1 space-y-0.5">
                {previewItems.map(({ item, option, index }) => (
                  <div
                    key={item.id ?? `${item.part_model_revision_id}-${index}`}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="truncate font-medium text-foreground">
                      {option?.model.name ?? (item.part_model_revision_id || "未选择组件")}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                      {option?.model.part_no ? `${option.model.part_no} · ` : ""}×{item.quantity}
                    </span>
                  </div>
                ))}
                {remaining > 0 && (
                  <div className="text-[11px] text-muted-foreground">另有 {remaining} 种型号…</div>
                )}
              </div>
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function DeviceModelBomAccordion({
  editable,
  groups,
  expandedKinds,
  onExpandedKindsChange,
  selectableComponentPickerOptions,
  componentRevLabelMap,
  onExpandKinds,
  onChangeComponent,
  onChangeQuantity,
  onValidateQuantity,
  onChangeRequired,
  onRemove,
}: {
  editable: boolean
  groups: StandardComponentGroup[]
  expandedKinds: string[]
  onExpandedKindsChange: (nextExpanded: string[]) => void
  selectableComponentPickerOptions: ComponentRevisionPickerOption[]
  componentRevLabelMap: Map<string, string>
  onExpandKinds: (kinds: string[]) => void
  onChangeComponent: (index: number, nextRevisionId: string) => void
  onChangeQuantity: (index: number, nextQty: string) => void
  onValidateQuantity: (index: number) => void
  onChangeRequired: (index: number, nextRequired: boolean) => void
  onRemove: (index: number) => void
}) {
  return (
    <Accordion
      multiple
      value={expandedKinds}
      onValueChange={(nextExpanded) => onExpandedKindsChange(nextExpanded as string[])}
    >
      {groups.map((group) => (
        <AccordionItem key={group.kind} value={group.kind}>
          <AccordionTrigger className="px-2 py-2.5 text-xs font-medium hover:no-underline hover:bg-muted/40">
            <div className="flex flex-wrap items-center gap-2">
              <span>{labelComponentKind(group.kind)}</span>
              <Badge variant="secondary" className="h-4 px-1.5 font-mono text-[10px] font-normal">
                {group.items.length} 种 · 共 {group.totalQty} 件
              </Badge>
              {group.capabilitySummary && (
                <Badge variant="outline" className="h-4 px-1.5 font-mono text-[10px] font-normal">
                  {group.capabilitySummary}
                </Badge>
              )}
            </div>
          </AccordionTrigger>

          <AccordionContent className="pb-3 pt-1">
            {!editable ? (
              <div className="divide-y rounded-lg border bg-background">
                {group.items.map(({ item, index, option, manufacturerName }) => {
                  const specText = formatSpecSummary(option?.revision.spec)
                  return (
                    <div
                      key={item.id ?? `${item.part_model_revision_id}-${index}`}
                      className="flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          {option ? (
                            <Link
                              to={`/model-management/component-models/${option.model.id}`}
                              className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
                            >
                              <span className="truncate">{option.model.name}</span>
                              <ArrowUpRight className="size-3.5 shrink-0" />
                            </Link>
                          ) : (
                            <span className="font-mono text-xs text-muted-foreground">
                              {item.part_model_revision_id}
                            </span>
                          )}
                          {option?.model.part_no && (
                            <Badge variant="outline" className="h-5 px-1.5 font-mono text-[11px] font-normal">
                              {option.model.part_no}
                            </Badge>
                          )}
                          {option && (
                            <Badge variant="secondary" className="h-5 px-1.5 font-mono text-[11px] font-normal">
                              v{option.revision.revision_no}
                            </Badge>
                          )}
                          {option?.model.status === 2 && (
                            <Badge variant="destructive" className="h-5 px-1.5 text-[11px] font-normal">
                              组件已停用
                            </Badge>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                          {manufacturerName && <span>制造商：{manufacturerName}</span>}
                          <span>规格：{specText}</span>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <Badge variant="secondary" className="font-mono text-xs font-semibold">
                          ×{item.quantity}
                        </Badge>
                        <Badge
                          variant={item.required ? "default" : "outline"}
                          className="text-[11px] font-normal"
                        >
                          {item.required ? "必配" : "选配"}
                        </Badge>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="space-y-2">
                {group.items.map(({ item, index, option, manufacturerName }) => (
                  <div
                    key={item.id ?? `${item.part_model_revision_id}-${index}`}
                    className="grid grid-cols-12 items-start gap-2.5 rounded-lg border bg-background p-3"
                  >
                    <div className="col-span-12 md:col-span-7 space-y-1.5">
                      <Label className="text-[11px]">已发布组件版本 *</Label>
                      <ComponentRevisionPicker
                        allowClear={false}
                        options={selectableComponentPickerOptions}
                        disabledRevisionIds={groups.flatMap(g => g.items.filter(entry => entry.index !== index && entry.item.part_model_revision_id !== item.part_model_revision_id).map(entry => entry.item.part_model_revision_id))}
                        disabledBadgeText="已添加"
                        value={item.part_model_revision_id || null}
                        valueLabel={componentRevLabelMap.get(item.part_model_revision_id)}
                        onChange={(val, opt) => {
                          if (opt?.kind) onExpandKinds([opt.kind])
                          onChangeComponent(index, val ?? "")
                        }}
                      />
                      {option && (
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground">
                          {manufacturerName && <span>{manufacturerName}</span>}
                          {option.model.part_no && (
                            <span className="font-mono">{option.model.part_no}</span>
                          )}
                          <span>规格：{formatSpecSummary(option.revision.spec)}</span>
                          {option.model.status === 2 && (
                            <Badge variant="destructive" className="h-4 px-1 text-[10px]">
                              组件已停用
                            </Badge>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="col-span-6 md:col-span-2 space-y-1.5">
                      <Label htmlFor={`bom-quantity-${index}`} className="text-[11px]">每台数量 *</Label>
                      <Input
                        id={`bom-quantity-${index}`}
                        inputMode="numeric"
                        value={item.quantityText ?? String(item.quantity)}
                        aria-invalid={item.quantityError}
                        onBlur={() => onValidateQuantity(index)}
                        aria-describedby={item.quantityError ? `bom-quantity-error-${index}` : undefined}
                        onChange={(e) => onChangeQuantity(index, e.target.value)}
                      />
                      {item.quantityError && (
                        <p id={`bom-quantity-error-${index}`} className="text-xs text-destructive">请输入 1–512 的整数</p>
                      )}
                    </div>

                    <div className="col-span-6 md:col-span-3 flex flex-wrap items-center justify-between gap-2 pt-6">
                      <label className="flex items-center gap-1.5 text-xs">
                        <Checkbox
                          checked={item.required}
                          onCheckedChange={(checked) =>
                            onChangeRequired(index, Boolean(checked))
                          }
                        />
                        必配
                      </label>

                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="text-destructive"
                        aria-label="移除标配组件"
                        onClick={() => onRemove(index)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  )
}
