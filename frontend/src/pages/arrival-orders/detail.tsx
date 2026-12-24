import { QuickStation } from "@/pages/receipts/quick-station"
import { OrderCommercial } from "./commercial"
import { hasProcurementRole, warrantyLabel } from "@/lib/procurement"
import { SearchPicker } from "@/components/receiving/search-picker"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { useEffect, useMemo, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowLeft,
  Ban,
  ClipboardCheck,
  History,
  Lock,
  Pencil,
  Plus,
  Save,
  Trash2,
} from "lucide-react"
import { useConfirm } from "@/components/common/confirm-dialog"
import { SupplierPicker } from "@/components/common/company-picker"
import { MetricStrip } from "@/components/common/metric-strip"
import { PageHeader } from "@/components/common/page-header"
import { ReasonPromptDialog } from "@/components/receiving/reason-dialog"
import {
  AssetStatusBadge,
  COMPONENT_KIND_LABELS,
  MOUNTING_TYPE_LABELS,
  hasAllowedAction,
  labelComponentKind,
  labelDeviceCategory,
  useCompanyName,
  useReceivingMetadata,
} from "@/components/receiving/receiving-meta"
import { ReceivingHistorySheet } from "@/components/receiving/receiving-history-sheet"
import { VersionConflictAlert, type VersionConflictState } from "@/components/receiving/version-conflict-alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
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
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { getErrorMessage, getReceivingError, isVersionConflict } from "@/lib/api-error"
import { formatDateTime } from "@/lib/format"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import {
  arrivalOrdersService,
  listAllOrderLines,
  type ArrivalComponentEditInput,
  type ArrivalLineDTO,
} from "@/services/arrival-orders"
import { receiptsService } from "@/services/receipts"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import {
  deviceModelsService,
  formatCompatibleComponentLabel,
  listPublishedComponentRevisions,
  listPublishedDeviceRevisions,
  listSelectableDeviceRevisions,
  type CatalogModelDTO,
  type CatalogRevisionDTO,
  type CompatibleComponentOptionDTO,
  type PublishedRevisionOption,
  type ModelStandardComponentDTO,
} from "@/services/receiving-models"
import { useAuth } from "@/stores/auth-context"

function arrivalErrorMessage(error: unknown, fallback: string) {
  const message = getErrorMessage(error, fallback)
  const lines = getReceivingError(error)?.supply_conflicts?.flatMap(({ line_no }) => line_no ? [line_no] : [])
  return lines?.length ? `${message}。受影响明细行：${lines.join("、")}` : message
}

export default function ArrivalOrderDetailPage() {
  const { id = "" } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const { can, user } = useAuth()

  const [quickOpen, setQuickOpen] = useState(false)
  const canRead = can("arrival-orders:read")
  const canUpdate = can("arrival-orders:update")
  const canClose = can("arrival-orders:close")
  const canCancel = can("arrival-orders:cancel")
  const canHistory = can("arrival-orders:history")
  const canCreateReceipt = can("receipts:create")
  const canReadReceipts = can("receipts:read")

  const [headerForm, setHeaderForm] = useState({
    name: "",
    supplier_id: "",
    external_order_no: "",
    expected_arrival_date: "",
    description: "",
  })
  const [headerDirty, setHeaderDirty] = useState(false)
  const [conflict, setConflict] = useState<VersionConflictState | null>(null)
  const [addLineOpen, setAddLineOpen] = useState(false)
  const [editingLine, setEditingLine] = useState<ArrivalLineDTO | null>(null)
  const [reasonMode, setReasonMode] = useState<"close" | "cancel" | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)

  const orderQuery = useQuery({
    queryKey: queryKeys.arrivalOrder(id),
    queryFn: ({ signal }) => arrivalOrdersService.get(id, signal),
    enabled: canRead && Boolean(id),
  })

  const linesQuery = useQuery({
    queryKey: [...queryKeys.arrivalOrderLines(id), "all"],
    queryFn: ({ signal }) => listAllOrderLines(id, signal),
    enabled: canRead && Boolean(id),
  })

  const relatedReceiptsQuery = useQuery({
    queryKey: queryKeys.receipts({ purchase_batch_id: id, page: 1, page_size: 20 }),
    queryFn: ({ signal }) => receiptsService.list({ purchase_batch_id: id, page: 1, page_size: 20 }, signal),
    enabled: canRead && canReadReceipts && Boolean(id),
  })

  const supplierQuery = useCompanyName(orderQuery.data?.data.supplier_id, canRead)
  const supplierName =
    supplierQuery.data?.data.name ?? orderQuery.data?.data.supplier_id ?? "—"

  const canReadDeviceModels = canRead && can("model-management:device-models:read")

  const deviceRevisionsQuery = useQuery({
    queryKey: queryKeys.publishedDeviceRevisions,
    queryFn: ({ signal }) => listPublishedDeviceRevisions(signal),
    enabled: canReadDeviceModels,
    staleTime: 60 * 1000,
  })
  const componentRevisionsQuery = useQuery({
    queryKey: queryKeys.publishedComponentRevisions,
    queryFn: ({ signal }) => listPublishedComponentRevisions(signal),
    enabled: canRead && can("model-management:component-models:read"),
    staleTime: 60 * 1000,
  })

  const deviceRevMap = useMemo(() => {
    const m = new Map<string, string>()
    for (const opt of deviceRevisionsQuery.data ?? []) m.set(opt.revision.id, opt.label)
    return m
  }, [deviceRevisionsQuery.data])

  const deviceRevModelMap = useMemo(() => {
    const m = new Map<string, string>()
    for (const opt of deviceRevisionsQuery.data ?? []) m.set(opt.revision.id, opt.revision.model_id)
    return m
  }, [deviceRevisionsQuery.data])

  const componentRevMap = useMemo(() => {
    const m = new Map<string, string>()
    for (const opt of componentRevisionsQuery.data ?? []) m.set(opt.revision.id, opt.label)
    return m
  }, [componentRevisionsQuery.data])

  const componentRevKindMap = useMemo(() => {
    const m = new Map<string, string>()
    for (const opt of componentRevisionsQuery.data ?? []) {
      if (opt.model.kind) m.set(opt.revision.id, opt.model.kind)
    }
    return m
  }, [componentRevisionsQuery.data])

  const order = orderQuery.data?.data
  const lines = linesQuery.data?.data.items ?? []

  useEffect(() => {
    if (order && !headerDirty) {
      setHeaderForm({
        name: order.name,
        supplier_id: order.supplier_id,
        external_order_no: order.external_order_no ?? "",
        expected_arrival_date: order.expected_arrival_date ? order.expected_arrival_date.slice(0, 10) : "",
        description: order.description ?? "",
      })
    }
  }, [order, headerDirty])

  const invalidateOrder = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.arrivalOrdersAll })
  }

  const handleVersionConflict = (err: unknown, summary?: string) => {
    if (isVersionConflict(err)) {
      const info = getReceivingError(err)
      setConflict({
        message: getErrorMessage(err, "采购订单已被他人更新"),
        currentVersion: info?.current_version,
        localSummary: summary,
      })
      return true
    }
    return false
  }

  const updateHeaderMutation = useMutation({
    mutationFn: () => {
      if (!order) throw new Error("missing order")
      return arrivalOrdersService.update(order.id, order.version, {
        name: headerForm.name.trim(),
        supplier_id: headerForm.supplier_id,
        external_order_no: headerForm.external_order_no.trim() || null,
        expected_arrival_date: headerForm.expected_arrival_date || null,
        description: headerForm.description.trim(),
      })
    },
    onSuccess: () => {
      notify.success("采购订单基本资料已更新")
      setHeaderDirty(false)
      setConflict(null)
      invalidateOrder()
    },
    onError: (err) => {
      if (!handleVersionConflict(err, "已保留主单据表单修改")) {
        notify.error(arrivalErrorMessage(err, "保存基本资料失败"))
      }
    },
  })

  const closeOrCancelMutation = useMutation({
    mutationFn: ({ mode, reason }: { mode: "close" | "cancel"; reason: string }) => {
      if (mode === "close") {
        return arrivalOrdersService.close(order!.id, order!.version, reason, createIdempotencyKey("arr-close"))
      }
      return arrivalOrdersService.cancel(order!.id, order!.version, reason, createIdempotencyKey("arr-cancel"))
    },
    onSuccess: (_res, vars) => {
      notify.success(vars.mode === "close" ? "采购订单已提前关闭" : "采购订单已取消")
      setReasonMode(null)
      setConflict(null)
      invalidateOrder()
    },
    onError: (err) => {
      setReasonMode(null)
      if (!handleVersionConflict(err)) {
        notify.error(getErrorMessage(err, "操作失败"))
      }
    },
  })

  const deleteLineMutation = useMutation({
    mutationFn: (line: ArrivalLineDTO) => arrivalOrdersService.deleteLine(order!.id, line.id, order!.version),
    onSuccess: () => {
      notify.success("计划明细已删除")
      setConflict(null)
      invalidateOrder()
    },
    onError: (err) => {
      if (!handleVersionConflict(err)) {
        notify.error(getErrorMessage(err, "删除明细失败"))
      }
    },
  })

  const launchReceiptMutation = useMutation({
    mutationFn: () =>
      receiptsService.create(order!.id, `来自采购订单 ${order!.number}`, createIdempotencyKey("rcpt-create")),
    onSuccess: (res) => {
      notify.success(`已创建验收单 ${res.data.number}`)
      queryClient.invalidateQueries({ queryKey: queryKeys.receiptsAll })
      navigate(`/receipts/${res.data.id}`)
    },
    onError: (err) => notify.error(getErrorMessage(err, "发起验收失败")),
  })

  const allowEdit = hasAllowedAction(order?.allowed_actions, "update", canUpdate)
  const allowClose = hasAllowedAction(order?.allowed_actions, "close", canClose)
  const allowCancel = hasAllowedAction(order?.allowed_actions, "cancel", canCancel)
  const allowReceive = hasAllowedAction(order?.allowed_actions, "receive", canCreateReceipt)

  if (orderQuery.isLoading) {
    return (
      <div className="flex h-60 items-center justify-center">
        <Spinner className="size-6 text-muted-foreground" />
      </div>
    )
  }

  return (
    <div className="space-y-2.5">
      <PageHeader
        title={order ? `${order.number} · ${order.name}` : "采购订单详情"}
        description={
          order
            ? `供应商：${supplierName} · 外部单号：${order.external_order_no || "无"} · 单据版本 v${order.version}`
            : ""
        }
        badge={order ? <AssetStatusBadge state={order.state} /> : undefined}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => navigate("/arrival-orders")}>
              <ArrowLeft className="mr-1.5 size-4" />
              返回列表
            </Button>
            {canHistory && order && (
              <Button size="sm" variant="outline" onClick={() => setHistoryOpen(true)}>
                <History className="mr-1.5 size-4" />
                操作历史
              </Button>
            )}
            {order && order.state !== "draft" && canReadReceipts && (
              <Button size="sm" variant="outline" onClick={() => setQuickOpen(!quickOpen)}>快捷收货</Button>
            )}
            {allowReceive && (
              <Button size="sm" disabled={launchReceiptMutation.isPending} onClick={() => launchReceiptMutation.mutate()}>
                <ClipboardCheck className="mr-1.5 size-4" />
                {launchReceiptMutation.isPending ? "创建验收单..." : "发起分批验收"}
              </Button>
            )}
            {allowClose && (
              <Button size="sm" variant="outline" onClick={() => setReasonMode("close")}>
                <Lock className="mr-1.5 size-4" />
                提前关闭
              </Button>
            )}
            {allowCancel && (
              <Button size="sm" variant="outline" className="text-destructive" onClick={() => setReasonMode("cancel")}>
                <Ban className="mr-1.5 size-4" />
                取消采购订单
              </Button>
            )}
          </div>
        }
      />

      {quickOpen && order && user && canReadReceipts && (
        <QuickStation
          key={user.id + id}
          order={id}
          operator={user.id}
          orderState={order.state}
          orderVersion={order.version}
          lines={lines}
          names={deviceRevMap}
        />
      )}
      <VersionConflictAlert
        conflict={conflict}
        onDismiss={() => setConflict(null)}
        onReload={async () => {
          setHeaderDirty(false)
          await Promise.all([orderQuery.refetch(), linesQuery.refetch()])
          setConflict(null)
        }}
      />

      {order && (
        <MetricStrip
          columns={3}
          items={[
            {
              key: "planned",
              label: "计划设备总数",
              value: `${order.planned_quantity} 台`,
              numericValue: order.planned_quantity,
            },
            {
              key: "accepted",
              label: "累计通过验收",
              value: `${order.accepted_quantity} 台`,
              numericValue: order.accepted_quantity,
              tone: "primary",
            },
            {
              key: "remaining",
              label: "剩余可收货数量",
              value: `${order.remaining_quantity} 台`,
              numericValue: order.remaining_quantity,
              tone: order.remaining_quantity > 0 ? "warning" : "default",
            },
          ]}
        />
      )}

      {order && allowEdit && (
        <Card>
          <CardHeader className="pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-sm font-semibold">单据基本信息</CardTitle>
                {order.close_reason && (
                  <CardDescription className="text-xs">
                    关闭/取消原因：{order.close_reason}
                  </CardDescription>
                )}
              </div>
              {allowEdit && (
                <Button
                  size="sm"
                  disabled={updateHeaderMutation.isPending || !headerDirty}
                  onClick={() => updateHeaderMutation.mutate()}
                >
                  <Save className="mr-1.5 size-3.5" />
                  {updateHeaderMutation.isPending ? "保存中..." : "保存基本资料"}
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent className="grid grid-cols-12 gap-4">
            <div className="col-span-12 sm:col-span-4 space-y-1.5">
              <Label className="text-xs">名称 *</Label>
              <Input
                disabled={!allowEdit}
                value={headerForm.name}
                onChange={(e) => {
                  setHeaderForm((p) => ({ ...p, name: e.target.value }))
                  setHeaderDirty(true)
                }}
              />
            </div>
            <div className="col-span-12 sm:col-span-4 space-y-1.5">
              <Label className="text-xs">供应商 *</Label>
              <SupplierPicker
                status={1}
                allowClear={false}
                disabled={!allowEdit || Boolean(order.contract_no)}
                value={headerForm.supplier_id || null}
                onChange={(val) => {
                  setHeaderForm((p) => ({ ...p, supplier_id: val ?? "" }))
                  setHeaderDirty(true)
                }}
              />
            </div>
            <div className="col-span-6 sm:col-span-2 space-y-1.5">
              <Label className="text-xs">采购单号</Label>
              <Input
                disabled={!allowEdit}
                value={headerForm.external_order_no}
                onChange={(e) => {
                  setHeaderForm((p) => ({ ...p, external_order_no: e.target.value }))
                  setHeaderDirty(true)
                }}
              />
            </div>
            <div className="col-span-6 sm:col-span-2 space-y-1.5">
              <Label className="text-xs">预计到货日期</Label>
              <Input
                type="date"
                disabled={!allowEdit}
                value={headerForm.expected_arrival_date}
                onChange={(e) => {
                  setHeaderForm((p) => ({ ...p, expected_arrival_date: e.target.value }))
                  setHeaderDirty(true)
                }}
              />
            </div>
            <div className="col-span-12 space-y-1.5">
              <Label className="text-xs">备注</Label>
              <Textarea
                rows={2}
                disabled={!allowEdit}
                value={headerForm.description}
                onChange={(e) => {
                  setHeaderForm((p) => ({ ...p, description: e.target.value }))
                  setHeaderDirty(true)
                }}
              />
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">设备明细与每台计划配置 ({lines.length})</CardTitle>
              <CardDescription className="text-xs">
                {allowEdit ? "选择已发布的型号配置，核对采购数量与标配组件。" : "按订单行核对计划、已收与剩余数量。"}
              </CardDescription>
            </div>
            {allowEdit && (
              <Button size="sm" onClick={() => setAddLineOpen(true)}>
                <Plus className="mr-1.5 size-4" />
                添加设备明细
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {linesQuery.isError ? <Button variant="outline" onClick={()=>linesQuery.refetch()}>设备明细加载失败，重试</Button> : linesQuery.isLoading ? <Spinner /> : lines.length === 0 ? (
            <div className="rounded-lg border border-dashed p-8 text-center text-xs text-muted-foreground">
              暂无设备明细，请点击右上角「添加设备明细」选择已发布的设备型号版本。
            </div>
          ) : (
            lines.map((line) => (
              <div key={line.id} className="rounded-lg border p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="font-mono text-xs">
                        行 #{line.line_no}
                      </Badge>
                      <span className="font-medium text-sm">
                        {deviceRevMap.get(line.device_model_revision_id) ?? line.device_model_revision_id}
                      </span>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      计划 {line.planned_quantity} 台 · 已收 {line.accepted_quantity} 台 · 剩余 {line.remaining_quantity} 台
                      {(line.warranty?.months || line.warranty?.start_date) ? ` · 历史订单行维保：${warrantyLabel(line.warranty)}` : ""}
                      {line.note ? ` · 备注：${line.note}` : ""}
                    </div>
                  </div>

                  {allowEdit && order && (
                    <div className="flex items-center gap-2">
                      <Button size="sm" variant="outline" onClick={() => setEditingLine(line)}>
                        <Pencil className="mr-1.5 size-3.5" />
                        调整数量与计划配置
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-destructive"
                        onClick={() =>
                          confirm({
                            title: `删除明细行 #${line.line_no}`,
                            description: "将移除该设备行及对应的每台计划组件清单。",
                            confirmText: "确认删除",
                            tone: "destructive",
                            onConfirm: () => deleteLineMutation.mutateAsync(line),
                          })
                        }
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  )}
                </div>

                <div className="rounded-md bg-muted/30 p-3">
                  <div className="text-xs font-medium text-muted-foreground mb-2">
                    每台计划组件清单（{line.expected_components.length} 项）
                  </div>
                  {line.expected_components.length === 0 ? (
                    <div className="text-xs text-muted-foreground">无计划组件要求（空机框验收）</div>
                  ) : (
                    <div className="space-y-3 text-xs">
                      {(() => {
                        const byKind = new Map<string, typeof line.expected_components>()
                        for (const comp of line.expected_components) {
                          const kind = componentRevKindMap.get(comp.part_model_revision_id) || "other"
                          const list = byKind.get(kind) ?? []
                          list.push(comp)
                          byKind.set(kind, list)
                        }
                        const orderedKinds = [
                          ...new Set([...Object.keys(COMPONENT_KIND_LABELS), ...byKind.keys()]),
                        ].filter((kind) => byKind.has(kind))
                        return orderedKinds.map((kind) => {
                          const comps = byKind.get(kind)!
                          const kindQty = comps.reduce((sum, c) => sum + c.quantity, 0)
                          return (
                            <div key={kind} className="space-y-1.5">
                              <div className="flex items-center justify-between rounded bg-muted/60 px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                                <span>{labelComponentKind(kind)}</span>
                                <span className="font-mono">{kindQty} 件</span>
                              </div>
                              <div className="grid grid-cols-12 gap-2">
                                {comps.map((comp) => (
                                  <div
                                    key={comp.id}
                                    className="col-span-12 md:col-span-6 flex items-center justify-between rounded border bg-background px-3 py-2"
                                  >
                                    <div className="min-w-0 pr-2">
                                      <div className="font-medium truncate">
                                        {componentRevMap.get(comp.part_model_revision_id) ??
                                          comp.part_model_revision_id}
                                      </div>
                                      <div className="text-[11px] text-muted-foreground">
                                        {comp.required ? "必配" : "选配"}
                                      </div>
                                    </div>
                                    <Badge variant="secondary" className="shrink-0 font-mono">
                                      x {comp.quantity}
                                    </Badge>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )
                        })
                      })()}
                    </div>
                  )}
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {order && !allowEdit && (
        <details className="rounded-lg border bg-card p-3 text-sm">
          <summary className="cursor-pointer font-medium">单据基本信息</summary>
          <dl className="mt-3 grid grid-cols-12 gap-3">
            {[
              ["名称", order.name], ["供应商", supplierName], ["外部采购单号", order.external_order_no],
              ["预计到货日期", order.expected_arrival_date], ["备注", order.description], ["关闭原因", order.close_reason],
            ].filter(([, value]) => value).map(([label, value]) => (
              <div key={label} className="col-span-12 sm:col-span-6 lg:col-span-4">
                <dt className="text-xs text-muted-foreground">{label}</dt><dd>{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}

      {order && hasProcurementRole(user) && (
        <OrderCommercial
          key={order.id}
          order={order}
          lines={lines}
          ready={linesQuery.isSuccess && !linesQuery.isFetching && lines.length === linesQuery.data.data.total}
          dirty={headerDirty}
          names={deviceRevMap}
          onStartReceiving={allowReceive ? () => launchReceiptMutation.mutate() : undefined}
          launchingReceipt={launchReceiptMutation.isPending}
        />
      )}
      {canReadReceipts && (relatedReceiptsQuery.data?.data.items.length ?? 0) > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">关联分批验收单</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {relatedReceiptsQuery.data?.data.items.map((rec) => (
              <div
                key={rec.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="font-mono font-semibold text-primary hover:underline"
                    onClick={() => navigate(`/receipts/${rec.id}`)}
                  >
                    {rec.number}
                  </button>
                  <AssetStatusBadge state={rec.state} />
                  <span className="text-muted-foreground">
                    设备 {rec.device_count} 台（通过 {rec.passed_count} / 拒收 {rec.rejected_count}）· 组件 {rec.component_count} 件
                  </span>
                </div>
                <div className="text-muted-foreground">{formatDateTime(rec.updated_at)}</div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {order && (
        <>
          <AddArrivalLineDialog
            key={`${order.id}:${order.supplier_id}`}
            open={addLineOpen}
            onOpenChange={setAddLineOpen}
            orderId={order.id}
            supplierId={order.supplier_id}
            orderVersion={order.version}
            canReadDeviceModels={canReadDeviceModels}
            componentOptions={componentRevisionsQuery.data}
            onConflict={(err) => handleVersionConflict(err)}
            onAdded={() => invalidateOrder()}
          />

          <EditArrivalLineDialog
            orderId={order.id}
            orderVersion={order.version}
            line={editingLine}
            deviceModelId={editingLine ? deviceRevModelMap.get(editingLine.device_model_revision_id) : undefined}
            deviceLabel={editingLine ? deviceRevMap.get(editingLine.device_model_revision_id) : undefined}
            onOpenChange={(open) => !open && setEditingLine(null)}
            componentRevMap={componentRevMap}
            onConflict={(err, msg) => handleVersionConflict(err, msg)}
            onSaved={() => invalidateOrder()}
          />

          <ReasonPromptDialog
            open={reasonMode !== null}
            onOpenChange={(open) => !open && setReasonMode(null)}
            title={reasonMode === "close" ? `提前关闭采购订单 ${order.number}` : `取消采购订单 ${order.number}`}
            description={
              reasonMode === "close"
                ? "提前关闭后将不能继续发起新的验收，已入库资产保留。"
                : "仅未入库任何设备时允许取消采购订单。"
            }
            destructive={reasonMode === "cancel"}
            pending={closeOrCancelMutation.isPending}
            onConfirm={(reason) =>
              closeOrCancelMutation.mutateAsync({
                mode: reasonMode!,
                reason,
              })
            }
          />

          <ReceivingHistorySheet
            open={historyOpen}
            onOpenChange={setHistoryOpen}
            title="采购订单"
            recordLabel={order.number}
            recordId={order.id}
            queryKey={(page) => queryKeys.arrivalOrderHistory(order.id, page)}
            fetchHistory={(targetId, params, signal) => arrivalOrdersService.history(targetId, params, signal)}
          />
        </>
      )}
    </div>
  )
}

function AddArrivalLineDialog({
  open,
  onOpenChange,
  orderId,
  supplierId,
  orderVersion,
  canReadDeviceModels,
  componentOptions,
  onConflict,
  onAdded,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  orderId: string
  supplierId: string
  orderVersion: number
  canReadDeviceModels: boolean
  componentOptions?: PublishedRevisionOption[]
  onConflict: (err: unknown) => boolean
  onAdded: () => void
}) {
  const [selectedModel, setSelectedModel] = useState<CatalogModelDTO | null>(null)
  const [modelSearch, setModelSearch] = useState("")
  const [modelPage, setModelPage] = useState(1)
  const deferredModelSearch = useDebouncedValue(modelSearch.trim(), 200)
  const deviceModelId = selectedModel?.id ?? ""
  const [deviceRevId, setDeviceRevId] = useState("")
  const [plannedQty, setPlannedQty] = useState(1)
  const [note, setNote] = useState("")
  const [idemKey, setIdemKey] = useState(() => createIdempotencyKey("arr-line"))

  const deviceModelsQuery = useQuery({
    queryKey: [...queryKeys.selectableDeviceModels, orderId, supplierId, modelPage, deferredModelSearch],
    queryFn: ({ signal }) => arrivalOrdersService.listSelectableModels(orderId, { page: modelPage, page_size: 20, search: deferredModelSearch }, signal),
    enabled: open && canReadDeviceModels,
    staleTime: 30 * 1000,
  })

  const selectableRevisionsQuery = useQuery({
    queryKey: queryKeys.selectableDeviceRevisions(deviceModelId),
    queryFn: ({ signal }) => listSelectableDeviceRevisions(deviceModelId, signal),
    enabled: open && canReadDeviceModels && Boolean(deviceModelId),
  })

  const deviceModels = deviceModelsQuery.data?.data.items ?? []
  const physicalSpec = selectedModel?.physical_spec
  const selectableRevisions = useMemo<CatalogRevisionDTO[]>(
    () => selectableRevisionsQuery.data ?? [],
    [selectableRevisionsQuery.data],
  )
  useEffect(() => {
    if (!deviceModelId || !selectableRevisionsQuery.isSuccess) return
    if (selectableRevisions.length === 1 && deviceRevId !== selectableRevisions[0].id) {
      setDeviceRevId(selectableRevisions[0].id)
    }
  }, [deviceModelId, deviceRevId, selectableRevisions, selectableRevisionsQuery.isSuccess])
  const selectedRevision = useMemo(
    () => selectableRevisions.find((r) => r.id === deviceRevId),
    [selectableRevisions, deviceRevId],
  )

  const groups = useMemo(() => {
    const catalog = new Map(componentOptions?.map(option => [option.revision.id, option]))
    const byKind = new Map<string, { item: ModelStandardComponentDTO; option?: PublishedRevisionOption }[]>()
    for (const item of selectedRevision?.standard_components ?? []) {
      const option = catalog.get(item.part_model_revision_id)
      const kind = option?.model.kind || "other"
      const group = byKind.get(kind) ?? []
      group.push({ item, option })
      byKind.set(kind, group)
    }
    return [...new Set([...Object.keys(COMPONENT_KIND_LABELS), ...byKind.keys()])]
      .flatMap(kind => byKind.has(kind) ? [{ kind, rows: byKind.get(kind)! }] : [])
  }, [componentOptions, selectedRevision])

  useEffect(() => {
    if (!open) return
    setSelectedModel(null)
    setModelSearch("")
    setModelPage(1)
    setDeviceRevId("")
    setPlannedQty(1)
    setNote("")
    setIdemKey(createIdempotencyKey("arr-line"))
  }, [open])

  const mutation = useMutation({
    mutationFn: () =>
      arrivalOrdersService.createLine(
        orderId,
        {
          expected_version: orderVersion,
          device_model_revision_id: deviceRevId,
          planned_quantity: plannedQty,
          configuration_source: "model",
          note: note.trim(),
        },
        idemKey,
      ),
    onSuccess: () => {
      notify.success("设备明细已添加，并带入该设备配置的标配组件")
      onOpenChange(false)
      onAdded()
    },
    onError: (err) => {
      if (onConflict(err)) {
        onOpenChange(false)
        return
      }
      notify.error(getErrorMessage(err, "添加明细失败"))
    },
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90svh] flex-col sm:max-w-2xl">
        <DialogHeader className="shrink-0 pr-6">
          <DialogTitle>添加设备明细</DialogTitle>
          <DialogDescription className="text-xs">
            选择供应商可供的型号和已发布配置，核对每台标配后填写到货数量。
          </DialogDescription>
        </DialogHeader>
        <form
          id="arrival-add-line-form"
          className="min-h-0 space-y-4 overflow-y-auto p-1"
          onSubmit={(e) => {
            e.preventDefault()
            if (!deviceModelId || !deviceRevId || plannedQty < 1) {
              notify.warning("请选择设备型号、设备配置并输入有效计划数量")
              return
            }
            mutation.mutate()
          }}
        >
          <div className="space-y-1.5">
            <Label className="text-xs" htmlFor="arrival-device-model">设备型号 *</Label>
            <SearchPicker
              id="arrival-device-model"
              label="搜索供应商可供的设备型号"
              disabled={!canReadDeviceModels}
              valueLabel={selectedModel ? [...new Set([selectedModel.name, selectedModel.model_name].filter(Boolean))].join(" · ") : undefined}
              options={deviceModels.map(model => ({ id: model.id, label: model.name, detail: model.model_name }))}
              search={modelSearch}
              onSearch={value => { setModelSearch(value); setModelPage(1) }}
              onSelect={modelId => {
                const next = deviceModels.find(model => model.id === modelId)
                if (!next || next.id === deviceModelId) return
                setSelectedModel(next)
                setDeviceRevId("")
              }}
              message={deviceModelsQuery.isError ? (
                <div role="alert" className="p-3 text-sm">
                  {getErrorMessage(deviceModelsQuery.error, "可供型号加载失败")}
                  <Button type="button" variant="ghost" size="xs" onClick={() => void deviceModelsQuery.refetch()}>重试</Button>
                </div>
              ) : deviceModelsQuery.isLoading || modelSearch.trim() !== deferredModelSearch ? (
                <p role="status" className="p-3 text-sm">正在加载型号…</p>
              ) : deviceModels.length === 0 ? (
                <div className="space-y-1.5 p-3 text-xs text-muted-foreground">
                  <p>
                    {deferredModelSearch
                      ? "未找到匹配的供应商可供型号（请确认该型号已发布配置并绑定当前供应商）。"
                      : "当前供应商暂无可供设备型号，请先在「设备型号 → 可供货供应商」中完成绑定。"}
                  </p>
                  {canReadDeviceModels && (
                    <Link
                      to="/model-management/device-models"
                      onClick={() => onOpenChange(false)}
                      className="inline-block font-medium text-primary hover:underline"
                    >
                      前往设备型号绑定可供货供应商 →
                    </Link>
                  )}
                </div>
              ) : undefined}
              footer={(modelPage > 1 || (deviceModelsQuery.data?.data.total ?? 0) > 20) && (
                <div className="flex items-center justify-between gap-2 border-t p-2">
                  <Button type="button" variant="ghost" size="xs" disabled={modelPage <= 1} onClick={() => setModelPage(page => page - 1)}>上一页</Button>
                  <span className="text-xs">第 {modelPage} 页{deviceModelsQuery.data && ` · 共 ${deviceModelsQuery.data.data.total} 项`}</span>
                  <Button type="button" variant="ghost" size="xs" disabled={modelPage * 20 >= (deviceModelsQuery.data?.data.total ?? 0)} onClick={() => setModelPage(page => page + 1)}>下一页</Button>
                </div>
              )}
            />
            {!selectedModel && (
              <p className="text-[11px] text-muted-foreground">
                仅显示已发布且已绑定当前供应商的设备型号；未搜到新建型号时，请先在设备型号的「可供货供应商」中完成绑定。
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs" htmlFor="arrival-device-config">设备配置 *</Label>
            <Select
              value={deviceRevId || null}
              onValueChange={value => setDeviceRevId(value ?? "")}
              disabled={!selectableRevisions.length || selectableRevisionsQuery.isError}
            >
              <SelectTrigger id="arrival-device-config" className="w-full">
                <SelectValue placeholder={!deviceModelId ? "请先选择设备型号" : selectableRevisionsQuery.isLoading ? "加载设备配置…" : "请选择设备配置"}>
                  {selectedRevision && (selectedRevision.name?.trim() || `配置 #${selectedRevision.revision_no}`)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent align="start" alignItemWithTrigger={false} className="bg-popover">
                {selectableRevisions.map(rev => (
                  <SelectItem key={rev.id} value={rev.id}>
                    <span className="whitespace-normal break-words">{rev.name?.trim() || `配置 #${rev.revision_no}`}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectableRevisionsQuery.isError && (
              <p role="alert" className="text-xs text-destructive">设备配置加载失败
                <Button type="button" variant="link" size="xs" onClick={() => void selectableRevisionsQuery.refetch()}>重试</Button>
              </p>
            )}
            {deviceModelId && selectableRevisionsQuery.isSuccess && selectableRevisions.length === 0 && (
              <p className="text-[11px] text-warning">
                该设备型号当前没有处于「已发布 · 启用」状态的配置，请先在设备型号详情页发布或启用配置。
              </p>
            )}
          </div>

          {selectedRevision && (
            <section aria-label="每台标配预览" className="space-y-3 rounded-lg border p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">每台标配 · {selectedRevision.standard_components?.length ?? 0} 项</h3>
                <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                  <span>配置 #{selectedRevision.revision_no}</span>
                  {physicalSpec && <span>{MOUNTING_TYPE_LABELS[physicalSpec.mounting_type]} {physicalSpec.height_u ? `${physicalSpec.height_u}U` : ""}</span>}
                </div>
              </div>
              {selectedRevision.description && <p className="text-muted-foreground">{selectedRevision.description}</p>}
              {groups.length === 0 && <p className="text-muted-foreground">无标配组件（空机框）</p>}
              {groups.map(({ kind, rows }) => (
                <section key={kind} aria-label={labelComponentKind(kind)}>
                  <h4 className="rounded bg-muted px-2 py-1 font-medium">{labelComponentKind(kind)}</h4>
                  <ul className="divide-y">
                    {rows.map(({ item, option }) => (
                      <li key={item.id} className="flex items-start justify-between gap-3 px-2 py-1.5">
                        <div className="min-w-0 break-words">
                          <div className="font-medium">{option?.model.name ?? item.part_model_revision_id}</div>
                          <div className="text-muted-foreground">{[option?.model.part_no, option && `v${option.revision.revision_no}`, item.required ? "必配" : "选配"].filter(Boolean).join(" · ")}</div>
                        </div>
                        <span className="shrink-0 font-mono tabular-nums">× {item.quantity}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </section>
          )}

          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-5 space-y-1.5">
              <Label className="text-xs">计划数量（台）*</Label>
              <Input
                type="number"
                min={1}
                max={10000}
                value={plannedQty}
                onChange={(e) => setPlannedQty(Math.max(1, Math.trunc(Number(e.target.value) || 1)))}
              />
            </div>
            <div className="col-span-7 space-y-1.5">
              <Label className="text-xs">明细备注</Label>
              <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="可选" />
            </div>
          </div>

        </form>
        <DialogFooter className="shrink-0">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="submit" form="arrival-add-line-form" disabled={mutation.isPending || !selectedRevision}>
            {mutation.isPending ? "添加中..." : "确认添加"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type EditableArrivalComponent = ArrivalComponentEditInput & { _uid: string }

let nextRowUid = 0
function createRowUid(): string {
  nextRowUid += 1
  return `arr-comp-${nextRowUid}`
}

function EditArrivalLineDialog({
  orderId,
  orderVersion,
  line,
  deviceModelId,
  deviceLabel,
  onOpenChange,
  componentRevMap,
  onConflict,
  onSaved,
}: {
  orderId: string
  orderVersion: number
  line: ArrivalLineDTO | null
  deviceModelId?: string
  deviceLabel?: string
  onOpenChange: (open: boolean) => void
  componentRevMap: Map<string, string>
  onConflict: (err: unknown, summary?: string) => boolean
  onSaved: () => void
}) {
  const open = Boolean(line)
  const metadataQuery = useReceivingMetadata(open)
  const componentKinds = metadataQuery.data?.data.component_kinds ?? []

  const [plannedQty, setPlannedQty] = useState(1)
  const [note, setNote] = useState("")
  const [components, setComponents] = useState<EditableArrivalComponent[]>([])
  const [kindFilter, setKindFilter] = useState("")
  const [searchFilter, setSearchFilter] = useState("")
  const candidatesQuery = useQuery({
    queryKey: queryKeys.deviceModelCompatibleComponents(deviceModelId ?? "", line?.device_model_revision_id ?? ""),
    queryFn: async ({ signal }) => {
      const candidates: CompatibleComponentOptionDTO[] = []
      for (let page = 1; ; page += 1) {
        const { data } = await deviceModelsService.listCompatibleComponents(
          deviceModelId!, line!.device_model_revision_id, { page, page_size: 100 }, signal,
        )
        candidates.push(...data.items)
        if (data.items.length === 0 || candidates.length >= data.total) return candidates
      }
    },
    enabled: open && Boolean(deviceModelId),
  })
  const candidates = candidatesQuery.data ?? []
  const search = searchFilter.trim().toLowerCase()
  const filteredCandidates = candidates.filter(
    (candidate) =>
      (!kindFilter || candidate.kind === kindFilter) &&
      `${candidate.name} ${candidate.part_no}`.toLowerCase().includes(search),
  )

  useEffect(() => {
    if (!line) return
    setPlannedQty(line.planned_quantity)
    setNote(line.note ?? "")
    setKindFilter("")
    setSearchFilter("")
    setComponents(
      line.expected_components.map((c) => ({
        _uid: createRowUid(),
        id: c.id,
        part_model_revision_id: c.part_model_revision_id,
        quantity: c.quantity,
        required: c.required,
      })),
    )
  }, [line])

  const mutation = useMutation({
    mutationFn: () =>
      arrivalOrdersService.updateLine(orderId, line!.id, orderVersion, {
        planned_quantity: plannedQty,
        note: note.trim(),
        expected_components: components.map((c) => ({
          ...(c.id ? { id: c.id } : {}),
          part_model_revision_id: c.part_model_revision_id,
          quantity: c.quantity,
          required: c.required,
        })),
      }),
    onSuccess: () => {
      notify.success("设备明细与每台计划配置已保存")
      onOpenChange(false)
      onSaved()
    },
    onError: (err) => {
      if (onConflict(err, `保留明细 #${line?.line_no} 的编辑草稿（计划 ${plannedQty} 台）`)) {
        return
      }
      notify.error(getErrorMessage(err, "保存明细失败"))
    },
  })

  const handleSubmit = () => {
    for (let i = 0; i < components.length; i += 1) {
      const comp = components[i]
      if (!comp.part_model_revision_id) {
        notify.warning(`第 ${i + 1} 项尚未选择兼容组件版本`)
        return
      }
      if (!candidates.some((candidate) => candidate.part_model_revision_id === comp.part_model_revision_id)) {
        notify.warning(`第 ${i + 1} 项不在当前版本的兼容清单中`)
        return
      }
    }
    mutation.mutate()
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl max-h-[88vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>编辑明细 #{line?.line_no} 计划配置</DialogTitle>
          <DialogDescription className="text-xs">
            {deviceLabel ? `设备配置：${deviceLabel} · ` : ""}
            仅展示该设备配置版本已确认兼容的组件。
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto space-y-4 pr-1">
          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-4 space-y-1.5">
              <Label className="text-xs">计划设备数量（台）*</Label>
              <Input
                type="number"
                min={1}
                max={10000}
                value={plannedQty}
                onChange={(e) => setPlannedQty(Math.max(1, Math.trunc(Number(e.target.value) || 1)))}
              />
            </div>
            <div className="col-span-8 space-y-1.5">
              <Label className="text-xs">备注</Label>
              <Input value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label className="text-xs font-medium">每台计划组件明细</Label>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!deviceModelId}
                onClick={() =>
                  setComponents((prev) => [
                    ...prev,
                    {
                      _uid: createRowUid(),
                      part_model_revision_id: "",
                      quantity: 1,
                      required: true,
                    },
                  ])
                }
              >
                <Plus className="mr-1.5 size-3.5" />
                新增组件项
              </Button>
            </div>

            <div className="grid grid-cols-12 gap-2 rounded-lg border bg-muted/20 p-2.5">
              <div className="col-span-12 sm:col-span-4">
                <Select
                  items={[
                    { value: "__all__", label: "筛选类型：全部组件" },
                    ...componentKinds.map((k) => ({ value: k, label: labelComponentKind(k) })),
                  ]}
                  value={kindFilter === "" ? "__all__" : kindFilter}
                  onValueChange={(next) => setKindFilter(!next || next === "__all__" ? "" : next)}
                >
                  <SelectTrigger aria-label="按组件类型筛选" className="w-full">
                    <SelectValue placeholder="筛选类型：全部组件" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">筛选类型：全部组件</SelectItem>
                    {componentKinds.map((k) => (
                      <SelectItem key={k} value={k}>
                        {labelComponentKind(k)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="col-span-12 sm:col-span-8">
                <Input
                  value={searchFilter}
                  onChange={(e) => setSearchFilter(e.target.value)}
                  placeholder="按组件名称或料号筛选候选..."
                />
              </div>
            </div>

            {candidatesQuery.isError && (
              <p className="text-xs text-destructive">无法加载兼容组件，请重试。</p>
            )}
            {components.length === 0 ? (
              <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
                当前未配置计划组件，点击右上角「新增组件项」添加。
              </div>
            ) : (
              components.map((comp) => (
                <ArrivalLineComponentRow
                  key={comp._uid}
                  comp={comp}
                  candidates={filteredCandidates}
                  componentRevMap={componentRevMap}
                  loading={candidatesQuery.isPending}
                  disabled={!candidatesQuery.isSuccess}
                  onChange={(next) =>
                    setComponents((prev) => prev.map((x) => (x._uid === comp._uid ? next : x)))
                  }
                  onRemove={() => {
                    setComponents((prev) => prev.filter((x) => x._uid !== comp._uid))
                  }}
                />
              ))
            )}
          </div>
        </div>

        <DialogFooter className="pt-2 border-t">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" disabled={mutation.isPending} onClick={handleSubmit}>
            {mutation.isPending ? "保存中..." : "保存明细配置"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ArrivalLineComponentRow({
  comp,
  candidates,
  componentRevMap,
  loading,
  disabled,
  onChange,
  onRemove,
}: {
  comp: EditableArrivalComponent
  candidates: CompatibleComponentOptionDTO[]
  componentRevMap: Map<string, string>
  loading: boolean
  disabled: boolean
  onChange: (next: EditableArrivalComponent) => void
  onRemove: () => void
}) {
  const selectedOutsideFilter = comp.part_model_revision_id &&
    !candidates.some((candidate) => candidate.part_model_revision_id === comp.part_model_revision_id)

  return (
    <div className="grid grid-cols-12 items-end gap-2 rounded-lg border p-3">
      <div className="col-span-12 space-y-1 sm:col-span-8">
        <Label className="text-[11px]">兼容组件版本 *</Label>
        <Select
          items={[
            {
              value: "__empty__",
              label: loading ? "加载兼容组件…" : `请选择兼容组件（${candidates.length}）`,
            },
            ...(selectedOutsideFilter
              ? [
                  {
                    value: comp.part_model_revision_id,
                    label: `${componentRevMap.get(comp.part_model_revision_id) ?? comp.part_model_revision_id}（当前选择）`,
                  },
                ]
              : []),
            ...candidates.map((candidate) => ({
              value: candidate.part_model_revision_id,
              label: formatCompatibleComponentLabel(candidate),
            })),
          ]}
          disabled={disabled}
          value={comp.part_model_revision_id === "" ? "__empty__" : comp.part_model_revision_id}
          onValueChange={(next) =>
            onChange({ ...comp, part_model_revision_id: !next || next === "__empty__" ? "" : next })
          }
        >
          <SelectTrigger aria-label="兼容组件版本" className="w-full">
            <SelectValue placeholder={loading ? "加载兼容组件…" : `请选择兼容组件（${candidates.length}）`} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__empty__">
              {loading ? "加载兼容组件…" : `请选择兼容组件（${candidates.length}）`}
            </SelectItem>
            {selectedOutsideFilter && (
              <SelectItem value={comp.part_model_revision_id} disabled>
                {componentRevMap.get(comp.part_model_revision_id) ?? comp.part_model_revision_id}（当前选择）
              </SelectItem>
            )}
            {candidates.map((candidate) => (
              <SelectItem key={candidate.part_model_revision_id} value={candidate.part_model_revision_id}>
                {formatCompatibleComponentLabel(candidate)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="col-span-6 space-y-1 sm:col-span-2">
        <Label className="text-[11px]">每台数量 *</Label>
        <Input
          type="number"
          min={1}
          max={512}
          value={comp.quantity}
          onChange={(e) => onChange({ ...comp, quantity: Math.max(1, Math.trunc(Number(e.target.value) || 1)) })}
        />
      </div>
      <div className="col-span-6 flex items-center justify-between gap-2 sm:col-span-2">
        <label className="flex items-center gap-1.5 text-xs">
          <Checkbox checked={comp.required} onCheckedChange={(checked) =>
            onChange({ ...comp, required: Boolean(checked) })
          } />
          必配
        </label>
        <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={onRemove} aria-label="删除组件项">
          <Trash2 className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}
