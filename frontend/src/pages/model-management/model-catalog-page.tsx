import { brocadeModel, brocadeModels, panelSummary, type BrocadeOverride } from "@/lib/brocade-models"
import { useCallback, useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Eye, History, Pencil, Plus, Power, PowerOff, Trash2 } from "lucide-react"
import { StatusDot } from "@/components/common/badges"
import {
  DataTable,
  DataTableCard,
  createActionsColumn,
  type ColumnDef,
} from "@/components/data-table"
import { useConfirm } from "@/components/common/confirm-dialog"
import { ManufacturerPicker } from "@/components/common/company-picker"
import {
  AssetStatusBadge,
  CompanyNameCell,
  getSpecHighlightTokens,
  labelComponentKind,
  labelDeviceCategory,
  useCompanyNameDirectory,
  useReceivingMetadata,
} from "@/components/receiving/receiving-meta"
import { ReceivingHistorySheet } from "@/components/receiving/receiving-history-sheet"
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
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { getErrorMessage, isVersionConflict } from "@/lib/api-error"
import { formatDateTime } from "@/lib/format"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import {
  componentModelsService,
  deviceModelsService,
  type CatalogModelDTO,
} from "@/services/receiving-models"
import { useAuth } from "@/stores/auth-context"

export type CatalogMode = "component" | "device"

export function ModelCatalogPage({ mode }: { mode: CatalogMode }) {
  const isComponent = mode === "component"
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const { user, can } = useAuth()

  const permPrefix = isComponent ? "model-management:component-models" : "model-management:device-models"
  const canRead = can(`${permPrefix}:read`)
  const canCreate = can(`${permPrefix}:create`)
  const canUpdate = can(`${permPrefix}:update`)
  const canToggleStatus = can(`${permPrefix}:status`)
  const canDelete = can(`${permPrefix}:delete`)
  const canHistory = can(`${permPrefix}:history`)

  const service = isComponent ? componentModelsService : deviceModelsService
  const listKey = isComponent ? queryKeys.componentModels : queryKeys.deviceModels
  const allKey = isComponent ? queryKeys.componentModelsAll : queryKeys.deviceModelsAll
  const baseRoute = isComponent ? "/model-management/component-models" : "/model-management/device-models"

  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const [search, setSearch] = useState("")
  const [manufacturerFilter, setManufacturerFilter] = useState("all")
  const [typeFilter, setTypeFilter] = useState("all")
  const [statusFilter, setStatusFilter] = useState<"all" | "1" | "2">("all")

  const [formTarget, setFormTarget] = useState<CatalogModelDTO | "new" | null>(null)
  const [historyTarget, setHistoryTarget] = useState<CatalogModelDTO | null>(null)

  const debouncedSearch = useDebouncedValue(search.trim(), 250)

  const metadataQuery = useReceivingMetadata(canRead)

  const queryParams = useMemo(
    () => ({
      search: debouncedSearch || undefined,
      manufacturer_id: manufacturerFilter === "all" ? undefined : manufacturerFilter,
      kind: isComponent && typeFilter !== "all" ? typeFilter : undefined,
      category: !isComponent && typeFilter !== "all" ? typeFilter : undefined,
      status: statusFilter === "all" ? undefined : Number(statusFilter),
      page: pagination.pageIndex + 1,
      page_size: pagination.pageSize,
    }),
    [debouncedSearch, manufacturerFilter, isComponent, typeFilter, statusFilter, pagination],
  )

  const listQuery = useQuery({
    queryKey: listKey(queryParams),
    queryFn: ({ signal }) => service.list(queryParams, signal),
    enabled: canRead,
  })

  const manufacturerIds = useMemo(
    () => (listQuery.data?.data.items ?? []).map((item) => item.manufacturer_id),
    [listQuery.data],
  )
  const manufacturerDirectory = useCompanyNameDirectory(manufacturerIds, canRead)

  const statusMutation = useMutation({
    mutationFn: ({ record, nextStatus }: { record: CatalogModelDTO; nextStatus: number }) =>
      service.setStatus(record.id, record.version, nextStatus),
    onSuccess: (_res, vars) => {
      notify.success(`型号已${vars.nextStatus === 1 ? "启用" : "停用"}`)
      queryClient.invalidateQueries({ queryKey: allKey })
      queryClient.invalidateQueries({ queryKey: queryKeys.selectableDeviceModels })
      queryClient.invalidateQueries({ queryKey: queryKeys.selectableDeviceRevisionsAll })
      queryClient.invalidateQueries({
        queryKey: isComponent ? queryKeys.publishedComponentRevisions : queryKeys.publishedDeviceRevisions,
      })
    },
    onError: (err) => {
      if (isVersionConflict(err)) {
        notify.warning("型号版本已变化，列表已为您刷新，请核对后重试")
        queryClient.invalidateQueries({ queryKey: allKey })
        return
      }
      notify.error(getErrorMessage(err, "变更状态失败"))
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (record: CatalogModelDTO) => service.remove(record.id, record.version),
    onSuccess: () => {
      notify.success("型号已删除")
      queryClient.invalidateQueries({ queryKey: allKey })
    },
    onError: (err) => {
      notify.error(
        getErrorMessage(
          err,
          isComponent ? "删除型号失败（可能仍存在修订版本或引用）" : "删除型号失败（可能仍存在配置或兼容引用）",
        ),
      )
    },
  })

  const handleToggleStatus = useCallback(
    async (record: CatalogModelDTO) => {
      const nextStatus = record.status === 1 ? 2 : 1
      const ok = await confirm({
        title: `${nextStatus === 2 ? "停用": "启用"}${isComponent ? "组件": "设备"}型号「${record.name}」`,
        description:
          nextStatus === 2
            ? "停用后新建配置或单据将无法选择该型号，已建账资产不受影响。"
            :"启用后可重新在配置和采购流程中选择该型号。",
        confirmText: nextStatus === 2 ? "确认停用": "确认启用",
        tone: nextStatus === 2 ? "destructive" : "default",
      })
      if (ok) {
        statusMutation.mutate({ record, nextStatus })
      }
    },
    [confirm, isComponent, statusMutation],
  )

  const handleDelete = useCallback(
    async (record: CatalogModelDTO) => {
      let refMsg = ""
      try {
        const refs = await service.references(record.id)
        if (refs.data.revisions > 0) {
          refMsg = isComponent
            ? `该型号当前还有 ${refs.data.revisions} 个修订版本，请先在详情页清理草稿版本或停用型号。`
            : `该型号当前还有 ${refs.data.revisions} 个配置，请先在详情页清理草稿配置或停用型号。`
        }
      } catch {
        // Ignore reference check fallback; backend delete enforces consistency.
      }
      if (refMsg) {
        notify.warning(refMsg)
        return
      }
      await confirm({
        title: `删除${isComponent ? "组件" : "设备"}型号「${record.name}」`,
        description: isComponent
          ? "仅未关联修订版本或单据的型号允许删除，此操作不可撤销。"
          : "仅未关联配置或单据的型号允许删除，此操作不可撤销。",
        confirmText: "确认删除",
        tone: "destructive",
        onConfirm: () => deleteMutation.mutateAsync(record),
      })
    },
    [confirm, deleteMutation, isComponent, service],
  )

  const columns = useMemo<ColumnDef<CatalogModelDTO>[]>(
    () => [
      {
        accessorKey: "name",
        header: isComponent ? "组件型号名称" : "设备型号名称",
        cell: ({ row }) => {
          const item = row.original
          const code = isComponent ? item.part_no : item.model_name
          const panel = item.category === "fc_switch" ? brocadeModel(code ?? "", item.brocade_model) : undefined
          return (
            <div className="min-w-0">
              <button
                type="button"
                className="font-medium text-primary hover:underline text-left truncate block max-w-64"
                onClick={() => navigate(`${baseRoute}/${item.id}`)}
              >
                {item.name}
              </button>
              <div className="text-[11px] font-mono text-muted-foreground">{code || "—"}
                {panel && panel !== code && <span className="text-primary"> → Brocade {panel}</span>}
              </div>
            </div>
          )
        },
      },
      {
        id: "manufacturer",
        header: "制造商",
        cell: ({ row }) => (
          <CompanyNameCell
            id={row.original.manufacturer_id}
            names={manufacturerDirectory.names}
            pendingIds={manufacturerDirectory.pendingIds}
          />
        ),
      },
      {
        id: "type_kind",
        header: isComponent ? "组件类别" : "设备类别",
        cell: ({ row }) => (
          <span className="text-xs">
            {isComponent ? labelComponentKind(row.original.kind) : labelDeviceCategory(row.original.category)}
          </span>
        ),
      },
      {
        id: "latest_revision",
        header: isComponent ? "当前配置参数" : "生效配置",
        cell: ({ row }) => {
          const item = row.original
          const rev = item.latest_published_revision
          if (!isComponent) {
            const activeCount = item.active_revision_count ?? (rev && rev.status !== 2 ? 1 : 0)
            const publishedCount = item.published_revision_count ?? (rev ? 1 : 0)
            if (publishedCount === 0) {
              return <span className="text-xs text-muted-foreground">暂无生效配置</span>
            }
            if (activeCount === 0) {
              return (
                <Badge variant="secondary" className="font-normal">
                  0 个生效（{publishedCount} 个已停用）
                </Badge>
              )
            }
            return (
              <div className="space-y-0.5 text-xs">
                <div className="flex items-center gap-1.5">
                  <AssetStatusBadge state="published" customLabel={`${activeCount} 个配置生效`} />
                </div>
                {publishedCount > activeCount && (
                  <div className="text-[11px] text-muted-foreground">
                    共 {publishedCount} 个已发布（{publishedCount - activeCount} 个已停用）
                  </div>
                )}
              </div>
            )
          }
          if (!rev) {
            return <span className="text-xs text-muted-foreground">暂未配置参数（待发布）</span>
          }
          const tokens = getSpecHighlightTokens(rev.spec)
          const visibleTokens = tokens.slice(0, 4)
          const extraCount = tokens.length - visibleTokens.length
          return (
            <div className="text-xs max-w-72">
              {visibleTokens.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1">
                  {visibleTokens.map((token) => (
                    <Badge key={token} variant="secondary" className="h-5 px-1.5 font-normal">
                      {token}
                    </Badge>
                  ))}
                  {extraCount > 0 && (
                    <span className="text-[11px] text-muted-foreground">+{extraCount}</span>
                  )}
                </div>
              ) : (
                <span className="text-muted-foreground">标准规格</span>
              )}
            </div>
          )
        },
      },
      {
        accessorKey: "status",
        header: "状态",
        cell: ({ row }) => (
          <StatusDot
            active={row.original.status === 1}
            activeText="启用"
            inactiveText="停用"
          />
        ),
      },
      {
        accessorKey: "updated_at",
        header: "更新时间",
        cell: ({ row }) => (
          <span className="text-xs text-muted-foreground">{formatDateTime(row.original.updated_at)}</span>
        ),
      },
      createActionsColumn<CatalogModelDTO>({
        actions: (item) => [
          {
            key: "detail",
            label: isComponent ? "参数与版本" : "配置与详情",
            icon: <Eye />,
            onSelect: () => navigate(`${baseRoute}/${item.id}`),
          },
          {
            key: "edit",
            label: "编辑基本信息",
            icon: <Pencil />,
            hidden: !canUpdate,
            onSelect: () => setFormTarget(item),
          },
          {
            key: "history",
            label: "操作历史",
            icon: <History />,
            hidden: !canHistory,
            onSelect: () => setHistoryTarget(item),
          },
          {
            key: "toggleStatus",
            label: item.status === 1 ? "停用型号": "启用型号",
            icon: item.status === 1 ? <PowerOff /> : <Power />,
            hidden: !canToggleStatus,
            disabled: statusMutation.isPending,
            onSelect: () => void handleToggleStatus(item),
          },
          {
            key: "delete",
            label: "删除型号",
            icon: <Trash2 />,
            destructive: true,
            hidden: !canDelete,
            onSelect: () => void handleDelete(item),
          },
        ],
      }),
    ],
    [
      baseRoute,
      canDelete,
      canHistory,
      canToggleStatus,
      canUpdate,
      handleDelete,
      handleToggleStatus,
      isComponent,
      manufacturerDirectory,
      navigate,
      statusMutation.isPending,
    ],
  )

  const metadata = metadataQuery.data?.data
  const typeOptions = isComponent ? metadata?.component_kinds ?? [] : metadata?.device_categories ?? []

  return (
    <div className="table-workspace flex min-w-0 flex-col gap-2">
      <DataTableCard
        className="table-workspace-body"
        label={isComponent ? "组件型号列表": "设备型号列表"}
        pageTitle={isComponent ? "组件型号管理": "设备型号管理"}
        pageActions={
          canCreate && (
            <Button size="sm" onClick={() => setFormTarget("new")}>
              <Plus className="mr-1.5 size-4" />
              新建{isComponent ? "组件" : "设备"}型号
            </Button>
          )
        }
        isPlaceholderData={listQuery.isPlaceholderData}
        error={listQuery.error}
        hasData={Boolean(listQuery.data)}
        onRetry={() => void listQuery.refetch()}
        retrying={listQuery.isFetching}
      >
        <DataTable
          viewport={{
            mode: "fill",
            mobileContent: true,
            pending: listQuery.isPlaceholderData,
            queryKey: JSON.stringify(queryParams),
            restoreKey: user?.id ? `model-catalog-${mode}:${user.id}` : undefined,
          }}
          layoutControls={{ density: true, fullscreen: true }}
          columns={columns}
          data={listQuery.data?.data.items ?? []}
          loading={listQuery.isLoading}
          getRowId={(r) => r.id}
          serverFiltering
          externalSearch={{
            value: search,
            onChange: (val) => {
              setSearch(val)
              setPagination((p) => ({ ...p, pageIndex: 0 }))
            },
          }}
          serverPagination={{
            pageIndex: pagination.pageIndex,
            pageSize: pagination.pageSize,
            total: listQuery.data?.data.total ?? 0,
            onChange: setPagination,
          }}
          searchPlaceholder={isComponent ? "搜索组件名称或料号 (Part No)..." : "搜索设备名称或型号代码..."}
          onRefresh={() => void listQuery.refetch()}
          isRefreshing={listQuery.isFetching}
          searchTrailing={
            <>
              <ManufacturerPicker
                aria-label="按制造商筛选"
                emptyOptionLabel="全部制造商"
                className="w-48"
                value={manufacturerFilter === "all" ? null : manufacturerFilter}
                onChange={(val) => {
                  setManufacturerFilter(val ?? "all")
                  setPagination((p) => ({ ...p, pageIndex: 0 }))
                }}
              />

              <Select
                items={[
                  { value: "all", label: isComponent ? "全部组件类别" : "全部设备类别" },
                  ...typeOptions.map((opt) => ({
                    value: opt,
                    label: isComponent ? labelComponentKind(opt) : labelDeviceCategory(opt),
                  })),
                ]}
                value={typeFilter}
                onValueChange={(next) => {
                  if (!next) return
                  setTypeFilter(next)
                  setPagination((p) => ({ ...p, pageIndex: 0 }))
                }}
              >
                <SelectTrigger aria-label={isComponent ? "按组件类别筛选" : "按设备类别筛选"} className="min-w-28">
                  <SelectValue placeholder={isComponent ? "全部组件类别" : "全部设备类别"} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{isComponent ? "全部组件类别" : "全部设备类别"}</SelectItem>
                  {typeOptions.map((opt) => (
                    <SelectItem key={opt} value={opt}>
                      {isComponent ? labelComponentKind(opt) : labelDeviceCategory(opt)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select
                items={[
                  { value: "all", label: "全部状态" },
                  { value: "1", label: "启用" },
                  { value: "2", label: "停用" },
                ]}
                value={statusFilter}
                onValueChange={(next) => {
                  if (!next) return
                  setStatusFilter(next as "all" | "1" | "2")
                  setPagination((p) => ({ ...p, pageIndex: 0 }))
                }}
              >
                <SelectTrigger aria-label="按启停状态筛选" className="min-w-24">
                  <SelectValue placeholder="全部状态" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部状态</SelectItem>
                  <SelectItem value="1">启用</SelectItem>
                  <SelectItem value="2">停用</SelectItem>
                </SelectContent>
              </Select>
            </>
          }
        />
      </DataTableCard>

      <ModelFormDialog
        mode={mode}
        target={formTarget}
        onOpenChange={(open) => !open && setFormTarget(null)}
        typeOptions={typeOptions}
        onSuccess={(created) => {
          queryClient.invalidateQueries({ queryKey: allKey })
          if (created?.category === "fc_switch") {
            queryClient.invalidateQueries({ queryKey: queryKeys.assetDevicesAll })
          }
          if (created && formTarget === "new") {
            navigate(`${baseRoute}/${created.id}`)
          }
        }}
      />

      <ReceivingHistorySheet
        open={Boolean(historyTarget)}
        onOpenChange={(open) => !open && setHistoryTarget(null)}
        title={isComponent ? "组件型号" : "设备型号"}
        recordLabel={historyTarget?.name}
        recordId={historyTarget?.id}
        queryKey={(page) =>
          isComponent
            ? queryKeys.componentModelHistory(historyTarget?.id ?? "", page)
            : queryKeys.deviceModelHistory(historyTarget?.id ?? "", page)
        }
        fetchHistory={(id, params, signal) => service.history(id, params, signal)}
      />
    </div>
  )
}

function ModelFormDialog({
  mode,
  target,
  onOpenChange,
  typeOptions,
  onSuccess,
}: {
  mode: CatalogMode
  target: CatalogModelDTO | "new" | null
  onOpenChange: (open: boolean) => void
  typeOptions: string[]
  onSuccess: (record?: CatalogModelDTO) => void
}) {
  const isComponent = mode === "component"
  const isNew = target === "new"
  const editing = target && target !== "new" ? target : null

  const [manufacturerId, setManufacturerId] = useState("")
  const [name, setName] = useState("")
  const [code, setCode] = useState("")
  const [kindOrCategory, setKindOrCategory] = useState("")
  const [description, setDescription] = useState("")
  const [panelOverride, setPanelOverride] = useState<BrocadeOverride>("")
  const isFC = !isComponent && kindOrCategory === "fc_switch"
  const panel = isFC ? brocadeModel(code, panelOverride) : undefined
  const [idemKey, setIdemKey] = useState(() => createIdempotencyKey("model"))

  useEffect(() => {
    if (!target) return
    setPanelOverride(editing?.brocade_model ?? "")
    if (isNew) {
      setManufacturerId("")
      setName("")
      setCode("")
      setKindOrCategory(typeOptions[0] ?? "")
      setDescription("")
      setIdemKey(createIdempotencyKey("model"))
    } else if (editing) {
      setManufacturerId(editing.manufacturer_id)
      setName(editing.name)
      setCode((isComponent ? editing.part_no : editing.model_name) ?? "")
      setKindOrCategory((isComponent ? editing.kind : editing.category) ?? "")
      setDescription(editing.description ?? "")
    }
  }, [target, isNew, editing, isComponent, typeOptions])

  const mutation = useMutation({
    mutationFn: async () => {
      if (isNew) {
        if (isComponent) {
          return componentModelsService.create(
            {
              manufacturer_id: manufacturerId,
              name: name.trim(),
              part_no: code.trim(),
              kind: kindOrCategory,
              description: description.trim(),
            },
            idemKey,
          )
        }
        return deviceModelsService.create(
          {
            manufacturer_id: manufacturerId,
            name: name.trim(),
            model_name: code.trim(),
            category: kindOrCategory,
            ...(isFC && panelOverride ? { brocade_model: panelOverride } : {}),
            description: description.trim(),
          },
          idemKey,
        )
      }
      if (!editing) throw new Error("missing target")
      const svc = isComponent ? componentModelsService : deviceModelsService
      return svc.update(editing.id, editing.version, {
        ...(isFC && panelOverride !== (editing.brocade_model ?? "") ? { brocade_model: panelOverride } : {}),
        name: name.trim(),
        description: description.trim(),
      })
    },
    onSuccess: (res) => {
      notify.success(
        isNew
          ? isComponent
            ? "组件型号创建成功，请配置并发布规格参数"
            : "设备型号创建成功，可继续维护配置与兼容清单"
          : "型号基本信息已更新",
      )
      onOpenChange(false)
      onSuccess(res.data)
    },
    onError: (err) => {
      notify.error(getErrorMessage(err, isNew ? "创建型号失败" : "更新型号失败"))
    },
  })

  return (
    <Dialog open={Boolean(target)} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {isNew ? `新建${isComponent ? "组件" : "设备"}型号` : `编辑${isComponent ? "组件" : "设备"}型号`}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {isNew
              ? isComponent
                ? "创建后请进入详情页录入当前配置参数并发布生效。"
                : "创建后请进入详情页维护形态规格、兼容清单及各出厂配置。"
              : isFC
                ? "面板设置适用于该型号的全部交换机，不改变原厂型号代码和验收记录。"
                : "已创建型号仅支持修改展示名称与说明；制造商、料号/型号及类别不可更改。"}
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (!name.trim()) {
              notify.warning("请输入型号名称")
              return
            }
            if (isNew && (!manufacturerId || !code.trim() || !kindOrCategory)) {
              notify.warning("请完整选择制造商、类别并填写编码")
              return
            }
            mutation.mutate()
          }}
        >
          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-12 sm:col-span-6 space-y-1.5">
              <Label htmlFor="model-manufacturer" className="text-xs">
                制造商 *
              </Label>
              <ManufacturerPicker
                id="model-manufacturer"
                status={1}
                allowClear={false}
                disabled={!isNew || mutation.isPending}
                value={manufacturerId || null}
                onChange={(val) => setManufacturerId(val ?? "")}
              />
            </div>

            <div className="col-span-12 sm:col-span-6 space-y-1.5">
              <Label htmlFor="model-type" className="text-xs">
                {isComponent ? "组件类别 *" : "设备类别 *"}
              </Label>
              <Select
                items={[
                  { value: "__empty__", label: "请选择类别" },
                  ...typeOptions.map((opt) => ({
                    value: opt,
                    label: isComponent ? labelComponentKind(opt) : labelDeviceCategory(opt),
                  })),
                ]}
                disabled={!isNew || mutation.isPending}
                value={kindOrCategory === "" ? "__empty__" : kindOrCategory}
                onValueChange={(next) => setKindOrCategory(!next || next === "__empty__" ? "" : next)}
              >
                <SelectTrigger id="model-type" className="w-full">
                  <SelectValue placeholder="请选择类别" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__empty__">请选择类别</SelectItem>
                  {typeOptions.map((opt) => (
                    <SelectItem key={opt} value={opt}>
                      {isComponent ? labelComponentKind(opt) : labelDeviceCategory(opt)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="col-span-12 sm:col-span-6 space-y-1.5">
              <Label htmlFor="model-name" className="text-xs">
                显示名称 *
              </Label>
              <Input
                id="model-name"
                value={name}
                disabled={mutation.isPending}
                placeholder={isComponent ? "如 三星 64GB DDR5 ECC RDIMM" : "如 Dell PowerEdge R760"}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="col-span-12 sm:col-span-6 space-y-1.5">
              <Label htmlFor="model-code" className="text-xs">
                {isComponent ? "料号 (Part No) *" : "型号代码 (Model Name) *"}
              </Label>
              <Input
                id="model-code"
                value={code}
                disabled={!isNew || mutation.isPending}
                placeholder={isComponent ? "如 M321R8GA0BB0-CQK" : isFC ? "如 SNS3664" : "如 PowerEdge R760"}
                onChange={(e) => setCode(e.target.value)}
              />
            </div>

            {isFC && (
              <div className="col-span-12 space-y-2 rounded-lg border bg-muted/25 p-3">
                <Label htmlFor="brocade-model" className="text-xs">Brocade 对应型号</Label>
                <Select
                  items={[
                    { value: "__auto__", label: "按型号代码自动匹配" },
                    ...brocadeModels.map((model) => ({
                      value: model,
                      label: `${model} · ${panelSummary(model)}`,
                    })),
                    { value: "GENERIC", label: "使用通用槽位视图" },
                  ]}
                  value={panelOverride === "" ? "__auto__" : panelOverride}
                  disabled={mutation.isPending}
                  onValueChange={(next) =>
                    setPanelOverride((!next || next === "__auto__" ? "" : next) as BrocadeOverride)
                  }
                >
                  <SelectTrigger id="brocade-model" className="w-full bg-background">
                    <SelectValue placeholder="按型号代码自动匹配" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__auto__">按型号代码自动匹配</SelectItem>
                    {brocadeModels.map((model) => (
                      <SelectItem key={model} value={model}>
                        {model} · {panelSummary(model)}
                      </SelectItem>
                    ))}
                    <SelectItem value="GENERIC">使用通用槽位视图</SelectItem>
                  </SelectContent>
                </Select>
                <div aria-live="polite" className="text-xs leading-5 text-muted-foreground">
                  {panel ? (
                    <>
                      <strong className="text-primary">Brocade {panel}</strong>
                      <span className="ml-2">{panelSummary(panel)}</span>
                    </>
                  ) : panelOverride === "GENERIC" ? "按已登记的组件槽位展示。" :
                    !code.trim() ? "输入原厂型号代码即可预览端口布局。" :
                    "未匹配到唯一型号。可手动指定，或保留通用槽位视图。"}
                </div>
              </div>
            )}

            <div className="col-span-12 space-y-1.5">
              <Label htmlFor="model-desc" className="text-xs">
                说明
              </Label>
              <Textarea
                id="model-desc"
                rows={3}
                value={description}
                disabled={mutation.isPending}
                placeholder="可选填写产品描述、采购备注或适用代际"
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending
                ? "保存中..."
                : isNew
                  ? isComponent
                    ? "创建并配置参数"
                    : "创建并进入配置管理"
                  : "保存更新"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
