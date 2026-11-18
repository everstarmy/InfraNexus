import { useEffect, useMemo, useState } from "react"
import { useParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Plus, Save, Trash2 } from "lucide-react"
import { useConfirm } from "@/components/common/confirm-dialog"
import {
  AssetStatusBadge,
  labelComponentKind,
  labelDeviceCategory,
  useCompanyName,
  useReceivingMetadata,
} from "@/components/receiving/receiving-meta"
import { ReceivingHistorySheet } from "@/components/receiving/receiving-history-sheet"
import type { VersionConflictState } from "@/components/receiving/version-conflict-alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { getErrorMessage, getReceivingError, isVersionConflict } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import {
  createIdempotencyKey,
} from "@/services/receiving-metadata"
import {
  deviceModelsService,
  listPublishedComponentRevisions,
  type CatalogRevisionDTO,
  type ModelCompatibilityDTO,
  type ModelStandardComponentInput,
} from "@/services/receiving-models"
import { useAuth } from "@/stores/auth-context"
import { DeviceModelSharedSettings } from "./device-model-shared-settings"
import { ModelRevisionShell } from "./model-revision-shell"

interface DeviceRevisionFormState {
  name: string
  description: string
  standard_components: ModelStandardComponentInput[]
}

function toFormState(rev: CatalogRevisionDTO): DeviceRevisionFormState {
  return {
    name: rev.name ?? "",
    description: rev.description ?? "",
    standard_components: (rev.standard_components ?? []).map((c) => ({
      id: c.id,
      part_model_revision_id: c.part_model_revision_id,
      quantity: c.quantity,
      required: c.required,
    })),

  }
}

export default function DeviceModelDetailPage() {
  const { id = "" } = useParams<{ id: string }>()
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const { can } = useAuth()

  const canRead = can("model-management:device-models:read")
  const canCreateRev = can("model-management:device-models:create")
  const canUpdateRev = can("model-management:device-models:update")
  const canDeleteRev = can("model-management:device-models:delete")
  const canPublishRev = can("model-management:device-models:publish")
  const canStatusRev = can("model-management:device-models:status")
  const canHistory = can("model-management:device-models:history")
  const canReadComponents = can("model-management:component-models:read")

  const [selectedRevisionId, setSelectedRevisionId] = useState<string | null>(null)
  const [form, setForm] = useState<DeviceRevisionFormState>(() => ({
    name: "",
    description: "",
    standard_components: [],
  }))
  const [dirty, setDirty] = useState(false)
  const [conflict, setConflict] = useState<VersionConflictState | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)

  const metadataQuery = useReceivingMetadata(canRead)

  const publishedComponentOptionsQuery = useQuery({
    queryKey: queryKeys.publishedComponentRevisions,
    queryFn: ({ signal }) => listPublishedComponentRevisions(signal),
    enabled: canRead && canReadComponents,
    staleTime: 60 * 1000,
  })

  const modelQuery = useQuery({
    queryKey: queryKeys.deviceModel(id),
    queryFn: ({ signal }) => deviceModelsService.get(id, signal),
    enabled: canRead && Boolean(id),
  })

  const revisionsQuery = useQuery({
    queryKey: queryKeys.deviceModelRevisions(id, { page: 1, page_size: 100 }),
    queryFn: ({ signal }) => deviceModelsService.listRevisions(id, { page: 1, page_size: 100 }, signal),
    enabled: canRead && Boolean(id),
  })

  const revisions = useMemo(() => {
    const items = [...(revisionsQuery.data?.data.items ?? [])]
    return items.sort((a, b) => b.revision_no - a.revision_no)
  }, [revisionsQuery.data])

  useEffect(() => {
    if (revisions.length === 0) {
      setSelectedRevisionId(null)
      return
    }
    if (!selectedRevisionId || !revisions.some((r) => r.id === selectedRevisionId)) {
      setSelectedRevisionId(revisions[0].id)
      setDirty(false)
      setConflict(null)
    }
  }, [revisions, selectedRevisionId])

  const revisionDetailQuery = useQuery({
    queryKey: queryKeys.deviceModelRevision(id, selectedRevisionId ?? ""),
    queryFn: ({ signal }) => deviceModelsService.getRevision(id, selectedRevisionId!, signal),
    enabled: canRead && Boolean(id) && Boolean(selectedRevisionId),
  })

  const selectedRevision = revisionDetailQuery.data?.data

  useEffect(() => {
    if (selectedRevision && !dirty) {
      setForm(toFormState(selectedRevision))
    }
  }, [selectedRevision, dirty])

  const model = modelQuery.data?.data
  const deviceSchema = metadataQuery.data?.data.spec_schemas.device
  const compatibilitiesQuery = useQuery({
    queryKey: [...queryKeys.deviceModelsAll, "compatibilities", id],
    queryFn: async ({ signal }) => {
      const entries: ModelCompatibilityDTO[] = []
      for (let page = 1; ; page += 1) {
        const { data } = await deviceModelsService.listCompatibilities(id, page, signal)
        entries.push(...data.items)
        if (!data.items.length || entries.length >= data.total) return entries
      }
    },
    enabled: canRead && Boolean(id),
  })
  const compatibilities = compatibilitiesQuery.data
  const componentKinds = metadataQuery.data?.data.component_kinds ?? []
  const componentRevOptions = publishedComponentOptionsQuery.data ?? []
  const selectableComponentRevOptions = useMemo(
    () => componentRevOptions.filter((opt) =>
      opt.model.status === 1 && compatibilities?.some((entry) => entry.part_model_revision_id === opt.revision.id),
    ),
    [componentRevOptions, compatibilities],
  )

  const componentRevLabelMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const opt of componentRevOptions) {
      map.set(opt.revision.id, opt.label)
    }
    return map
  }, [componentRevOptions])

  const manufacturerQuery = useCompanyName(model?.manufacturer_id, canRead)
  const manufacturerName = model
    ? (manufacturerQuery.data?.data.name ?? model.manufacturer_id)
    : "—"

  const patchForm = (updater: (prev: DeviceRevisionFormState) => DeviceRevisionFormState) => {
    setForm((prev) => updater(prev))
    setDirty(true)
  }

  const validateDraft = (): string | null => {
    if (!form.name.trim()) {
      return "请填写配置名称"
    }
    if (form.name.trim().length > 128) {
      return "配置名称长度不能超过 128 个字符"
    }
    if (form.description.trim().length > 1024) {
      return "配置说明长度不能超过 1024 个字符"
    }
    for (const c of form.standard_components) {
      if (!c.part_model_revision_id) return "标配组件必须选择已发布的组件版本"
      if (c.quantity < 1 || c.quantity > 512) return "每条标配组件数量需在 1～512 之间"
    }
    return null
  }

  const createRevisionMutation = useMutation({
    mutationFn: (fromRevisionId: string | null) =>
      deviceModelsService.createRevision(id, fromRevisionId, createIdempotencyKey("dev-rev")),
    onSuccess: (res) => {
      notify.success(`已创建设备版本草稿 v${res.data.revision_no}`)
      setDirty(false)
      setConflict(null)
      setSelectedRevisionId(res.data.id)
      queryClient.invalidateQueries({ queryKey: queryKeys.deviceModelsAll })
    },
    onError: (err) => notify.error(getErrorMessage(err, "创建版本失败")),
  })

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!selectedRevision) throw new Error("missing revision")
      return deviceModelsService.updateRevision(id, selectedRevision.id, selectedRevision.version, {
        name: form.name.trim(),
        description: form.description.trim(),
        standard_components: form.standard_components.map((c) => ({
          ...(c.id ? { id: c.id } : {}),
          part_model_revision_id: c.part_model_revision_id,
          quantity: c.quantity,
          required: c.required,
        })),
      })
    },
    onSuccess: (res) => {
      notify.success("设备型号版本草稿已保存")
      setDirty(false)
      setConflict(null)
      setForm(toFormState(res.data))
      queryClient.invalidateQueries({ queryKey: queryKeys.deviceModelsAll })
      queryClient.invalidateQueries({ queryKey: queryKeys.publishedDeviceRevisions })
      queryClient.invalidateQueries({ queryKey: queryKeys.selectableDeviceRevisionsAll })
    },
    onError: (err) => {
      if (isVersionConflict(err)) {
        const info = getReceivingError(err)
        setConflict({
          message: getErrorMessage(err, "该设备型号版本已被他人修改"),
          currentVersion: info?.current_version,
          localSummary: `已保留本地草稿（${form.standard_components.length} 项标配）`,
        })
        return
      }
      notify.error(getErrorMessage(err, "保存设备版本草稿失败"))
    },
  })

  const deleteRevisionMutation = useMutation({
    mutationFn: (rev: CatalogRevisionDTO) => deviceModelsService.deleteRevision(id, rev.id, rev.version),
    onSuccess: () => {
      notify.success("草稿版本已删除")
      setDirty(false)
      setConflict(null)
      queryClient.invalidateQueries({ queryKey: queryKeys.deviceModelsAll })
    },
    onError: (err) => notify.error(getErrorMessage(err, "删除版本失败")),
  })

  const publishRevisionMutation = useMutation({
    mutationFn: (rev: CatalogRevisionDTO) =>
      deviceModelsService.publishRevision(id, rev.id, rev.version, createIdempotencyKey("dev-pub")),
    onSuccess: (res) => {
      notify.success(`设备版本 v${res.data.revision_no} 已发布，可供到货单选用`)
      setDirty(false)
      setConflict(null)
      queryClient.invalidateQueries({ queryKey: queryKeys.deviceModelsAll })
      queryClient.invalidateQueries({ queryKey: queryKeys.publishedDeviceRevisions })
      queryClient.invalidateQueries({ queryKey: queryKeys.selectableDeviceRevisionsAll })
      queryClient.invalidateQueries({ queryKey: queryKeys.selectableDeviceModels })
    },
    onError: (err) => {
      if (isVersionConflict(err)) {
        const info = getReceivingError(err)
        setConflict({
          message: getErrorMessage(err, "设备版本状态已变化，请重新加载后确认"),
          currentVersion: info?.current_version,
        })
        return
      }
      notify.error(getErrorMessage(err, "发布版本失败（请检查标配组件是否均已配置确认兼容规则）"))
    },
  })

  const toggleRevisionStatusMutation = useMutation({
    mutationFn: ({ rev, nextStatus }: { rev: CatalogRevisionDTO; nextStatus: number }) =>
      deviceModelsService.setRevisionStatus(id, rev.id, rev.version, nextStatus),
    onSuccess: async (res, vars) => {
      notify.success(`设备版本 v${res.data.revision_no} 已${vars.nextStatus === 1 ? "启用" : "停用"}`)
      setConflict(null)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.deviceModelRevision(id, res.data.id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.deviceModelRevisionsAll(id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.deviceModel(id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.deviceModelsAll }),
        queryClient.invalidateQueries({ queryKey: queryKeys.selectableDeviceRevisionsAll }),
        queryClient.invalidateQueries({ queryKey: queryKeys.selectableDeviceModels }),
        queryClient.invalidateQueries({ queryKey: queryKeys.publishedDeviceRevisions }),
      ])
    },
    onError: (err) => {
      if (isVersionConflict(err)) {
        const info = getReceivingError(err)
        setConflict({
          message: getErrorMessage(err, "设备版本状态已被他人更新，请重新加载后确认"),
          currentVersion: info?.current_version,
        })
        return
      }
      notify.error(getErrorMessage(err, "变更版本启用状态失败"))
    },
  })

  const isDraft = selectedRevision?.state === "draft"
  const editable = Boolean(isDraft && canUpdateRev)

  return (
    <>
      <ModelRevisionShell
        backUrl="/model-management/device-models"
        titlePrefix="设备型号"
        model={model}
        modelContent={model && (
          <DeviceModelSharedSettings
            key={model.id}
            model={model}
            schema={deviceSchema}
            canEdit={canUpdateRev}
            options={componentRevOptions}
            compatibilities={compatibilities}
            compatibilityError={compatibilitiesQuery.isError}
          />
        )}
        manufacturerName={manufacturerName}
        typeLabel={labelDeviceCategory(model?.category)}
        revisions={revisions}
        selectedRevisionId={selectedRevisionId}
        selectedRevision={selectedRevision}
        loading={modelQuery.isLoading || revisionsQuery.isLoading}
        conflict={conflict}
        onReloadConflict={async () => {
          setDirty(false)
          await Promise.all([modelQuery.refetch(), revisionsQuery.refetch(), revisionDetailQuery.refetch()])
          setConflict(null)
        }}
        onDismissConflict={() => setConflict(null)}
        canCreateRevision={canCreateRev}
        canDeleteRevision={canDeleteRev}
        canPublishRevision={canPublishRev}
        supportsRevisionStatus
        canToggleRevisionStatus={canStatusRev}
        canHistory={canHistory}
        creatingRevision={createRevisionMutation.isPending}
        publishingRevision={publishRevisionMutation.isPending}
        togglingRevisionStatus={toggleRevisionStatusMutation.isPending}
        onSelectRevision={(revId) => {
          setSelectedRevisionId(revId)
          setDirty(false)
          setConflict(null)
        }}
        onCreateRevision={(fromId) => createRevisionMutation.mutate(fromId)}
        onDeleteRevision={(rev) => {
          confirm({
            title: `删除设备草稿版本 v${rev.revision_no}`,
            description: "删除后该配置的标配明细将一并清除，不可恢复。",
            confirmText: "确认删除",
            tone: "destructive",
            onConfirm: () => deleteRevisionMutation.mutateAsync(rev),
          })
        }}
        onPublishRevision={(rev) => {
          if (!model?.physical_spec) {
            notify.warning("请先保存型号形态与规格，再发布配置")
            return
          }
          if (dirty) {
            notify.warning("当前草稿存在未保存更改，请先保存后再发布")
            return
          }
          const err = validateDraft()
          if (err) {
            notify.warning(err)
            return
          }
          confirm({
            title: `发布设备版本 v${rev.revision_no}`,
            description: "发布后版本内容永久只读，将可供新建到货单选择。",
            confirmText: "确认发布",
            onConfirm: () => publishRevisionMutation.mutateAsync(rev),
          })
        }}
        onToggleRevisionStatus={(rev, nextStatus) => {
          const actionText = nextStatus === 1 ? "启用" : "停用"
          confirm({
            title: `${actionText}设备配置版本 v${rev.revision_no}`,
            description:
              nextStatus === 2
                ? "停用后新建到货单明细将不再列出该配置版本；已有的到货单、验收单和设备资产不受影响。"
                : "启用后该配置版本将重新出现在新建到货单明细的可选列表中。",
            confirmText: `确认${actionText}`,
            tone: nextStatus === 2 ? "destructive" : "default",
            onConfirm: () => toggleRevisionStatusMutation.mutateAsync({ rev, nextStatus }),
          })
        }}
        onOpenHistory={() => setHistoryOpen(true)}
      >
        {selectedRevision && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>·</span>
                <span>标配组件 {form.standard_components.length}</span>
                <span>·</span>
              </div>

              {editable && (
                <Button
                  size="sm"
                  disabled={saveMutation.isPending}
                  onClick={() => {
                    const err = validateDraft()
                    if (err) {
                      notify.warning(err)
                      return
                    }
                    saveMutation.mutate()
                  }}
                >
                  <Save className="mr-1.5 size-3.5" />
                  {saveMutation.isPending ? "保存中..." : "保存全部草稿内容"}
                </Button>
              )}
            </div>

            <Tabs defaultValue="general" className="w-full">
              <TabsList className="flex-wrap h-auto">
                <TabsTrigger value="general">配置说明</TabsTrigger>
                <TabsTrigger value="standard">标配组件 ({form.standard_components.length})</TabsTrigger>
              </TabsList>

              <TabsContent value="general" className="mt-4 space-y-5">
                <div className="grid grid-cols-12 gap-4">
                  <div className="col-span-12 md:col-span-5 space-y-1.5">
                    <Label htmlFor="dev-rev-name" className="text-xs">
                      配置名称 *
                    </Label>
                    <Input
                      id="dev-rev-name"
                      maxLength={128}
                      disabled={!editable}
                      value={form.name}
                      placeholder="例如：512 GB 内存 / 4 盘"
                      onChange={(e) => patchForm((prev) => ({ ...prev, name: e.target.value }))}
                    />
                  </div>
                  <div className="col-span-12 md:col-span-7 space-y-1.5">
                    <Label htmlFor="dev-rev-desc" className="text-xs">
                      配置说明
                    </Label>
                    <Textarea
                      id="dev-rev-desc"
                      rows={1}
                      maxLength={1024}
                      disabled={!editable}
                      value={form.description}
                      placeholder="可选，描述该版本的配置规格、用途或区别"
                      onChange={(e) => patchForm((prev) => ({ ...prev, description: e.target.value }))}
                    />
                  </div>
                </div>

              </TabsContent>

              <TabsContent value="standard" className="mt-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-muted-foreground">
                    定义每台设备出厂标配组件及数量（供到货单快速带出计划配置）。发布前每项标配需在上方型号兼容清单中存在已确认兼容规则。
                  </p>
                  {editable && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={selectableComponentRevOptions.length === 0}
                      onClick={() =>
                        patchForm((prev) => ({
                          ...prev,
                          standard_components: [
                            ...prev.standard_components,
                            {
                              part_model_revision_id: selectableComponentRevOptions[0]?.revision.id ?? "",
                              quantity: 1,
                              required: true,
                            },
                          ],
                        }))
                      }
                    >
                      <Plus className="mr-1.5 size-3.5" />
                      新增标配组件
                    </Button>
                  )}
                </div>

                {form.standard_components.length === 0 ? (
                  <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
                    暂无标配组件（{selectableComponentRevOptions.length === 0 ? "请先在型号兼容清单中添加组件" : "可点击右上角添加"}）
                  </div>
                ) : (
                  <div className="space-y-3">
                    {form.standard_components.map((item, idx) => {
                      return (
                        <div key={idx} className="grid grid-cols-12 gap-2.5 rounded-lg border p-3 items-end">
                          <div className="col-span-12 md:col-span-7 space-y-1">
                            <Label className="text-[11px]">已发布组件版本 *</Label>
                            <NativeSelect
                              className="w-full"
                              disabled={!editable}
                              value={item.part_model_revision_id}
                              onChange={(e) =>
                                patchForm((prev) => {
                                  const next = [...prev.standard_components]
                                  next[idx] = { ...item, part_model_revision_id: e.target.value }
                                  return { ...prev, standard_components: next }
                                })
                              }
                            >
                              {!selectableComponentRevOptions.some(
                                (o) => o.revision.id === item.part_model_revision_id,
                              ) &&
                                item.part_model_revision_id && (
                                  <NativeSelectOption value={item.part_model_revision_id}>
                                    {componentRevLabelMap.get(item.part_model_revision_id) ?? item.part_model_revision_id}
                                  </NativeSelectOption>
                                )}
                              {selectableComponentRevOptions.map((opt) => (
                                <NativeSelectOption key={opt.revision.id} value={opt.revision.id}>
                                  {opt.label}
                                </NativeSelectOption>
                              ))}
                            </NativeSelect>
                          </div>


                          <div className="col-span-6 md:col-span-2 space-y-1">
                            <Label className="text-[11px]">每台数量 *</Label>
                            <Input
                              type="number"
                              min={1}
                              max={512}
                              disabled={!editable}
                              value={item.quantity}
                              onChange={(e) =>
                                patchForm((prev) => {
                                  const next = [...prev.standard_components]
                                  next[idx] = { ...item, quantity: Math.max(1, Math.trunc(Number(e.target.value) || 1)) }
                                  return { ...prev, standard_components: next }
                                })
                              }
                            />
                          </div>

                          <div className="col-span-12 md:col-span-3 flex flex-wrap items-center justify-between gap-2">
                            <label className="flex items-center gap-1.5 text-xs">
                              <Checkbox
                                checked={item.required}
                                disabled={!editable}
                                onCheckedChange={(checked) =>
                                  patchForm((prev) => {
                                    const next = [...prev.standard_components]
                                    next[idx] = { ...item, required: Boolean(checked) }
                                    return { ...prev, standard_components: next }
                                  })
                                }
                              />
                              必配
                            </label>

                            {editable && (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="text-destructive"
                                onClick={() =>
                                  patchForm((prev) => ({
                                    ...prev,
                                    standard_components: prev.standard_components.filter((_, i) => i !== idx),
                                  }))
                                }
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </TabsContent>

            </Tabs>
          </div>
        )}
      </ModelRevisionShell>

      <ReceivingHistorySheet
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        title="设备型号"
        recordLabel={model?.name}
        recordId={id}
        queryKey={(page) => queryKeys.deviceModelHistory(id, page)}
        fetchHistory={(targetId, params, signal) => deviceModelsService.history(targetId, params, signal)}
      />
    </>
  )
}
