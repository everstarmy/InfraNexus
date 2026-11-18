import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { MOUNTING_TYPE_LABELS } from "@/components/receiving/receiving-meta"
import { SpecSchemaEditor, SpecSummaryGrid, validateSpecAgainstSchema } from "@/components/receiving/spec-schema-editor"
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
  mounting_type: "rack", height_u: 2, rated_power_w: null, spec: { schema_version: 1 },
}

export function DeviceModelSharedSettings({
  model, schema, canEdit, options, compatibilities, compatibilityError,
}: {
  model: CatalogModelDTO
  schema?: SpecSchemaDTO
  canEdit: boolean
  options: PublishedRevisionOption[]
  compatibilities?: ModelCompatibilityDTO[]
  compatibilityError: boolean
}) {
  const queryClient = useQueryClient()
  const [physicalDraft, setPhysicalDraft] = useState<{
    expectedVersion: number
    data: DevicePhysicalSpec
  } | null>(null)
  const [partRevisionId, setPartRevisionId] = useState("")
  const [evidence, setEvidence] = useState("")
  const locked = Boolean(model.latest_published_revision)
  const savedPhysical = model.physical_spec
  const physical = physicalDraft?.data ?? savedPhysical ?? defaultPhysicalSpec
  const specChangedRemotely = physicalDraft !== null && physicalDraft.expectedVersion !== model.version
  const labels = new Map(options.map((option) => [option.revision.id, option.label]))
  const existing = new Set(compatibilities?.map((entry) => entry.part_model_revision_id))
  const candidates = options.filter((option) =>
    option.model.status === 1 && option.model.latest_published_revision?.id === option.revision.id &&
    !existing.has(option.revision.id),
  )

  const invalidateModel = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.deviceModelsAll }),
      queryClient.invalidateQueries({ queryKey: queryKeys.selectableDeviceModels }),
    ])
  }

  const savePhysical = useMutation({
    mutationFn: () => deviceModelsService.updatePhysicalSpec(model.id, physicalDraft?.expectedVersion ?? model.version, {
      ...physical, spec: normalizeSpecPayload(physical.spec, schema),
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
    mutationFn: () => deviceModelsService.appendCompatibility(model.id, {
      part_model_revision_id: partRevisionId, evidence_note: evidence.trim(),
    }, createIdempotencyKey("device-compat")),
    onSuccess: async () => {
      setPartRevisionId("")
      setEvidence("")
      await invalidateModel()
      notify.success("已添加到型号兼容清单")
    },
    onError: (error) => notify.error(getErrorMessage(error, "添加兼容组件失败")),
  })

  const updatePhysical = (patch: Partial<DevicePhysicalSpec>) => setPhysicalDraft({
    expectedVersion: physicalDraft?.expectedVersion ?? model.version,
    data: { ...physical, ...patch },
  })

  return (
    <div className="grid grid-cols-12 gap-4">
      <Card className="col-span-12 lg:col-span-6">
        <CardHeader>
          <CardTitle>型号形态与规格</CardTitle>
          <CardDescription>所有配置共用，首个配置发布后锁定。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {canEdit && !locked ? (
            <>
              <div className="grid grid-cols-12 gap-3">
                <div className="col-span-12 space-y-1 sm:col-span-4">
                  <Label htmlFor="model-mounting-type">安装形态</Label>
                  <NativeSelect id="model-mounting-type" value={physical.mounting_type} onChange={(event) => {
                    const mountingType = event.target.value as MountingType
                    updatePhysical({ mounting_type: mountingType, height_u: mountingType === "rack" ? physical.height_u ?? 2 : null })
                  }}>
                    {Object.entries(MOUNTING_TYPE_LABELS).map(([value, label]) => (
                      <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>
                <div className="col-span-6 space-y-1 sm:col-span-4">
                  <Label htmlFor="model-height-u">机架高度（U）</Label>
                  <Input id="model-height-u" type="number" min={1} disabled={physical.mounting_type !== "rack"}
                    value={physical.height_u ?? ""} onChange={(event) => updatePhysical({ height_u: event.target.value ? event.target.valueAsNumber : null })} />
                </div>
                <div className="col-span-6 space-y-1 sm:col-span-4">
                  <Label htmlFor="model-rated-power">额定功率（W）</Label>
                  <Input id="model-rated-power" type="number" min={1} value={physical.rated_power_w ?? ""}
                    onChange={(event) => updatePhysical({ rated_power_w: event.target.value ? event.target.valueAsNumber : null })} />
                </div>
              </div>
              <SpecSchemaEditor schema={schema} value={physical.spec} onChange={(spec) => updatePhysical({ spec })} />
              {specChangedRemotely && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span>型号已更新。请先载入最新规格，再重新应用需要的修改。</span>
                  <Button size="sm" variant="outline" onClick={() => setPhysicalDraft(null)}>载入最新规格</Button>
                </div>
              )}
              <Button size="sm" disabled={savePhysical.isPending || !schema || specChangedRemotely} onClick={() => {
                const error = validateSpecAgainstSchema(physical.spec, schema)
                if (error || (physical.mounting_type === "rack" && (!Number.isInteger(physical.height_u) || (physical.height_u ?? 0) < 1)) ||
                    (physical.rated_power_w !== null && (!Number.isInteger(physical.rated_power_w) || physical.rated_power_w < 1))) {
                  notify.warning(error ?? "请填写有效的机架高度和额定功率")
                  return
                }
                savePhysical.mutate()
              }}>保存型号规格</Button>
            </>
          ) : savedPhysical ? (
            <>
              <p className="text-sm">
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
      <Card className="col-span-12 lg:col-span-6">
        <CardHeader>
          <CardTitle>型号兼容清单</CardTitle>
          <CardDescription>追加已核验的组件后，所有配置均可选用。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {compatibilityError ? (
            <p className="text-sm text-destructive">无法加载兼容清单，请刷新后重试。</p>
          ) : compatibilities ? (
            compatibilities.length ? (
              <ul className="max-h-52 divide-y overflow-y-auto rounded-md border">
                {compatibilities.map((entry) => (
                  <li className="px-3 py-2 text-sm" key={entry.id}>
                    <div>{labels.get(entry.part_model_revision_id) ?? entry.part_model_revision_id}</div>
                    <div className="text-xs text-muted-foreground">{entry.evidence_note}</div>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted-foreground">暂无已确认的兼容组件。</p>
          ) : <p className="text-sm text-muted-foreground">正在加载兼容清单…</p>}
          {canEdit && model.status === 1 && Boolean(compatibilities) && (
            <>
              <Label htmlFor="model-compatible-part">组件版本</Label>
              <NativeSelect id="model-compatible-part" value={partRevisionId} onChange={(event) => setPartRevisionId(event.target.value)}>
                <NativeSelectOption value="">选择已发布的组件版本</NativeSelectOption>
                {candidates.map((option) => (
                  <NativeSelectOption key={option.revision.id} value={option.revision.id}>{option.label}</NativeSelectOption>
                ))}
              </NativeSelect>
              <Label htmlFor="model-compatibility-evidence">验证依据</Label>
              <Input id="model-compatibility-evidence" value={evidence} maxLength={1024} onChange={(event) => setEvidence(event.target.value)} />
              <Button size="sm" disabled={!partRevisionId || !evidence.trim() || addCompatible.isPending} onClick={() => addCompatible.mutate()}>
                确认并添加兼容组件
              </Button>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
