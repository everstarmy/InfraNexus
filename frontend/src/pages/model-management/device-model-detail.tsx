import { PortTemplateEditor } from "./port-template-editor"
import { portError } from "./port-templates"
import type { PortTemplate } from "@/services/receiving-models"
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes"
import { useDraftSwitch } from "@/components/receiving/use-draft-switch"
import { SupplyModelsPanel } from "@/components/receiving/supply-models-panel"
import {
  supplyManagePermission,
  supplyModelsKey,
  supplyModelsService,
  supplyReadPermission,
} from "@/services/supply-models"
import { useEffect, useMemo, useState } from "react"
import { useParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowRight, ChevronsDownUp, ChevronsUpDown, Save } from "lucide-react"
import { useConfirm } from "@/components/common/confirm-dialog"
import {
  ComponentRevisionPicker,
  publishedOptionToPickerOption,
} from "@/components/receiving/component-revision-picker"
import {
  COMPONENT_KIND_LABELS,
  MOUNTING_TYPE_LABELS,
  labelComponentKind,
  labelDeviceCategory,
  useCompanyName,
  useCompanyNames,
  useReceivingMetadata,
} from "@/components/receiving/receiving-meta"
import { ReceivingHistorySheet } from "@/components/receiving/receiving-history-sheet"
import type { VersionConflictState } from "@/components/receiving/version-conflict-alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { getErrorMessage, getReceivingError, isVersionConflict } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import {
  deviceModelsService,
  listPublishedComponentRevisions,
  type CatalogRevisionDTO,
  type ModelCompatibilityDTO,

  type PublishedRevisionOption,
} from "@/services/receiving-models"
import { useAuth } from "@/stores/auth-context"
import {
  DeviceModelBomAccordion,
  DeviceModelBomOverview,
  buildBomSummary,
  parseBomQuantity,
  type BomDraftItem,
} from "./device-model-bom"
import { DeviceModelSharedSettings, useSharedSettingsDraft } from "./device-model-shared-settings"
import { ModelRevisionShell, type ModelWorkspaceTab } from "./model-revision-shell"

interface DeviceRevisionFormState {
  name: string
  description: string
  port_templates: PortTemplate[]
  standard_components: BomDraftItem[]
}

const KIND_ORDER = Object.keys(COMPONENT_KIND_LABELS)

function toFormState(rev: CatalogRevisionDTO): DeviceRevisionFormState {
  return {
    name: rev.name ?? "",
    port_templates: rev.port_templates ?? [],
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
  return <DeviceModelDetail key={id} id={id} />
}

function DeviceModelDetail({ id }: { id: string }) {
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
  const canReadSupply = can(supplyReadPermission)

  const [workspaceTab, setWorkspaceTab] = useState<ModelWorkspaceTab>("revisions")
  const [selectedRevisionId, setSelectedRevisionId] = useState<string | null>(null)
  const [form, setForm] = useState<DeviceRevisionFormState>(() => ({
    name: "",
    description: "",
    port_templates: [],
    standard_components: [],
  }))
  const [draftVersion, setDraftVersion] = useState<number>()
  const [dirty, setDirty] = useState(false)
  const [conflict, setConflict] = useState<VersionConflictState | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [collapsedStandardKinds, setCollapsedStandardKinds] = useState<Set<string>>(() => new Set())

  const sharedDraft = useSharedSettingsDraft()
  useUnsavedChanges(Boolean(sharedDraft.physicalDraft || sharedDraft.partRevisionIds.length || sharedDraft.evidence),
    "型号规格或兼容清单尚未保存。离开后这些修改将丢失。")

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

  const supplySummaryQuery = useQuery({
    queryKey: [...supplyModelsKey, "model", id, "summary"],
    queryFn: ({ signal }) =>
      supplyModelsService.list("model", id, { page: 1, page_size: 1, search: "" }, signal),
    enabled: canRead && canReadSupply && Boolean(id),
  })
  const supplyTotal = supplySummaryQuery.data?.data.total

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
      setDraftVersion(selectedRevision.version)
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
  const componentRevOptions = useMemo(
    () => publishedComponentOptionsQuery.data ?? [],
    [publishedComponentOptionsQuery.data],
  )
  const selectableComponentRevOptions = useMemo(
    () =>
      componentRevOptions.filter(
        (opt) =>
          opt.model.status === 1 &&
          compatibilities?.some((entry) => entry.part_model_revision_id === opt.revision.id),
      ),
    [componentRevOptions, compatibilities],
  )
  const selectableComponentPickerOptions = useMemo(
    () => selectableComponentRevOptions.map(publishedOptionToPickerOption),
    [selectableComponentRevOptions],
  )

  const componentRevLabelMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const opt of componentRevOptions) {
      map.set(opt.revision.id, opt.label)
    }
    return map
  }, [componentRevOptions])

  const componentRevKindMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const opt of componentRevOptions) {
      map.set(opt.revision.id, opt.model.kind ?? "other")
    }
    return map
  }, [componentRevOptions])

  const compatibilityKindCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const entry of compatibilities ?? []) {
      const kind = componentRevKindMap.get(entry.part_model_revision_id) ?? "other"
      counts.set(kind, (counts.get(kind) ?? 0) + 1)
    }
    return [
      ...KIND_ORDER.filter((k) => counts.has(k)),
      ...Array.from(counts.keys()).filter((k) => !KIND_ORDER.includes(k)),
    ].map((kind) => ({ kind, count: counts.get(kind) ?? 0 }))
  }, [compatibilities, componentRevKindMap])

  const componentRevOptionMap = useMemo(() => {
    const map = new Map<string, PublishedRevisionOption>()
    for (const opt of componentRevOptions) {
      map.set(opt.revision.id, opt)
    }
    return map
  }, [componentRevOptions])

  const componentManufacturerIds = useMemo(
    () =>
      form.standard_components
        .map((c) => componentRevOptionMap.get(c.part_model_revision_id)?.model.manufacturer_id)
        .filter((id): id is string => Boolean(id)),
    [componentRevOptionMap, form.standard_components],
  )
  const componentCompanyMap = useCompanyNames(componentManufacturerIds, canRead && canReadComponents)

  const bomSummary = useMemo(
    () => buildBomSummary(form.standard_components, componentRevOptionMap, componentCompanyMap),
    [componentCompanyMap, componentRevOptionMap, form.standard_components],
  )

  const presentStandardKinds = useMemo(
    () => bomSummary.groups.map((group) => group.kind),
    [bomSummary.groups],
  )
  const expandedStandardKinds = useMemo(
    () => presentStandardKinds.filter((kind) => !collapsedStandardKinds.has(kind)),
    [collapsedStandardKinds, presentStandardKinds],
  )
  const allStandardCollapsed =
    presentStandardKinds.length > 0 && expandedStandardKinds.length === 0

  const expandKinds = (kinds: string[]) => {
    if (kinds.length === 0) return
    setCollapsedStandardKinds((prev) => {
      let changed = false
      const next = new Set(prev)
      for (const k of kinds) {
        if (next.delete(k)) changed = true
      }
      return changed ? next : prev
    })
  }

  const manufacturerQuery = useCompanyName(model?.manufacturer_id, canRead)
  const manufacturerName = model
    ? (manufacturerQuery.data?.data.name ?? model.manufacturer_id)
    : "—"

  const patchForm = (updater: (prev: DeviceRevisionFormState) => DeviceRevisionFormState) => {
    setForm((prev) => updater(prev))
    setDirty(true)
  }

  const validateQuantity = (index: number) => {
    setForm(prev => {
      const item = prev.standard_components[index]
      if (!item || parseBomQuantity(item.quantityText ?? String(item.quantity)) !== null || item.quantityError) return prev
      const next = [...prev.standard_components]
      next[index] = { ...item, quantityError: true }
      return { ...prev, standard_components: next }
    })
  }

  const validateDraft = (): string | null => {
    const issue = portError(form.port_templates)
    if (issue) return issue
    if (!form.name.trim()) {
      return "请填写配置名称"
    }
    for (const [index, c] of form.standard_components.entries()) {
      if (!c.part_model_revision_id) return "标配组件必须选择已发布的组件版本"
      if (parseBomQuantity(c.quantityText ?? String(c.quantity)) === null) {
        expandKinds([componentRevKindMap.get(c.part_model_revision_id) ?? "other"])
        validateQuantity(index)
        requestAnimationFrame(() => document.getElementById(`bom-quantity-${index}`)?.focus())
        return "请输入 1–512 的整数"
      }
    }
    return null
  }

  const createRevisionMutation = useMutation({
    mutationFn: (fromRevisionId: string | null) =>
      deviceModelsService.createRevision(id, fromRevisionId, createIdempotencyKey("dev-rev")),
    onSuccess: async (res) => {
      const label = res.data.name?.trim() || `配置 #${res.data.revision_no}`
      notify.success(`已创建设备配置草稿「${label}」`)
      setDirty(false)
      setConflict(null)
      await queryClient.invalidateQueries({ queryKey: queryKeys.deviceModelsAll })
      setSelectedRevisionId(res.data.id)
      setWorkspaceTab("revisions")
    },
    onError: (err) => notify.error(getErrorMessage(err, "创建配置失败")),
  })

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!selectedRevision) throw new Error("missing revision")
      return deviceModelsService.updateRevision(id, selectedRevision.id, draftVersion ?? selectedRevision.version, {
        port_templates: form.port_templates,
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
      queryClient.setQueryData(queryKeys.deviceModelRevision(id, res.data.id), res)
      notify.success("设备配置草稿已保存")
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
          message: getErrorMessage(err, "该设备配置已被他人修改"),
          currentVersion: info?.current_version,
          localSummary: `已保留本地草稿（${form.standard_components.length} 项标配）`,
        })
        return
      }
      notify.error(getErrorMessage(err, "保存设备配置草稿失败"))
    },
  })

  const deleteRevisionMutation = useMutation({
    mutationFn: (rev: CatalogRevisionDTO) => deviceModelsService.deleteRevision(id, rev.id, rev.version),
    onSuccess: () => {
      notify.success("配置草稿已删除")
      setDirty(false)
      setConflict(null)
      queryClient.invalidateQueries({ queryKey: queryKeys.deviceModelsAll })
    },
    onError: (err) => notify.error(getErrorMessage(err, "删除配置失败")),
  })

  const publishRevisionMutation = useMutation({
    mutationFn: (rev: CatalogRevisionDTO) =>
      deviceModelsService.publishRevision(id, rev.id, rev.version, createIdempotencyKey("dev-pub")),
    onSuccess: (res) => {
      const label = res.data.name?.trim() || `配置 #${res.data.revision_no}`
      notify.success(`设备配置「${label}」已发布，可供采购订单选用`)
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
          message: getErrorMessage(err, "设备配置状态已变化，请重新加载后确认"),
          currentVersion: info?.current_version,
        })
        return
      }
      notify.error(getErrorMessage(err, "发布配置失败（请检查标配组件是否均已配置确认兼容规则）"))
    },
  })

  const toggleRevisionStatusMutation = useMutation({
    mutationFn: ({ rev, nextStatus }: { rev: CatalogRevisionDTO; nextStatus: number }) =>
      deviceModelsService.setRevisionStatus(id, rev.id, rev.version, nextStatus),
    onSuccess: async (res, vars) => {
      const label = res.data.name?.trim() || `配置 #${res.data.revision_no}`
      notify.success(`设备配置「${label}」已${vars.nextStatus === 1 ? "启用" : "停用"}`)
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
          message: getErrorMessage(err, "设备配置状态已被他人更新，请重新加载后确认"),
          currentVersion: info?.current_version,
        })
        return
      }
      notify.error(getErrorMessage(err, "变更配置启用状态失败"))
    },
  })

  const isDraft = selectedRevision?.state === "draft"
  const editable = Boolean(isDraft && canUpdateRev)
  const physicalSpec = model?.physical_spec

  const saveDraft = async () => {
    const error = validateDraft()
    if (error) {
      notify.warning(error)
      return false
    }
    try {
      await saveMutation.mutateAsync()
      return true
    } catch {
      return false // The mutation reports conflicts and request failures.
    }
  }
  const draftSwitch = useDraftSwitch(dirty, saveMutation.isPending || createRevisionMutation.isPending, saveDraft)
  const selectRevision = (nextId: string) => {
    if (nextId === selectedRevisionId) return
    draftSwitch.request(() => {
      setSelectedRevisionId(nextId)
      setDirty(false)
      setConflict(null)
    })
  }

  const headerBottom = model ? (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-muted/20 px-3.5 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <div className="flex items-center gap-1.5">
          <span className="text-muted-foreground">形态规格</span>
          {physicalSpec ? (
            <Badge variant="secondary" className="font-normal">
              {MOUNTING_TYPE_LABELS[physicalSpec.mounting_type]}
              {physicalSpec.height_u === null ? "" : ` · ${physicalSpec.height_u}U`}
              {physicalSpec.rated_power_w === null ? "" : ` · ${physicalSpec.rated_power_w}W`}
            </Badge>
          ) : (
            <Badge variant="outline" className="font-normal text-amber-600 dark:text-amber-400">
              未设置（发布首个配置前必填）
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground">兼容清单</span>
          <Badge variant="secondary" className="font-mono font-normal">
            {compatibilities?.length ?? 0} 项
          </Badge>
          {compatibilityKindCounts.slice(0, 4).map(({ kind, count }) => (
            <Badge key={kind} variant="outline" className="font-normal text-muted-foreground">
              {labelComponentKind(kind)} {count}
            </Badge>
          ))}
          {compatibilityKindCounts.length > 4 && (
            <span className="text-muted-foreground">+{compatibilityKindCounts.length - 4} 类</span>
          )}
        </div>

        {canReadSupply && (
          <div className="flex items-center gap-1.5">
            <span className="text-muted-foreground">可供货供应商</span>
            <button
              type="button"
              onClick={() => setWorkspaceTab("supply")}
              className="inline-flex items-center rounded-md transition-opacity hover:opacity-80"
            >
              <Badge variant="secondary" className="font-mono font-normal">
                {supplyTotal ?? "—"} 家
              </Badge>
            </button>
          </div>
        )}
      </div>

      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="h-6 px-2 text-xs text-primary"
        onClick={() =>
          setWorkspaceTab((prev) => (prev === "revisions" ? "shared" : "revisions"))
        }
      >
        {workspaceTab === "revisions" ? "维护形态与兼容清单" : "返回配置管理"}
        <ArrowRight className="ml-1 size-3" />
      </Button>
    </div>
  ) : undefined

  return (
    <>
      <ModelRevisionShell
        backUrl="/model-management/device-models"
        titlePrefix="设备型号"
        itemNoun="配置"
        model={model}
        headerBottom={headerBottom}
        workspaceTab={workspaceTab}
        onWorkspaceTabChange={setWorkspaceTab}
        revisionsTabLabel={
          <span className="inline-flex items-center gap-1.5">
            <span>配置管理</span>
            <Badge variant="secondary" className="h-4 px-1.5 font-mono text-[10px]">
              {revisions.length}
            </Badge>
          </span>
        }
        sharedTabLabel={
          <span className="inline-flex items-center gap-1.5">
            <span>型号形态与兼容清单</span>
            <Badge variant="secondary" className="h-4 px-1.5 font-mono text-[10px]">
              {compatibilities?.length ?? 0}
            </Badge>
          </span>
        }
        supplyTabLabel={
          <span className="inline-flex items-center gap-1.5">
            <span>可供货供应商</span>
            {supplyTotal !== undefined && (
              <Badge variant="secondary" className="h-4 px-1.5 font-mono text-[10px]">
                {supplyTotal}
              </Badge>
            )}
          </span>
        }
        supplyContent={model && canReadSupply && (
          <SupplyModelsPanel key={model.id} side="model" id={model.id}
            canWrite={can(supplyManagePermission)}
                canAdd={can(supplyManagePermission) && can("vendor-management:companies:read")} />
        )}
        sharedContent={
          model && (
            <DeviceModelSharedSettings
              key={model.id}
              draft={sharedDraft}
              model={model}
              schema={deviceSchema}
              canEdit={canUpdateRev}
              options={componentRevOptions}
              compatibilities={compatibilities}
              compatibilityError={compatibilitiesQuery.isError}
            />
          )
        }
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
        onSelectRevision={selectRevision}
        onCreateRevision={(fromId) => draftSwitch.request(() => createRevisionMutation.mutate(fromId))}
        onDeleteRevision={(rev) => {
          const label = rev.name?.trim() || `配置 #${rev.revision_no}`
          confirm({
            title: `删除设备配置草稿「${label}」`,
            description: "删除后该配置的标配明细将一并清除，不可恢复。",
            confirmText: "确认删除",
            tone: "destructive",
            onConfirm: () => deleteRevisionMutation.mutateAsync(rev),
          })
        }}
        onPublishRevision={(rev) => {
          if (!model?.physical_spec) {
            notify.warning("请先保存型号形态与规格，再发布配置")
            setWorkspaceTab("shared")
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
          const label = rev.name?.trim() || `配置 #${rev.revision_no}`
          confirm({
            title: `发布设备配置「${label}」`,
            description: "发布后配置内容永久只读，将可供新建采购订单选择。",
            confirmText: "确认发布",
            onConfirm: () => publishRevisionMutation.mutateAsync(rev),
          })
        }}
        onToggleRevisionStatus={(rev, nextStatus) => {
          const actionText = nextStatus === 1 ? "启用" : "停用"
          const label = rev.name?.trim() || `配置 #${rev.revision_no}`
          confirm({
            title: `${actionText}设备配置「${label}」`,
            description:
              nextStatus === 2
                ? "停用后新建采购订单明细将不再列出该配置；已有的采购订单、验收单和设备资产不受影响。"
                : "启用后该配置将重新出现在新建采购订单明细的可选列表中。",
            confirmText: `确认${actionText}`,
            tone: nextStatus === 2 ? "destructive" : "default",
            onConfirm: () => toggleRevisionStatusMutation.mutateAsync({ rev, nextStatus }),
          })
        }}
        onOpenHistory={() => setHistoryOpen(true)}
        renderItemSummary={(rev) => {
          const stds = rev.standard_components ?? []
          if (stds.length === 0) {
            return <span className="text-[11px] text-muted-foreground">空配置（暂无标配组件）</span>
          }
          const totalCount = stds.reduce((sum, item) => sum + item.quantity, 0)
          const cpuOrMem = stds
            .map((item) => {
              const opt = componentRevOptionMap.get(item.part_model_revision_id)
              if (!opt) return null
              return `${opt.model.part_no || opt.model.name} ×${item.quantity}`
            })
            .filter((text): text is string => Boolean(text))
            .slice(0, 2)
          return (
            <div className="space-y-0.5 text-[11px] text-muted-foreground">
              <div>
                {stds.length} 种标配 · 共 {totalCount} 件
              </div>
              {cpuOrMem.length > 0 && (
                <div className="truncate font-mono text-[10px]">
                  {cpuOrMem.join(" · ")}
                  {stds.length > cpuOrMem.length ? " …" : ""}
                </div>
              )}
            </div>
          )
        }}
        revisionHeaderActions={
          editable ? (
            <>
              {dirty && (
                <Badge
                  variant="outline"
                  className="border-amber-500/40 bg-amber-500/10 text-[11px] font-normal text-amber-600 dark:text-amber-400"
                >
                  未保存修改
                </Badge>
              )}
              <Button
                size="sm"
                variant={dirty ? "default" : "outline"}
                disabled={saveMutation.isPending}
                onClick={() => void saveDraft()}
              >
                <Save className="mr-1.5 size-3.5" />
                {saveMutation.isPending ? "保存中..." : "保存草稿"}
              </Button>
            </>
          ) : undefined
        }
      >
        {selectedRevision && (
          <fieldset disabled={saveMutation.isPending || createRevisionMutation.isPending} className="min-w-0 space-y-5">
            {editable ? (
              <div className="grid grid-cols-12 gap-3 rounded-lg border bg-muted/15 p-3.5">
                <div className="col-span-12 md:col-span-5 space-y-1.5">
                  <Label htmlFor="dev-rev-name" className="text-xs">
                    配置名称 *
                  </Label>
                  <Input
                    id="dev-rev-name"
                    maxLength={128}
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
                    value={form.description}
                    placeholder="可选，描述该配置的规格定位、用途或与其他配置的差异"
                    onChange={(e) => patchForm((prev) => ({ ...prev, description: e.target.value }))}
                  />
                </div>
              </div>
            ) : (
              form.description.trim() && (
                <div className="rounded-lg border bg-muted/15 px-3.5 py-2.5 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">配置说明：</span>
                  {form.description.trim()}
                </div>
              )
            )}

            <PortTemplateEditor
              key={selectedRevision.id}
              rows={form.port_templates}
              editable={editable}
              onChange={(port_templates) => patchForm((prev) => ({ ...prev, port_templates }))}
            />

            <div className="space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold">标配组件 BOM</h3>
                    <Badge variant="secondary" className="font-mono text-[11px] font-normal">
                      {bomSummary.totalKinds} 种 · 共 {bomSummary.totalQty} 件
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {editable
                      ? "按组件分类维护每台设备出厂标配组件及数量（供采购订单快速带出计划配置）。发布前每项标配需已在「型号兼容清单」中确认兼容。"
                      : "以下为该配置的出厂标配组件清单与核心硬件规格汇总（已发布只读）。"}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {presentStandardKinds.length > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        setCollapsedStandardKinds(
                          allStandardCollapsed ? new Set() : new Set(presentStandardKinds),
                        )
                      }
                    >
                      {allStandardCollapsed ? (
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

                  {editable && (
                    <ComponentRevisionPicker
                      multiple
                      confirmAddition
                      allowClear={false}
                      disabled={selectableComponentRevOptions.length === 0}
                      options={selectableComponentPickerOptions}
                      value={[]}
                      disabledRevisionIds={form.standard_components.map(c => c.part_model_revision_id)}
                      disabledBadgeText="已添加"
                      placeholder="添加标配组件"
                      onChange={(ids, options) => {
                        expandKinds(options.map(option => option.kind))
                        patchForm(prev => {
                          const existing = new Set(prev.standard_components.map(c => c.part_model_revision_id))
                          const additions = ids.filter(id => !existing.has(id)).map(id => ({
                            part_model_revision_id: id, quantity: 1, required: true,
                          }))
                          return { ...prev, standard_components: [...prev.standard_components, ...additions] }
                        })
                      }}
                    />
                  )}
                </div>
              </div>

              <DeviceModelBomOverview
                summary={bomSummary}
                onFocusKind={(kind) => expandKinds([kind])}
              />

              {form.standard_components.length === 0 ? (
                <div className="rounded-lg border border-dashed p-8 text-center text-xs text-muted-foreground space-y-2">
                  <div>
                    暂无标配组件（
                    {selectableComponentRevOptions.length === 0
                      ? "请先在「型号形态与兼容清单」中添加兼容组件"
                      : editable
                        ? "请选择「添加标配组件」"
                        : "该配置为空机框配置"}
                    ）
                  </div>
                  {editable && selectableComponentRevOptions.length === 0 && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => setWorkspaceTab("shared")}
                    >
                      前往添加兼容组件
                      <ArrowRight className="ml-1 size-3" />
                    </Button>
                  )}
                </div>
              ) : (
                <DeviceModelBomAccordion
                  editable={editable}
                  groups={bomSummary.groups}
                  expandedKinds={expandedStandardKinds}
                  onExpandedKindsChange={(nextExpanded) => {
                    const expandedSet = new Set(nextExpanded)
                    setCollapsedStandardKinds(
                      new Set(presentStandardKinds.filter((kind) => !expandedSet.has(kind))),
                    )
                  }}
                  selectableComponentPickerOptions={selectableComponentPickerOptions}
                  componentRevLabelMap={componentRevLabelMap}
                  onExpandKinds={expandKinds}
                  onChangeComponent={(index, nextRevisionId) =>
                    patchForm((prev) => {
                      const next = [...prev.standard_components]
                      next[index] = { ...next[index], part_model_revision_id: nextRevisionId }
                      return { ...prev, standard_components: next }
                    })
                  }
                  onValidateQuantity={validateQuantity}
                  onChangeQuantity={(index, nextQty) =>
                    patchForm((prev) => {
                      const next = [...prev.standard_components]
                      next[index] = { ...next[index], quantityText: nextQty, quantity: parseBomQuantity(nextQty) ?? 0, quantityError: false }
                      return { ...prev, standard_components: next }
                    })
                  }
                  onChangeRequired={(index, nextRequired) =>
                    patchForm((prev) => {
                      const next = [...prev.standard_components]
                      next[index] = { ...next[index], required: nextRequired }
                      return { ...prev, standard_components: next }
                    })
                  }
                  onRemove={(index) =>
                    patchForm((prev) => ({
                      ...prev,
                      standard_components: prev.standard_components.filter((_, i) => i !== index),
                    }))
                  }
                />
              )}
            </div>
          </fieldset>
        )}
      </ModelRevisionShell>

      {draftSwitch.dialog}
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
