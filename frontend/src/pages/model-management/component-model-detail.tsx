import { PortTemplateEditor } from "./port-template-editor"
import { portError } from "./port-templates"
import type { PortTemplate } from "@/services/receiving-models"
import { useDraftSwitch } from "@/components/receiving/use-draft-switch"
import { useEffect, useMemo, useState } from "react"
import { useParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Save } from "lucide-react"
import { useConfirm } from "@/components/common/confirm-dialog"
import {
  formatSpecSummary,
  getSpecHighlightTokens,
  labelComponentKind,
  useCompanyName,
  useReceivingMetadata,
} from "@/components/receiving/receiving-meta"
import { ReceivingHistorySheet } from "@/components/receiving/receiving-history-sheet"
import {
  SpecSchemaEditor,
  SpecSummaryGrid,
  validateSpecAgainstSchema,
} from "@/components/receiving/spec-schema-editor"
import type { VersionConflictState } from "@/components/receiving/version-conflict-alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { getErrorMessage, getReceivingError, isVersionConflict } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import {
  createIdempotencyKey,
  normalizeSpecPayload,
  type AssetSpec,
} from "@/services/receiving-metadata"
import {
  componentModelsService,
  type CatalogRevisionDTO,
} from "@/services/receiving-models"
import { useAuth } from "@/stores/auth-context"
import { ModelRevisionShell } from "./model-revision-shell"

export default function ComponentModelDetailPage() {
  const { id = "" } = useParams<{ id: string }>()
  return <ComponentModelDetail key={id} id={id} />
}

function ComponentModelDetail({ id }: { id: string }) {
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const { can } = useAuth()

  const canRead = can("model-management:component-models:read")
  const canCreateRev = can("model-management:component-models:create")
  const canUpdateRev = can("model-management:component-models:update")
  const canDeleteRev = can("model-management:component-models:delete")
  const canPublishRev = can("model-management:component-models:publish")
  const canHistory = can("model-management:component-models:history")

  const [selectedRevisionId, setSelectedRevisionId] = useState<string | null>(null)
  const [ports, setPorts] = useState<PortTemplate[]>([])
  const [specDraft, setSpecDraft] = useState<AssetSpec>({ schema_version: 1 })
  const [draftVersion, setDraftVersion] = useState<number>()
  const [dirty, setDirty] = useState(false)
  const [conflict, setConflict] = useState<VersionConflictState | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)

  const metadataQuery = useReceivingMetadata(canRead)

  const modelQuery = useQuery({
    queryKey: queryKeys.componentModel(id),
    queryFn: ({ signal }) => componentModelsService.get(id, signal),
    enabled: canRead && Boolean(id),
  })

  const revisionsQuery = useQuery({
    queryKey: queryKeys.componentModelRevisions(id, { page: 1, page_size: 100 }),
    queryFn: ({ signal }) => componentModelsService.listRevisions(id, { page: 1, page_size: 100 }, signal),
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
    queryKey: queryKeys.componentModelRevision(id, selectedRevisionId ?? ""),
    queryFn: ({ signal }) => componentModelsService.getRevision(id, selectedRevisionId!, signal),
    enabled: canRead && Boolean(id) && Boolean(selectedRevisionId),
  })

  const selectedRevision = revisionDetailQuery.data?.data

  useEffect(() => {
    if (selectedRevision && !dirty) {
      setDraftVersion(selectedRevision.version)
      setPorts(selectedRevision.port_templates ?? [])
      setSpecDraft(selectedRevision.spec ?? { schema_version: 1 })
    }
  }, [selectedRevision, dirty])

  const model = modelQuery.data?.data
  const schema = model?.kind ? metadataQuery.data?.data.spec_schemas[model.kind] : undefined

  const manufacturerQuery = useCompanyName(model?.manufacturer_id, canRead)
  const manufacturerName = model
    ? (manufacturerQuery.data?.data.name ?? model.manufacturer_id)
    : "—"

  const createRevisionMutation = useMutation({
    mutationFn: (fromRevisionId: string | null) =>
      componentModelsService.createRevision(id, fromRevisionId, createIdempotencyKey("comp-rev")),
    onSuccess: async (res) => {
      notify.success(`已创建草稿版本 v${res.data.revision_no}`)
      setDirty(false)
      setConflict(null)
      await queryClient.invalidateQueries({ queryKey: queryKeys.componentModelsAll })
      setSelectedRevisionId(res.data.id)
    },
    onError: (err) => {
      notify.error(getErrorMessage(err, "创建版本失败"))
    },
  })

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!selectedRevision) throw new Error("missing revision")
      return componentModelsService.updateRevision(id, selectedRevision.id, draftVersion ?? selectedRevision.version, {
        tracking_mode: "individual",
        unit: "piece",
        port_templates: ports,
        spec: normalizeSpecPayload(specDraft, schema),
      })
    },
    onSuccess: (res) => {
      queryClient.setQueryData(queryKeys.componentModelRevision(id, res.data.id), res)
      notify.success("规格草稿已保存")
      setDirty(false)
      setConflict(null)
      queryClient.invalidateQueries({ queryKey: queryKeys.componentModelsAll })
    },
    onError: (err) => {
      if (isVersionConflict(err)) {
        const info = getReceivingError(err)
        setConflict({
          message: getErrorMessage(err, "该组件版本已被他人更新"),
          currentVersion: info?.current_version,
          localSummary: "保留了当前规格编辑表单",
        })
        return
      }
      notify.error(getErrorMessage(err, "保存组件规格失败"))
    },
  })

  const deleteRevisionMutation = useMutation({
    mutationFn: (rev: CatalogRevisionDTO) =>
      componentModelsService.deleteRevision(id, rev.id, rev.version),
    onSuccess: () => {
      notify.success("草稿版本已删除")
      setDirty(false)
      setConflict(null)
      queryClient.invalidateQueries({ queryKey: queryKeys.componentModelsAll })
    },
    onError: (err) => {
      notify.error(getErrorMessage(err, "删除版本失败"))
    },
  })

  const publishRevisionMutation = useMutation({
    mutationFn: (rev: CatalogRevisionDTO) =>
      componentModelsService.publishRevision(id, rev.id, rev.version, createIdempotencyKey("comp-pub")),
    onSuccess: (res) => {
      notify.success(`版本 v${res.data.revision_no} 已发布，现为只读状态`)
      setDirty(false)
      setConflict(null)
      queryClient.invalidateQueries({ queryKey: queryKeys.componentModelsAll })
    },
    onError: (err) => {
      if (isVersionConflict(err)) {
        const info = getReceivingError(err)
        setConflict({
          message: getErrorMessage(err, "版本已被修改，请刷新后确认再发布"),
          currentVersion: info?.current_version,
        })
        return
      }
      notify.error(getErrorMessage(err, "发布版本失败"))
    },
  })

  const isDraft = selectedRevision?.state === "draft"
  const activeRevision = model?.latest_published_revision
  const activeTokens = getSpecHighlightTokens(activeRevision?.spec)

  const saveDraft = async () => {
    const error = validateSpecAgainstSchema(specDraft, schema) ?? portError(ports, specDraft.port_count)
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
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">当前配置参数</span>
        {activeRevision ? (
          <>
            {revisions.length > 1 && (
              <Badge variant="outline" className="font-mono font-normal">
                v{activeRevision.revision_no}
              </Badge>
            )}
            {activeTokens.length > 0 ? (
              activeTokens.map((token) => (
                <Badge key={token} variant="secondary" className="font-normal">
                  {token}
                </Badge>
              ))
            ) : (
              <Badge variant="secondary" className="font-normal">
                标准规格
              </Badge>
            )}
          </>
        ) : (
          <Badge variant="outline" className="font-normal text-amber-600 dark:text-amber-400">
            暂未配置生效参数（请新建草稿并发布）
          </Badge>
        )}
      </div>
      {activeRevision && selectedRevisionId !== activeRevision.id && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="h-6 px-2 text-xs text-primary"
          onClick={() => selectRevision(activeRevision.id)}
        >
          查看当前生效版本 v{activeRevision.revision_no}
        </Button>
      )}
    </div>
  ) : undefined

  return (
    <>
      <ModelRevisionShell
        backUrl="/model-management/component-models"
        titlePrefix="组件型号"
        model={model}
        headerBottom={headerBottom}
        manufacturerName={manufacturerName}
        typeLabel={labelComponentKind(model?.kind)}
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
        canHistory={canHistory}
        creatingRevision={createRevisionMutation.isPending}
        publishingRevision={publishRevisionMutation.isPending}
        onSelectRevision={selectRevision}
        onCreateRevision={(fromId) => draftSwitch.request(() => createRevisionMutation.mutate(fromId))}
        onDeleteRevision={(rev) => {
          confirm({
            title: `删除草稿版本 v${rev.revision_no}`,
            description: "删除后不可恢复。",
            confirmText: "确认删除",
            tone: "destructive",
            onConfirm: () => deleteRevisionMutation.mutateAsync(rev),
          })
        }}
        onPublishRevision={(rev) => {
          if (dirty) {
            notify.warning("当前草稿存在未保存更改，请先保存后再发布")
            return
          }
          const validationError = validateSpecAgainstSchema(specDraft, schema)
          if (validationError) {
            notify.warning(validationError)
            return
          }
          confirm({
            title: `发布版本 v${rev.revision_no}`,
            description: "发布后版本内容将被锁定为只读，无法再修改或删除，并可被设备型号与采购订单引用。",
            confirmText: "确认发布",
            onConfirm: () => publishRevisionMutation.mutateAsync(rev),
          })
        }}
        onOpenHistory={() => setHistoryOpen(true)}
        renderItemSummary={(rev) => (
          <div className="truncate text-[11px] text-muted-foreground">
            {formatSpecSummary(rev.spec)}
          </div>
        )}
        revisionHeaderActions={
          isDraft && canUpdateRev ? (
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
                {saveMutation.isPending ? "保存中..." : "保存规格草稿"}
              </Button>
            </>
          ) : undefined
        }
      >
        {selectedRevision && (
          <div className="space-y-5">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">
                  组件规格参数（{labelComponentKind(model?.kind)}）
                </h3>
                <span className="text-xs text-muted-foreground">
                  {isDraft ? "草稿阶段可编辑并保存规格参数" : "已发布版本规格参数永久只读"}
                </span>
              </div>

              {isDraft ? (
                <SpecSchemaEditor
                  schema={schema}
                  kind={model?.kind}
                  value={specDraft}
                  disabled={!canUpdateRev || saveMutation.isPending}
                  onChange={(next) => {
                    setSpecDraft(next)
                    setDirty(true)
                  }}
                />
              ) : (
                <SpecSummaryGrid schema={schema} spec={selectedRevision.spec} />
              )}
            </div>

            {model?.kind && ["nic", "hba", "controller", "other"].includes(model.kind) && (
              <fieldset className="min-w-0" disabled={saveMutation.isPending || createRevisionMutation.isPending}>
                <PortTemplateEditor
                  key={selectedRevision.id}
                  rows={ports}
                  count={specDraft.port_count}
                  editable={isDraft && canUpdateRev}
                  onChange={(next) => {
                    setPorts(next)
                    setDirty(true)
                  }}
                />
              </fieldset>
            )}

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border bg-muted/20 px-4 py-2.5 text-xs">
              <div className="inline-flex items-center gap-2">
                <span className="text-muted-foreground">追踪模式</span>
                <Badge variant="secondary" className="font-normal">
                  {selectedRevision.tracking_mode || "individual"} · 逐件实物追踪
                </Badge>
              </div>
              <div className="inline-flex items-center gap-2">
                <span className="text-muted-foreground">计量单位</span>
                <Badge variant="secondary" className="font-normal">
                  {selectedRevision.unit || "piece"} · 件
                </Badge>
              </div>
            </div>
          </div>
        )}
      </ModelRevisionShell>

      {draftSwitch.dialog}
      <ReceivingHistorySheet
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        title="组件型号"
        recordLabel={model?.name}
        recordId={id}
        queryKey={(page) => queryKeys.componentModelHistory(id, page)}
        fetchHistory={(targetId, params, signal) => componentModelsService.history(targetId, params, signal)}
      />
    </>
  )
}
