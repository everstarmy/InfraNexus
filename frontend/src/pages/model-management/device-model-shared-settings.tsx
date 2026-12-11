import { useMemo, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { ChevronsDownUp, ChevronsUpDown, Lock, Search, X } from "lucide-react"
import {
  ComponentRevisionPicker,
  type ComponentRevisionPickerOption,
} from "@/components/receiving/component-revision-picker"
import {
  COMPONENT_KIND_LABELS,
  MOUNTING_TYPE_LABELS,
  labelComponentKind,
} from "@/components/receiving/receiving-meta"
import { SpecSchemaEditor, SpecSummaryGrid, validateSpecAgainstSchema } from "@/components/receiving/spec-schema-editor"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { getErrorMessage, isVersionConflict } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import { createIdempotencyKey, normalizeSpecPayload, type SpecSchemaDTO } from "@/services/receiving-metadata"
import {
  deviceModelsService,
  type CatalogModelDTO,
  type DevicePhysicalSpec,
  type ModelCompatibilityDTO,
  type MountingType,
  type PublishedRevisionOption,
} from "@/services/receiving-models"

const defaultPhysicalSpec: DevicePhysicalSpec = {
  mounting_type: "rack",
  height_u: 2,
  rated_power_w: null,
  spec: { schema_version: 1 },
}

const KIND_ORDER = Object.keys(COMPONENT_KIND_LABELS)

export function useSharedSettingsDraft() {
  const [physicalDraft, setPhysicalDraft] = useState<{
    expectedVersion: number
    data: DevicePhysicalSpec
  } | null>(null)
  const [partRevisionIds, setPartRevisionIds] = useState<string[]>([])
  const [pickedOptions, setPickedOptions] = useState<Record<string, ComponentRevisionPickerOption>>({})
  const [evidence, setEvidence] = useState("")
  return { physicalDraft, setPhysicalDraft, partRevisionIds, setPartRevisionIds, pickedOptions, setPickedOptions, evidence, setEvidence }
}

export function DeviceModelSharedSettings({
  model,
  schema,
  canEdit,
  options,
  compatibilities,
  compatibilityError,
  draft,
}: {
  model: CatalogModelDTO
  schema?: SpecSchemaDTO
  canEdit: boolean
  options: PublishedRevisionOption[]
  compatibilities?: ModelCompatibilityDTO[]
  compatibilityError: boolean
  draft: ReturnType<typeof useSharedSettingsDraft>
}) {
  const queryClient = useQueryClient()
  const { physicalDraft, setPhysicalDraft, partRevisionIds, setPartRevisionIds, pickedOptions, setPickedOptions, evidence, setEvidence } = draft
  const [compatSearch, setCompatSearch] = useState("")
  const [collapsedKinds, setCollapsedKinds] = useState<Set<string>>(() => new Set())

  const locked = Boolean(model.latest_published_revision)
  const savedPhysical = model.physical_spec
  const physical = physicalDraft?.data ?? savedPhysical ?? defaultPhysicalSpec
  const specChangedRemotely = physicalDraft !== null && physicalDraft.expectedVersion !== model.version

  const metaMap = useMemo(() => {
    const map = new Map<string, { label: string; kind: string }>()
    for (const option of options) {
      map.set(option.revision.id, {
        label: option.label,
        kind: option.model.kind ?? "other",
      })
    }
    for (const [revId, opt] of Object.entries(pickedOptions)) {
      if (!map.has(revId)) {
        map.set(revId, { label: opt.label, kind: opt.kind })
      }
    }
    return map
  }, [options, pickedOptions])

  const labels = useMemo(
    () => new Map(Array.from(metaMap.entries()).map(([k, v]) => [k, v.label])),
    [metaMap],
  )

  const existing = useMemo(
    () => new Set(compatibilities?.map((entry) => entry.part_model_revision_id)),
    [compatibilities],
  )

  const groupedCompatibilities = useMemo(() => {
    const q = compatSearch.trim().toLowerCase()
    const buckets = new Map<
      string,
      Array<{ entry: ModelCompatibilityDTO; label: string }>
    >()
    for (const entry of compatibilities ?? []) {
      const meta = metaMap.get(entry.part_model_revision_id)
      const kind = meta?.kind || "other"
      const label = meta?.label ?? entry.part_model_revision_id
      if (q && !`${label} ${entry.evidence_note}`.toLowerCase().includes(q)) {
        continue
      }
      const list = buckets.get(kind) ?? []
      list.push({ entry, label })
      buckets.set(kind, list)
    }
    const orderedKinds = [
      ...KIND_ORDER.filter((k) => buckets.has(k)),
      ...Array.from(buckets.keys()).filter((k) => !KIND_ORDER.includes(k)),
    ]
    return orderedKinds.map((kind) => ({
      kind,
      items: buckets.get(kind) ?? [],
    }))
  }, [compatibilities, compatSearch, metaMap])

  const presentKinds = useMemo(
    () => groupedCompatibilities.map((g) => g.kind),
    [groupedCompatibilities],
  )
  const expandedKinds = useMemo(
    () =>
      compatSearch.trim()
        ? presentKinds
        : presentKinds.filter((kind) => !collapsedKinds.has(kind)),
    [collapsedKinds, compatSearch, presentKinds],
  )
  const allCollapsed = presentKinds.length > 0 && expandedKinds.length === 0

  const invalidateModel = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.deviceModelsAll }),
      queryClient.invalidateQueries({ queryKey: queryKeys.selectableDeviceModels }),
    ])
  }

  const savePhysical = useMutation({
    mutationFn: () =>
      deviceModelsService.updatePhysicalSpec(model.id, physicalDraft?.expectedVersion ?? model.version, {
        ...physical,
        spec: normalizeSpecPayload(physical.spec, schema),
      }),
    onSuccess: async () => {
      await invalidateModel()
      setPhysicalDraft(null)
      notify.success("型号形态与规格已保存")
    },
    onError: (error) => {
      if (isVersionConflict(error)) void invalidateModel()
      notify.error(getErrorMessage(error, "保存型号规格失败"))
    },
  })

  const addCompatible = useMutation({
    mutationFn: async () => {
      const note = evidence.trim()
      const succeeded: string[] = []
      const failed: Array<{ id: string; error: unknown }> = []
      for (const revId of partRevisionIds) {
        try {
          await deviceModelsService.appendCompatibility(
            model.id,
            { part_model_revision_id: revId, evidence_note: note },
            createIdempotencyKey("device-compat"),
          )
          succeeded.push(revId)
        } catch (error) {
          failed.push({ id: revId, error })
        }
      }
      return { succeeded, failed }
    },
    onSuccess: async ({ succeeded, failed }) => {
      if (succeeded.length > 0) {
        await invalidateModel()
      }
      if (failed.length === 0) {
        setPartRevisionIds([])
        setEvidence("")
        notify.success(
          succeeded.length > 1
            ? `已添加 ${succeeded.length} 个兼容组件`
            : "已添加到型号兼容清单",
        )
        return
      }
      setPartRevisionIds(failed.map((item) => item.id))
      const firstMsg = getErrorMessage(failed[0].error, "添加兼容组件失败")
      if (succeeded.length > 0) {
        notify.warning(`已添加 ${succeeded.length} 个，${failed.length} 个失败：${firstMsg}`)
      } else {
        notify.error(firstMsg)
      }
    },
    onError: (error) => notify.error(getErrorMessage(error, "添加兼容组件失败")),
  })

  const updatePhysical = (patch: Partial<DevicePhysicalSpec>) =>
    setPhysicalDraft({
      expectedVersion: physicalDraft?.expectedVersion ?? model.version,
      data: { ...physical, ...patch },
    })

  return (
    <>
      <div className="col-span-12 lg:col-span-5 split-workspace-pane">
        <Card className="overflow-hidden">
          <CardHeader className="border-b pb-3">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="text-sm">型号形态与规格</CardTitle>
              {locked && (
                <Badge variant="secondary" className="gap-1 text-[11px] font-normal">
                  <Lock className="size-3" />
                  已锁定
                </Badge>
              )}
            </div>
            <CardDescription className="text-xs">
              所有配置共用，首个配置发布后锁定。
            </CardDescription>
          </CardHeader>
          <CardContent className="split-workspace-scroll space-y-3 pt-4 pb-6">
            {canEdit && !locked ? (
              <>
                <div className="grid grid-cols-12 gap-3">
                  <div className="col-span-12 space-y-1 sm:col-span-4">
                    <Label htmlFor="model-mounting-type">安装形态</Label>
                    <NativeSelect
                      id="model-mounting-type"
                      className="w-full"
                      value={physical.mounting_type}
                      onChange={(event) => {
                        const mountingType = event.target.value as MountingType
                        updatePhysical({
                          mounting_type: mountingType,
                          height_u: mountingType === "rack" ? physical.height_u ?? 2 : null,
                        })
                      }}
                    >
                      {Object.entries(MOUNTING_TYPE_LABELS).map(([value, label]) => (
                        <NativeSelectOption key={value} value={value}>
                          {label}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>
                  <div className="col-span-6 space-y-1 sm:col-span-4">
                    <Label htmlFor="model-height-u">机架高度（U）</Label>
                    <Input
                      id="model-height-u"
                      type="number"
                      min={1}
                      disabled={physical.mounting_type !== "rack"}
                      value={physical.height_u ?? ""}
                      onChange={(event) =>
                        updatePhysical({ height_u: event.target.value ? event.target.valueAsNumber : null })
                      }
                    />
                  </div>
                  <div className="col-span-6 space-y-1 sm:col-span-4">
                    <Label htmlFor="model-rated-power">额定功率（W）</Label>
                    <Input
                      id="model-rated-power"
                      type="number"
                      min={1}
                      value={physical.rated_power_w ?? ""}
                      onChange={(event) =>
                        updatePhysical({ rated_power_w: event.target.value ? event.target.valueAsNumber : null })
                      }
                    />
                  </div>
                </div>
                <SpecSchemaEditor
                  schema={schema}
                  value={physical.spec}
                  onChange={(spec) => updatePhysical({ spec })}
                />
                {specChangedRemotely && (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span>型号已更新。请先载入最新规格，再重新应用需要的修改。</span>
                    <Button size="sm" variant="outline" onClick={() => setPhysicalDraft(null)}>
                      载入最新规格
                    </Button>
                  </div>
                )}
                <Button
                  size="sm"
                  disabled={savePhysical.isPending || !schema || specChangedRemotely}
                  onClick={() => {
                    const error = validateSpecAgainstSchema(physical.spec, schema)
                    if (
                      error ||
                      (physical.mounting_type === "rack" &&
                        (!Number.isInteger(physical.height_u) || (physical.height_u ?? 0) < 1)) ||
                      (physical.rated_power_w !== null &&
                        (!Number.isInteger(physical.rated_power_w) || physical.rated_power_w < 1))
                    ) {
                      notify.warning(error ?? "请填写有效的机架高度和额定功率")
                      return
                    }
                    savePhysical.mutate()
                  }}
                >
                  保存型号规格
                </Button>
              </>
            ) : savedPhysical ? (
              <>
                <p className="text-sm font-medium">
                  {MOUNTING_TYPE_LABELS[savedPhysical.mounting_type]}
                  {savedPhysical.height_u === null ? "" : ` · ${savedPhysical.height_u}U`}
                  {savedPhysical.rated_power_w === null ? "" : ` · ${savedPhysical.rated_power_w} W`}
                </p>
                <SpecSummaryGrid schema={schema} spec={savedPhysical.spec} />
              </>
            ) : (
              <p className="text-sm text-muted-foreground">尚未填写型号规格。</p>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="col-span-12 lg:col-span-7 split-workspace-pane">
        <Card className="overflow-hidden">
          <CardHeader className="border-b pb-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <CardTitle className="text-sm">型号兼容清单</CardTitle>
                  {compatibilities && (
                    <Badge variant="secondary" className="font-mono text-[11px]">
                      {compatibilities.length} 项
                    </Badge>
                  )}
                </div>
                <CardDescription className="text-xs">
                  按组件分类维护已核验硬件兼容性清单（HCL），追加后所有配置均可选用。
                </CardDescription>
              </div>
              {presentKinds.length > 0 && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    setCollapsedKinds(allCollapsed ? new Set() : new Set(presentKinds))
                  }
                >
                  {allCollapsed ? (
                    <>
                      <ChevronsUpDown className="mr-1 size-3.5" />
                      全部展开
                    </>
                  ) : (
                    <>
                      <ChevronsDownUp className="mr-1 size-3.5" />
                      全部收起
                    </>
                  )}
                </Button>
              )}
            </div>

            {compatibilities && compatibilities.length > 0 && (
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={compatSearch}
                  onChange={(e) => setCompatSearch(e.target.value)}
                  placeholder="筛选已确认兼容的组件名称、料号或验证依据…"
                  className="h-8 pl-8 text-xs"
                />
              </div>
            )}
          </CardHeader>

          <CardContent className="split-workspace-scroll pt-3 pb-4">
            {compatibilityError ? (
              <p className="text-sm text-destructive">无法加载兼容清单，请刷新后重试。</p>
            ) : !compatibilities ? (
              <p className="text-sm text-muted-foreground">正在加载兼容清单…</p>
            ) : compatibilities.length === 0 ? (
              <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
                暂无已确认的兼容组件，请在下方按分类检索并批量添加。
              </div>
            ) : groupedCompatibilities.length === 0 ? (
              <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
                当前筛选条件下没有匹配的兼容组件。
              </div>
            ) : (
              <Accordion
                multiple
                value={expandedKinds}
                onValueChange={(nextExpanded) => {
                  if (compatSearch.trim()) return
                  const expandedSet = new Set(nextExpanded as string[])
                  setCollapsedKinds(
                    new Set(presentKinds.filter((kind) => !expandedSet.has(kind))),
                  )
                }}
              >
                {groupedCompatibilities.map((group) => (
                  <AccordionItem key={group.kind} value={group.kind}>
                    <AccordionTrigger className="px-2 py-2.5 text-xs font-medium hover:no-underline hover:bg-muted/40">
                      <div className="flex items-center gap-2">
                        <span>{labelComponentKind(group.kind)}</span>
                        <Badge variant="secondary" className="h-4 px-1.5 font-mono text-[10px] font-normal">
                          {group.items.length} 项
                        </Badge>
                      </div>
                    </AccordionTrigger>
                    <AccordionContent className="pb-2">
                      <ul className="divide-y rounded-md border bg-background">
                        {group.items.map(({ entry, label }) => (
                          <li className="px-3 py-2 text-sm" key={entry.id}>
                            <div className="font-medium leading-snug">{label}</div>
                            <div className="mt-0.5 text-xs text-muted-foreground">
                              依据：{entry.evidence_note}
                            </div>
                          </li>
                        ))}
                      </ul>
                    </AccordionContent>
                  </AccordionItem>
                ))}
              </Accordion>
            )}
          </CardContent>

          {canEdit && model.status === 1 && Boolean(compatibilities) && (
            <div className="shrink-0 space-y-2.5 border-t bg-muted/20 p-4">
              <div className="space-y-1.5">
                <Label htmlFor="model-compatible-part" className="text-xs">
                  追加兼容组件（支持分类筛选与多选）
                </Label>
                <ComponentRevisionPicker
                  multiple
                  id="model-compatible-part"
                  value={partRevisionIds}
                  valueLabels={Object.fromEntries(labels)}
                  disabledRevisionIds={existing}
                  onChange={(revIds, selectedOptions) => {
                    setPartRevisionIds(revIds)
                    if (selectedOptions.length > 0) {
                      setPickedOptions((prev) => {
                        const next = { ...prev }
                        for (const opt of selectedOptions) {
                          next[opt.revisionId] = opt
                        }
                        return next
                      })
                    }
                  }}
                />
                {partRevisionIds.length > 0 && (
                  <div className="flex max-h-20 flex-wrap gap-1.5 overflow-y-auto pt-1">
                    {partRevisionIds.map((revId) => {
                      const label = labels.get(revId) ?? revId
                      return (
                        <Badge key={revId} variant="secondary" className="max-w-full gap-1 pr-1 font-normal">
                          <span className="truncate">{label}</span>
                          <button
                            type="button"
                            className="rounded-sm p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                            aria-label={`移除 ${label}`}
                            onClick={() => setPartRevisionIds((prev) => prev.filter((id) => id !== revId))}
                          >
                            <X className="size-3" />
                          </button>
                        </Badge>
                      )
                    })}
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="flex-1 space-y-1.5">
                  <Label htmlFor="model-compatibility-evidence" className="text-xs">
                    验证依据 *
                  </Label>
                  <Input
                    id="model-compatibility-evidence"
                    value={evidence}
                    maxLength={1024}
                    placeholder="如：官方硬件兼容性清单 HCL v2.3"
                    onChange={(event) => setEvidence(event.target.value)}
                  />
                </div>
                <Button
                  size="sm"
                  className="shrink-0"
                  disabled={partRevisionIds.length === 0 || !evidence.trim() || addCompatible.isPending}
                  onClick={() => addCompatible.mutate()}
                >
                  {partRevisionIds.length > 1
                    ? `确认并添加 (${partRevisionIds.length})`
                    : "确认并添加兼容组件"}
                </Button>
              </div>
            </div>
          )}
        </Card>
      </div>
    </>
  )
}
