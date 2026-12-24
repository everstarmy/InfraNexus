import { SerialScanInput } from "@/components/receiving/serial-scan-input"
import { useIsMobile } from "@/hooks/use-mobile"
import { useDraftSwitch } from "@/components/receiving/use-draft-switch"
import { useEffect, useMemo, useRef, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeft, Ban, History, Info, Plus, Save, Trash2 } from "lucide-react"
import { useConfirm } from "@/components/common/confirm-dialog"
import { PageHeader } from "@/components/common/page-header"
import { AssetLocationPicker } from "@/components/receiving/asset-location-picker"
import { ReasonPromptDialog } from "@/components/receiving/reason-dialog"
import {
  AssetStatusBadge,
  hasAllowedAction,
  useReceivingMetadata,
} from "@/components/receiving/receiving-meta"
import { ReceivingHistorySheet } from "@/components/receiving/receiving-history-sheet"
import { VersionConflictAlert, type VersionConflictState } from "@/components/receiving/version-conflict-alert"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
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
import { getErrorMessage, getReceivingError, isVersionConflict, type ReceiptIssueDTO } from "@/lib/api-error"
import { fetchAllPages } from "@/lib/fetch-all-pages"
import { formatDateTime } from "@/lib/format"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import { cn } from "@/lib/utils"
import { listAllOrderLines, arrivalOrdersService } from "@/services/arrival-orders"
import { receiptsService, type InspectionResult, type ReceiptItemDTO } from "@/services/receipts"
import { createIdempotencyKey, toLocationInput, type AssetLocationInput } from "@/services/receiving-metadata"
import { listPublishedComponentRevisions, listPublishedDeviceRevisions } from "@/services/receiving-models"
import { useAuth } from "@/stores/auth-context"
import { BatchInspectionDialog, InspectionFields } from "./components/batch-inspection-dialog"
import { ReceiptComponentsPanel } from "./components/receipt-components-panel"
import { ReceiptPhotosPanel } from "./components/receipt-photos-panel"
import { ReceiptPreviewPanel } from "./components/receipt-preview-panel"
import { ReceiptResultView } from "./components/receipt-result-view"
import { compareReceiptConfiguration } from "./configuration-comparison"

function toLocalDateTimeInput(iso?: string | null): string {
  const date = iso ? new Date(iso) : new Date()
  if (!Number.isFinite(date.getTime())) return ""
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export default function ReceiptDetailPage() {
  const { id = "" } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const { can } = useAuth()

  const canRead = can("receipts:read")
  const canUpdate = can("receipts:update")
  const canEvidence = can("receipts:evidence")
  const canComplete = can("receipts:complete")
  const canCancel = can("receipts:cancel")
  const canHistory = can("receipts:history")

  const metadataQuery = useReceivingMetadata(canRead)

  const receiptQuery = useQuery({
    queryKey: queryKeys.receipt(id),
    queryFn: ({ signal }) => receiptsService.get(id, signal),
    enabled: canRead && Boolean(id),
  })

  const itemsQuery = useQuery({
    queryKey: queryKeys.receiptItems(id, { page: 1, page_size: 100 }),
    queryFn: ({ signal }) => receiptsService.listItems(id, { page: 1, page_size: 100 }, signal),
    enabled: canRead && Boolean(id),
  })

  const receipt = receiptQuery.data?.data
  const rawItems = itemsQuery.data?.data.items
  const items = useMemo(
    () => (rawItems ? [...rawItems].sort((a, b) => a.created_at.localeCompare(b.created_at)) : []),
    [rawItems],
  )

  const orderQuery = useQuery({
    queryKey: queryKeys.arrivalOrder(receipt?.purchase_batch_id ?? ""),
    queryFn: ({ signal }) => arrivalOrdersService.get(receipt!.purchase_batch_id, signal),
    enabled: canRead && can("arrival-orders:read") && Boolean(receipt?.purchase_batch_id),
  })

  const linesQuery = useQuery({
    queryKey: [...queryKeys.arrivalOrderLines(receipt?.purchase_batch_id ?? ""), "all"],
    queryFn: ({ signal }) => listAllOrderLines(receipt!.purchase_batch_id, signal),
    enabled: canRead && can("arrival-orders:read") && Boolean(receipt?.purchase_batch_id),
  })

  const deviceRevQuery = useQuery({
    queryKey: queryKeys.publishedDeviceRevisions,
    queryFn: ({ signal }) => listPublishedDeviceRevisions(signal),
    enabled: canRead && can("model-management:device-models:read"),
    staleTime: 60 * 1000,
  })
  const componentRevQuery = useQuery({
    queryKey: queryKeys.publishedComponentRevisions,
    queryFn: ({ signal }) => listPublishedComponentRevisions(signal),
    enabled: canRead && can("model-management:component-models:read"),
    staleTime: 60 * 1000,
  })

  const deviceRevMeta = useMemo(() => {
    const m = new Map<string, { label: string; category?: string }>()
    for (const opt of deviceRevQuery.data ?? []) {
      m.set(opt.revision.id, { label: opt.label, category: opt.model.category })
    }
    return m
  }, [deviceRevQuery.data])

  const deviceRevMap = useMemo(() => {
    const m = new Map<string, string>()
    for (const opt of deviceRevQuery.data ?? []) m.set(opt.revision.id, opt.label)
    return m
  }, [deviceRevQuery.data])

  const componentRevMap = useMemo(() => {
    const m = new Map<string, string>()
    for (const opt of componentRevQuery.data ?? []) m.set(opt.revision.id, opt.label)
    return m
  }, [componentRevQuery.data])

  const lines = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of items) {
      if (item.inspection_result !== "reject") {
        counts.set(item.purchase_line_id, (counts.get(item.purchase_line_id) ?? 0) + 1)
      }
    }
    return (linesQuery.data?.data.items ?? []).map(line => {
      const reserved = counts.get(line.id) ?? 0
      return { ...line, reserved, available: Math.max(0, line.remaining_quantity - reserved) }
    })
  }, [linesQuery.data, items])
  const lineMap = useMemo(() => {
    const m = new Map(lines.map((l) => [l.id, l]))
    return m
  }, [lines])

  const [selectedItemId, setSelectedItemId] = useState<string | null>(null)
  const pendingSelectItemIdRef = useRef<string | null>(null)
  const mobile = useIsMobile()
  const [listExpanded, setListExpanded] = useState(false)
  const [showPreview, setShowPreview] = useState(false)
  const editorRef = useRef<HTMLDivElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const [batchOpen, setBatchOpen] = useState(false)
  const [lastSavedId, setLastSavedId] = useState<string | null>(null)
  const [editingComponent, setEditingComponent] = useState<string | null>(null)
  const [addItemOpen, setAddItemOpen] = useState(false)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [conflict, setConflict] = useState<VersionConflictState | null>(null)
  const [focusedIssue, setFocusedIssue] = useState<{
    itemId?: string | null
    componentId?: string | null
    field?: string | null
  } | null>(null)

  const [itemForm, setItemForm] = useState({
    inspector_name: "",
    inspection_note: "",
    serial_number: "",
    inspection_result: "pending" as InspectionResult,
    inspected_at_local: toLocalDateTimeInput(),
    location: null as AssetLocationInput | null,
    difference_reason: "",
    reject_reason: "",
    configuration_confirmed: false,
  })
  const [itemDirty, setItemDirty] = useState(false)
  const [photoBusy, setPhotoBusy] = useState(false)

  useEffect(() => {
    const pendingId = pendingSelectItemIdRef.current
    if (pendingId) {
      if (items.some((x) => x.id === pendingId)) {
        pendingSelectItemIdRef.current = null
        return
      }
      if (itemsQuery.isFetching) return
      pendingSelectItemIdRef.current = null
    }
    if (items.length === 0) {
      setSelectedItemId(null)
      return
    }
    if (!selectedItemId || !items.some((x) => x.id === selectedItemId)) {
      setSelectedItemId(items[0].id)
      setItemDirty(false)
    }
  }, [items, itemsQuery.isFetching, selectedItemId])

  const itemLabels = useMemo(() => {
    const map = new Map<string, string>()
    items.forEach((item, idx) => {
      map.set(item.id, `#${idx + 1} · ${item.serial_number || "待填SN"}`)
    })
    return map
  }, [items])

  const selectedItem = useMemo(
    () => items.find((x) => x.id === selectedItemId) ?? null,
    [items, selectedItemId],
  )

  useEffect(() => {
    if (selectedItem && !itemDirty) {
      setItemForm({
        inspector_name: selectedItem.inspector_name ?? "",
        inspection_note: selectedItem.inspection_note ?? "",
        serial_number: selectedItem.serial_number ?? "",
        inspection_result: selectedItem.inspection_result,
        inspected_at_local: toLocalDateTimeInput(selectedItem.inspected_at),
        location: toLocationInput(selectedItem.location),
        difference_reason: selectedItem.difference_reason ?? "",
        reject_reason: selectedItem.reject_reason ?? "",
        configuration_confirmed: selectedItem.configuration_confirmed,
      })
    }
  }, [selectedItem, itemDirty])

  const selectedItemAllComponentsQuery = useQuery({
    queryKey: ["receiving", "receipts", "item-diff-check", id, selectedItemId],
    queryFn: ({ signal }) => fetchAllPages((page) =>
      receiptsService.listComponents(id, selectedItemId!, { page, page_size: 100 }, signal),
    ),
    enabled: canRead && Boolean(id && selectedItemId),
  })

  const photoQuery = useQuery({
    queryKey: queryKeys.receiptItemPhotos(id, selectedItemId ?? ""),
    queryFn: ({ signal }) => receiptsService.listPhotos(id, selectedItemId!, { page: 1, page_size: 50 }, signal),
    enabled: canRead && receipt?.state === "draft" && Boolean(selectedItemId),
  })

  const expectedComponents = selectedItem && lineMap.get(selectedItem.purchase_line_id)?.expected_components
  const receivedComponents = selectedItemAllComponentsQuery.data
  const configComparison = useMemo(() => {
    if (!expectedComponents || !receivedComponents) return null
    return compareReceiptConfiguration(expectedComponents, receivedComponents)
  }, [expectedComponents, receivedComponents])

  const refreshReceipt = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.receipt(id) }),
      queryClient.invalidateQueries({ queryKey: ["receiving", "receipts", "items", id] }),
      queryClient.invalidateQueries({ queryKey: ["receiving", "receipts", "components", id] }),
      queryClient.invalidateQueries({ queryKey: ["receiving", "receipts", "photos", id] }),
      queryClient.invalidateQueries({ queryKey: ["receiving", "receipts", "item-diff-check", id] }),
      queryClient.invalidateQueries({ queryKey: queryKeys.arrivalOrdersAll }),
    ])
  }

  const applyReceiptVersion = (version: number) => {
    queryClient.setQueryData<typeof receiptQuery.data>(queryKeys.receipt(id), current =>
      current && version > current.data.version
        ? { ...current, data: { ...current.data, version } }
        : current,
    )
  }

  const handleVersionConflict = (err: unknown, summary?: string) => {
    const info = getReceivingError(err)
    setConflict({
      message: getErrorMessage(err, "验收单已被其他操作更新"),
      currentVersion: info?.current_version,
      localSummary: summary ?? (itemDirty ? `已保留当前台次编辑内容（SN: ${itemForm.serial_number || "未填"}）` : undefined),
    })
  }

  const saveItemMutation = useMutation({
    mutationFn: () => {
      if (!receipt || !selectedItem) throw new Error("missing item")
      const inspectedIso = itemForm.inspected_at_local
        ? new Date(itemForm.inspected_at_local).toISOString()
        : new Date().toISOString()
      return receiptsService.updateItem(receipt.id, selectedItem.id, receipt.version, {
        inspector_name: itemForm.inspector_name.trim(),
        inspection_note: itemForm.inspection_note.trim(),
        serial_number: itemForm.serial_number.trim() || null,
        location: itemForm.location,
        inspection_result: itemForm.inspection_result,
        inspected_at: inspectedIso,
        difference_reason: itemForm.difference_reason.trim() || null,
        reject_reason: itemForm.reject_reason.trim() || null,
        configuration_confirmed: itemForm.configuration_confirmed,
      })
    },
    onSuccess: async (response) => {
      setLastSavedId(response.data.item.id)
      applyReceiptVersion(response.data.receipt_version)
      await refreshReceipt()
      setItemDirty(false)
      setConflict(null)
      notify.success("当前设备验收明细已保存")
    },
    onError: (err) => {
      if (isVersionConflict(err)) {
        handleVersionConflict(err)
        return
      }
      notify.error(getErrorMessage(err, "保存设备验收信息失败"))
    },
  })

  const deleteItemMutation = useMutation({
    mutationFn: (item: ReceiptItemDTO) => receiptsService.deleteItem(receipt!.id, item.id, receipt!.version),
    onSuccess: async (_, deleted) => {
      notify.success("设备台次已从本批草稿移除")
      if (deleted.id === selectedItemId) setItemDirty(false)
      setConflict(null)
      await refreshReceipt()
    },
    onError: (err) => {
      if (isVersionConflict(err)) {
        handleVersionConflict(err)
        return
      }
      notify.error(getErrorMessage(err, "移除设备台次失败"))
    },
  })

  const cancelReceiptMutation = useMutation({
    mutationFn: (reason: string) =>
      receiptsService.cancel(receipt!.id, receipt!.version, reason, createIdempotencyKey("rcpt-cancel")),
    onSuccess: async () => {
      notify.success("验收单已取消")
      setCancelOpen(false)
      setConflict(null)
      await refreshReceipt()
    },
    onError: (err) => {
      setCancelOpen(false)
      if (isVersionConflict(err)) {
        handleVersionConflict(err)
        return
      }
      notify.error(getErrorMessage(err, "取消验收单失败"))
    },
  })

  const itemBusy = saveItemMutation.isPending || photoBusy
  const writingItem = itemBusy || Boolean(editingComponent)
  const allowEdit = hasAllowedAction(receipt?.allowed_actions, "update", canUpdate)
  const allowEvidence = hasAllowedAction(receipt?.allowed_actions, "evidence", canEvidence)
  const allowComplete = hasAllowedAction(receipt?.allowed_actions, "complete", canComplete)
  const allowCancel = hasAllowedAction(receipt?.allowed_actions, "cancel", canCancel)
  const maxDevices = metadataQuery.data?.data.limits.max_receipt_devices ?? 50

  const hasItemCapacity = itemsQuery.isSuccess && items.length < maxDevices
  const canAdd = hasItemCapacity && lines.some(line => line.available > 0)
  const releasedOnSave = Number(itemForm.inspection_result === "reject") - Number(selectedItem?.inspection_result === "reject")
  const canAddAfterSave = hasItemCapacity && lines.some(line => {
    const available = line.remaining_quantity - line.reserved
    return available + (line.id === selectedItem?.purchase_line_id ? releasedOnSave : 0) > 0
  })
  const listTitle = receipt?.state === "completed" ? "已验设备" : receipt?.state === "draft" ? "待验设备" : "已登记设备"
  const pendingItems = items.filter(item => item.inspection_result === "pending")
  const nextPending = pendingItems.find(item => item.id !== selectedItemId)
  const previous = items.find(item => item.id === lastSavedId && item.id !== selectedItemId && item.inspection_result !== "reject")
  const canReuse = previous && itemForm.inspection_result !== "reject" && (
    (!itemForm.location && previous.location) ||
    (!itemForm.inspector_name.trim() && previous.inspector_name) ||
    (!itemForm.inspection_note.trim() && previous.inspection_note)
  )

  const missingFields: { field: string; label: string }[] = []
  if (itemForm.inspection_result === "pending") missingFields.push({ field: "inspection_result", label: "验收判定" })
  if (!itemForm.serial_number.trim()) missingFields.push({ field: "serial_number", label: "设备序列号" })
  const inspectedAt = new Date(itemForm.inspected_at_local).getTime()
  if (!Number.isFinite(inspectedAt) || inspectedAt > Date.now()) missingFields.push({ field: "inspected_at", label: "有效核验时间" })
  if (itemForm.inspection_result === "reject") {
    if (!itemForm.reject_reason.trim()) missingFields.push({ field: "reject_reason", label: "拒收原因" })
  } else if (itemForm.inspection_result === "pass") {
    if (!itemForm.location?.warehouse_id) missingFields.push({ field: "location", label: "入库库房" })
    if (!itemForm.configuration_confirmed) missingFields.push({ field: "configuration_confirmed", label: "配置确认" })
    if (configComparison?.hasDiff && !itemForm.difference_reason.trim()) missingFields.push({ field: "difference_reason", label: "配置差异原因" })
  }
  if (photoQuery.data?.data.total === 0) missingFields.push({ field: "photos", label: "现场照片" })

  const checkingConfiguration = itemForm.inspection_result === "pass" && can("arrival-orders:read") && !configComparison &&
    (linesQuery.isLoading || linesQuery.isError || selectedItemAllComponentsQuery.isLoading || selectedItemAllComponentsQuery.isError)
  const progressLabel = missingFields.length ? "本台待完成"
    : photoQuery.isError || (checkingConfiguration && (linesQuery.isError || selectedItemAllComponentsQuery.isError)) ? "本台资料读取失败"
    : !photoQuery.data || checkingConfiguration ? "正在核对本台资料" : "本台必填信息已齐"
  const continueLabel = nextPending || canAddAfterSave ? "保存并验下一台" : allowComplete ? "保存并进入预检" : "保存本台"

  function locateField(field: string) {
    handleLocateIssue({ item_id: selectedItemId, field, reason: "LOCAL_CHECK", message: "" })
  }

  function returnToItem() {
    setShowPreview(false)
    requestAnimationFrame(() => editorRef.current?.scrollIntoView({ block: "start" }))
  }

  function openPreview() {
    setShowPreview(true)
    requestAnimationFrame(() => previewRef.current?.scrollIntoView({ block: "start" }))
  }

  async function saveAndContinue() {
    if (missingFields.length) {
      notify.warning(`请先完成本台的${missingFields[0].label}`)
      locateField(missingFields[0].field)
      return
    }
    if (!photoQuery.data) {
      void photoQuery.refetch()
      notify.warning("正在核对现场照片，请稍后继续")
      return
    }
    if (checkingConfiguration) {
      if (linesQuery.isError) void linesQuery.refetch()
      if (selectedItemAllComponentsQuery.isError) void selectedItemAllComponentsQuery.refetch()
      notify.warning("正在核对计划配置，请稍后继续")
      return
    }
    if (itemDirty || !selectedItem?.inspected_at) {
      try {
        await saveItemMutation.mutateAsync()
      } catch {
        return
      }
    }
    if (nextPending) {
      setSelectedItemId(nextPending.id)
      setFocusedIssue(null)
      editorRef.current?.scrollIntoView({ block: "start" })
    } else if (canAddAfterSave) {
      setAddItemOpen(true)
    } else if (allowComplete) {
      openPreview()
    }
  }

  const draftSwitch = useDraftSwitch(itemDirty, saveItemMutation.isPending, async () => {
    try {
      await saveItemMutation.mutateAsync()
      return true
    } catch {
      return false
    }
  })

  const handleLocateIssue = (issue: ReceiptIssueDTO) => {
    if (editingComponent && issue.item_id && issue.item_id !== selectedItemId) {
      notify.warning("请先保存或撤销正在编辑的组件")
      return
    }
    const locate = () => {
      setShowPreview(false)
      if (issue.item_id && issue.item_id !== selectedItemId) {
        setSelectedItemId(issue.item_id)
        setItemDirty(false)
      }
      setFocusedIssue({ itemId: issue.item_id, componentId: issue.component_id, field: issue.field })
      setTimeout(() => {
        const targetId = issue.component_id
          ? `component-row-${issue.component_id}`
          : `field-${issue.field}`
        const el = document.getElementById(targetId)
        el?.scrollIntoView({ behavior: "smooth", block: "center" })
        const control = el?.matches("input,textarea,select,button") ? el : el?.querySelector('input:not([type="file"]):not([type="hidden"]), textarea, select, button:not([disabled]), [role="checkbox"]')
        if (control instanceof HTMLElement) control.focus({ preventScroll: true })
      }, 80)
    }
    if (issue.item_id && issue.item_id !== selectedItemId) draftSwitch.request(locate)
    else locate()
  }

  if (receiptQuery.isLoading) {
    return (
      <div className="flex h-60 items-center justify-center">
        <Spinner className="size-6 text-muted-foreground" />
      </div>
    )
  }

  return (
    <div className={cn("space-y-4", mobile && allowEdit && "pb-16")}>
      <PageHeader
        title={mobile && receipt?.state === "draft" ? "到货验收" : receipt ? `验收单 ${receipt.number}` : "验收工作台"}
        description={
          mobile && receipt?.state === "draft" ? `本批 ${items.length} 台 · ${receipt.component_count} 件组件` : receipt
            ? `关联采购订单：${orderQuery.data?.data.number ?? receipt.purchase_batch_id} · 单据版本 v${receipt.version} · 共 ${receipt.device_count} 台设备 / ${receipt.component_count} 件组件`
            : ""
        }
        badge={receipt ? <AssetStatusBadge state={receipt.state} /> : undefined}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => navigate("/receipts")}>
              <ArrowLeft className="mr-1.5 size-4" />
              返回列表
            </Button>
            {orderQuery.data?.data && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => navigate(`/arrival-orders/${orderQuery.data!.data.id}`)}
              >
                查看关联采购订单
              </Button>
            )}
            {canHistory && receipt && (
              <Button size="sm" variant="outline" onClick={() => setHistoryOpen(true)}>
                <History className="mr-1.5 size-4" />
                操作历史
              </Button>
            )}
            {allowCancel && (
              <Button size="sm" variant="outline" className="text-destructive" onClick={() => setCancelOpen(true)}>
                <Ban className="mr-1.5 size-4" />
                取消验收单
              </Button>
            )}
          </div>
        }
      />

      {draftSwitch.dialog}
      <VersionConflictAlert
        conflict={conflict}
        onDismiss={() => setConflict(null)}
        onReload={async () => {
          await refreshReceipt()
          setConflict(null)
        }}
      />

      {receipt?.state === "completed" && (
        <ReceiptResultView
          receiptId={receipt.id}
          receiptItems={items}
          deviceRevMeta={deviceRevMeta}
        />
      )}

      {receipt?.state === "draft" && (
        <details open={!mobile} className="rounded-lg border bg-card">
          <summary className="cursor-pointer px-3 py-2 text-xs font-medium">核验规则</summary>
          <Alert className="border-0">
            <Info className="size-4" />
            <AlertTitle className="text-xs font-medium">序列号与配置核对规则提示</AlertTitle>
            <AlertDescription className="text-xs text-muted-foreground">
              1) 通过验收的设备<strong>必须录入设备序列号</strong>并上传至少 1 张现场照片；2) 组件序列号<strong>可暂时留空</strong>，预检仅提示待补，资产生成后可逐件补录；3) 实际组件与到货计划不一致时，请填写差异原因后再确认配置。
            </AlertDescription>
          </Alert>
        </details>
      )}

      {receipt && (
        <div className="grid grid-cols-12 gap-4 md:gap-6">
          <div className="col-span-12 space-y-4 lg:sticky lg:top-4 lg:self-start lg:col-span-4 2xl:col-span-3">
            <Card hidden={mobile && showPreview && allowEdit && receipt.state === "draft"}>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-sm font-semibold">
                      {mobile && selectedItem ? (
                        <button type="button" aria-expanded={listExpanded} onClick={() => setListExpanded(!listExpanded)}>
                          {listExpanded ? "收起" : "展开"}{listTitle}（{items.length} 台）
                        </button>
                      ) : `${listTitle}列表 (${items.length} / ${maxDevices})`}
                    </CardTitle>
                    <CardDescription className="text-xs">
                      {receipt.state === "draft" ? "按订单明细登记实物" : "选择设备查看核验记录"}
                    </CardDescription>
                  </div>
                  {allowEdit && (
                    <Button
                      size="sm"
                      disabled={!canAdd || writingItem}
                      onClick={() => draftSwitch.request(() => setAddItemOpen(true))}
                    >
                      <Plus className="mr-1 size-4" />
                      添加设备
                    </Button>
                  )}
                </div>
                {allowEdit && pendingItems.length > 0 && (
                  <Button size="sm" variant="outline" disabled={writingItem}
                    onClick={() => draftSwitch.request(() => {
                      setItemDirty(false)
                      setBatchOpen(true)
                    })}>
                    批量填写验收信息（{pendingItems.length} 台待验）
                  </Button>
                )}
              </CardHeader>
              <CardContent className={cn("space-y-2", mobile && selectedItem && !listExpanded && "hidden")}>
                {items.length === 0 ? (
                  <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
                    暂无验收台次，点击「添加设备」从采购订单明细预填配置。
                  </div>
                ) : (
                  items.map((item, idx) => {
                    const active = item.id === selectedItemId
                    const line = lineMap.get(item.purchase_line_id)
                    return (
                      <div
                        key={item.id}
                        className={cn(
                          "rounded-lg border p-3 transition-colors cursor-pointer space-y-1.5",
                          active ? "border-primary bg-primary/5" : "hover:bg-muted/40",
                        )}
                        onClick={() => {
                          if (active || writingItem) return
                          draftSwitch.request(() => {
                            setListExpanded(false)
                            setShowPreview(false)
                            setSelectedItemId(item.id)
                            setItemDirty(false)
                            setFocusedIssue(null)
                            setConflict(null)
                          })
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold">
                            #{idx + 1} · {item.serial_number || "未录设备 SN"}
                          </span>
                          <AssetStatusBadge state={item.inspection_result} />
                        </div>
                        <div className="text-[11px] text-muted-foreground truncate">
                          {deviceRevMap.get(item.device_model_revision_id) ?? item.device_model_revision_id}
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                          <span>
                            {line ? `明细 #${line.line_no} · 订单未收 ${line.remaining_quantity} 台` : "到货明细"}
                          </span>
                          {allowEdit && (
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={writingItem}
                              className="h-5 px-1.5 text-destructive"
                              onClick={(e) => {
                                e.stopPropagation()
                                confirm({
                                  title: `移除验收台次 #${idx + 1}`,
                                  description: "将同步删除该台次下的草稿组件与照片。",
                                  confirmText: "确认移除",
                                  tone: "destructive",
                                  onConfirm: () => deleteItemMutation.mutateAsync(item),
                                })
                              }}
                            >
                              <Trash2 className="size-3" />
                            </Button>
                          )}
                        </div>
                      </div>
                    )
                  })
                )}
              </CardContent>
            </Card>

            {receipt.state === "draft" && (
              <div ref={previewRef} hidden={mobile && allowEdit && !showPreview && Boolean(selectedItem)}>
                <ReceiptPreviewPanel
                  key={receipt.id}
                  receiptId={receipt.id}
                  receiptVersion={receipt.version}
                  canComplete={allowComplete}
                  hasUnsavedItemChanges={itemDirty || writingItem}
                  itemLabels={itemLabels}
                  onLocateIssue={handleLocateIssue}
                  mobileReview={mobile && showPreview && allowEdit && Boolean(selectedItem)}
                  onReturnToItem={returnToItem}
                  onCompleted={refreshReceipt}
                  onVersionConflict={(err) => handleVersionConflict(err)}
                  onQueryLatestState={refreshReceipt}
                />
              </div>
            )}
          </div>

          <div ref={editorRef} hidden={mobile && allowEdit && showPreview && receipt.state === "draft"} className="col-span-12 lg:col-span-8 2xl:col-span-9 space-y-4">
            {selectedItem ? (
              <>
                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <CardTitle className="text-base">
                          {mobile ? `第 ${items.indexOf(selectedItem) + 1} / ${items.length} 台 · ${selectedItem.serial_number || "待录 SN"}` : "单台核验信息"}
                        </CardTitle>
                        <CardDescription className="text-xs">
                          {deviceRevMap.get(selectedItem.device_model_revision_id) ?? selectedItem.device_model_revision_id}
                        </CardDescription>
                      </div>
                      {allowEdit && (
                        <div className="flex flex-wrap gap-2">
                          {previous && canReuse && (
                            <Button size="sm" variant="outline" disabled={writingItem}
                              title={`仅补齐空白的保管位置、验收人和备注，来源 ${itemLabels.get(previous.id)}`}
                              onClick={() => {
                                setItemForm(current => ({
                                  ...current,
                                  location: current.location ?? toLocationInput(previous.location),
                                  inspector_name: current.inspector_name.trim() ? current.inspector_name : previous.inspector_name ?? "",
                                  inspection_note: current.inspection_note.trim() ? current.inspection_note : previous.inspection_note ?? "",
                                }))
                                setItemDirty(true)
                                notify.success(`已从 ${itemLabels.get(previous.id)} 补齐空白项，请核对后保存`)
                              }}>沿用上一台</Button>
                          )}
                          <Button size="sm" variant="outline" disabled={writingItem} onClick={() => saveItemMutation.mutate()}>
                            <Save className="size-3.5" />
                            {saveItemMutation.isPending ? "保存中..." : "保存本台信息"}
                          </Button>
                          {!mobile && (nextPending || canAddAfterSave || allowComplete) && (
                            <Button size="sm" disabled={writingItem} onClick={() => void saveAndContinue()}>{continueLabel}</Button>
                          )}
                        </div>
                      )}
                    </div>
                    {allowEdit && (
                      <div aria-label="本台核验进度" className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
                        {editingComponent && (
                          <Button variant="outline" size="xs" onClick={() => document.getElementById(`component-row-${editingComponent}`)?.scrollIntoView({ block: "center" })}>
                            组件修改待保存
                          </Button>
                        )}
                        <span className="font-medium">{progressLabel}</span>
                        {missingFields.map(({ field, label }) => (
                          <Button key={field} size="xs" variant="outline" onClick={() => locateField(field)}>{label}</Button>
                        ))}
                      </div>
                    )}
                  </CardHeader>

                  <CardContent className="space-y-4">
                    <div className="grid grid-cols-12 gap-3">
                      <div className="col-span-12 sm:col-span-4 space-y-1.5">
                        <Label htmlFor="field-serial_number" className="text-xs">
                          设备序列号 (SN) *
                        </Label>
                        <SerialScanInput
                          key={selectedItem.id}
                          id="field-serial_number"
                          disabled={!allowEdit || saveItemMutation.isPending}
                          className={
                            focusedIssue?.field === "serial_number" && !focusedIssue.componentId
                              ? "border-destructive ring-2 ring-destructive/20"
                              : undefined
                          }
                          value={itemForm.serial_number}
                          placeholder="通过验收时必须填写"
                          onValueChange={(value) => {
                            setItemForm((p) => ({ ...p, serial_number: value }))
                            setItemDirty(true)
                          }}
                        />
                      </div>

                      <div className="col-span-6 sm:col-span-4 space-y-1.5">
                        <Label htmlFor="field-inspection_result" className="text-xs">
                          验收判定 *
                        </Label>
                        <Select
                          items={{
                            pending: "待检 (pending)",
                            pass: "验收通过 (pass)",
                            reject: "拒收 (reject)",
                          }}
                          disabled={!allowEdit || saveItemMutation.isPending}
                          value={itemForm.inspection_result}
                          onValueChange={(next) => {
                            if (!next) return
                            setItemForm((p) => ({
                              ...p,
                              inspection_result: next as InspectionResult,
                            }))
                            setItemDirty(true)
                          }}
                        >
                          <SelectTrigger id="field-inspection_result" className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="pending">待检 (pending)</SelectItem>
                            <SelectItem value="pass">验收通过 (pass)</SelectItem>
                            <SelectItem value="reject">拒收 (reject)</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="col-span-6 sm:col-span-4 space-y-1.5">
                        <Label htmlFor="field-inspected_at" className="text-xs">
                          现场核验时间 *
                        </Label>
                        <Input
                          id="field-inspected_at"
                          type="datetime-local"
                          disabled={!allowEdit || saveItemMutation.isPending}
                          value={itemForm.inspected_at_local}
                          onChange={(e) => {
                            setItemForm((p) => ({ ...p, inspected_at_local: e.target.value }))
                            setItemDirty(true)
                          }}
                        />
                      </div>
                    </div>

                    <div
                      id="field-location"
                      className={cn(
                        "space-y-1.5 rounded-lg border p-3",
                        focusedIssue?.field === "custody_location_id" || focusedIssue?.field === "location"
                          ? "border-destructive"
                          : "",
                      )}
                    >
                      <Label className="text-xs font-medium">入库保管位置（库房 / 库位）{itemForm.inspection_result !== "reject" && " *"}</Label>
                      <AssetLocationPicker
                        key={`loc-${selectedItem.id}`}
                        value={itemForm.location}
                        disabled={!allowEdit || saveItemMutation.isPending}
                        showLabels={false}
                        idPrefix="item-loc"
                        onChange={(loc) => {
                          setItemForm((p) => ({ ...p, location: loc }))
                          setItemDirty(true)
                        }}
                      />
                    </div>

                    <InspectionFields name={itemForm.inspector_name} note={itemForm.inspection_note}
                      disabled={!allowEdit || itemBusy}
                      onChange={change => {
                        setItemForm(current => ({ ...current, ...change }))
                        setItemDirty(true)
                      }} />

                    {configComparison && configComparison.rows.length > 0 && (
                      <div className="rounded-lg border bg-muted/20 p-3 space-y-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium">
                            计划与实收配置（计划 {configComparison.plannedTotal} 件 / 实收 {configComparison.receivedTotal} 件）
                          </span>
                          {configComparison.hasDiff ? (
                            <Badge variant="destructive" className="font-normal">
                              数量或安装状态有差异 · 须填写差异原因
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="font-normal text-success border-success/40">
                              与计划配置一致
                            </Badge>
                          )}
                        </div>
                        <div className="grid grid-cols-12 gap-2">
                          {configComparison.rows.map((row) => (
                            <div
                              key={row.revisionId}
                              className="col-span-12 sm:col-span-6 flex items-center justify-between rounded border bg-background px-2.5 py-1.5"
                            >
                              <span className="truncate pr-2">{componentRevMap.get(row.revisionId) ?? row.revisionId}</span>
                              <span className={cn("font-mono shrink-0", (row.planned !== row.installed || row.stored > 0) && "text-warning font-semibold")}>
                                计划 {row.planned} / 装机 {row.installed}{row.stored > 0 && ` / 散件 ${row.stored}`}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-12 gap-3">
                      <div className="col-span-12 sm:col-span-6 space-y-1.5">
                        <Label htmlFor="field-difference_reason" className="text-xs">
                          配置差异原因 {configComparison?.hasDiff && itemForm.inspection_result === "pass" ? "*" : "（有差异时必填）"}
                        </Label>
                        <Textarea
                          id="field-difference_reason"
                          rows={2}
                          disabled={!allowEdit || saveItemMutation.isPending}
                          className={focusedIssue?.field === "difference_reason" ? "border-destructive" : undefined}
                          value={itemForm.difference_reason}
                          placeholder="如 供应商分批补发，本批实装 8 根内存"
                          onChange={(e) => {
                            setItemForm((p) => ({ ...p, difference_reason: e.target.value }))
                            setItemDirty(true)
                          }}
                        />
                      </div>

                      <div className="col-span-12 sm:col-span-6 space-y-1.5">
                        <Label htmlFor="field-reject_reason" className="text-xs">
                          拒收原因 {itemForm.inspection_result === "reject" ? "*" : "（拒收时必填）"}
                        </Label>
                        <Textarea
                          id="field-reject_reason"
                          rows={2}
                          disabled={!allowEdit || saveItemMutation.isPending || itemForm.inspection_result !== "reject"}
                          className={focusedIssue?.field === "reject_reason" ? "border-destructive" : undefined}
                          value={itemForm.reject_reason}
                          placeholder="仅拒收时填写原因"
                          onChange={(e) => {
                            setItemForm((p) => ({ ...p, reject_reason: e.target.value }))
                            setItemDirty(true)
                          }}
                        />
                      </div>
                    </div>

                    <label
                      id="field-configuration_confirmed"
                      className={cn(
                        "flex items-center gap-2 rounded-lg border px-3 py-2.5 text-xs cursor-pointer",
                        focusedIssue?.field === "configuration_confirmed" ? "border-destructive bg-destructive/5" : "",
                      )}
                    >
                      <Checkbox
                        checked={itemForm.configuration_confirmed}
                        disabled={!allowEdit || saveItemMutation.isPending}
                        onCheckedChange={(checked) => {
                          setItemForm((p) => ({ ...p, configuration_confirmed: Boolean(checked) }))
                          setItemDirty(true)
                        }}
                      />
                      <span>
                        已逐件核对并确认当前设备实收组件配置（注意：增删改下方组件后需重新勾选并保存本台信息）
                      </span>
                    </label>
                  </CardContent>
                </Card>

                <ReceiptPhotosPanel
                  key={`photo-${selectedItem.id}`}
                  receiptId={receipt.id}
                  itemId={selectedItem.id}
                  receiptVersion={receipt.version}
                  canUpload={allowEvidence}
                  canDelete={allowEvidence}
                  writePending={writingItem}
                  onBusyChange={setPhotoBusy}
                  highlighted={focusedIssue?.field === "photos"}
                  onVersionUpdate={async version => {
                    applyReceiptVersion(version)
                    await refreshReceipt()
                  }}
                  onVersionConflict={(err) => handleVersionConflict(err)}
                />

                <ReceiptComponentsPanel
                  key={`comp-${selectedItem.id}`}
                  receiptId={receipt.id}
                  itemId={selectedItem.id}
                  receiptVersion={receipt.version}
                  totalReceiptComponents={receipt.component_count}
                  canEdit={allowEdit && !itemBusy}
                  editingId={editingComponent}
                  onEditingChange={setEditingComponent}
                  componentRevOptions={componentRevQuery.data ?? []}
                  componentRevLabelMap={componentRevMap}
                  highlightedComponentId={focusedIssue?.componentId}
                  highlightedField={focusedIssue?.field}
                  onVersionUpdate={async version => {
                    applyReceiptVersion(version)
                    setItemForm(current => ({ ...current, configuration_confirmed: false }))
                    await refreshReceipt()
                  }}
                  onVersionConflict={(err, summary) => handleVersionConflict(err, summary)}
                />
              </>
            ) : (
              <Card>
                <CardContent className="py-16 text-center text-xs text-muted-foreground">
                  请添加并选择一台设备开始核验。
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      )}

      {receipt && (
        <>
          {mobile && selectedItem && allowEdit && !showPreview && (
            <div data-receipt-mobile-actions className="fixed inset-x-0 bottom-0 z-10 flex justify-end gap-2 border-t bg-background px-3 pt-2 pb-[max(.5rem,env(safe-area-inset-bottom))]">
              {allowComplete && <Button variant="outline" disabled={writingItem} onClick={async () => {
                if (itemDirty) {
                  try { await saveItemMutation.mutateAsync() } catch { return }
                }
                openPreview()
              }}>整单预检</Button>}
              <Button disabled={writingItem} onClick={() => void saveAndContinue()}>
                {continueLabel}
              </Button>
            </div>
          )}
          {batchOpen && allowEdit && <BatchInspectionDialog
            receiptId={receipt.id}
            version={receipt.version}
            pending={pendingItems}
            labels={itemLabels}
            models={deviceRevMap}
            source={selectedItem}
            onClose={() => setBatchOpen(false)}
            onConflict={handleVersionConflict}
            onSaved={async version => {
              applyReceiptVersion(version)
              await refreshReceipt()
            }}
          />}
          {addItemOpen && <AddReceiptItemDialog
            preferredLineId={selectedItem?.purchase_line_id}
            onOpenChange={setAddItemOpen}
            receiptId={receipt.id}
            receiptVersion={receipt.version}
            lines={lines}
            deviceRevMap={deviceRevMap}
            onConflict={(err) => handleVersionConflict(err)}
            onAdded={async (newItemId) => {
              setShowPreview(false)
              setListExpanded(false)
              pendingSelectItemIdRef.current = newItemId
              setSelectedItemId(newItemId)
              setItemDirty(false)
              await refreshReceipt()
            }}
          />}

          <ReasonPromptDialog
            open={cancelOpen}
            onOpenChange={setCancelOpen}
            title={`取消验收单 ${receipt.number}`}
            description="取消后草稿数据不再参与收货累计，此操作不可撤销。"
            destructive
            pending={cancelReceiptMutation.isPending}
            onConfirm={(reason) => cancelReceiptMutation.mutateAsync(reason)}
          />

          <ReceivingHistorySheet
            open={historyOpen}
            onOpenChange={setHistoryOpen}
            title="验收单"
            recordLabel={receipt.number}
            recordId={receipt.id}
            queryKey={(page) => queryKeys.receiptHistory(receipt.id, page)}
            fetchHistory={(targetId, params, signal) => receiptsService.history(targetId, params, signal)}
          />
        </>
      )}
    </div>
  )
}

function AddReceiptItemDialog({
  preferredLineId,
  onOpenChange,
  receiptId,
  receiptVersion,
  lines,
  deviceRevMap,
  onConflict,
  onAdded,
}: {
  onOpenChange: (open: boolean) => void
  receiptId: string
  receiptVersion: number
  preferredLineId?: string
  lines: Array<{
    id: string
    line_no: number
    device_model_revision_id: string
    planned_quantity: number
    accepted_quantity: number
    remaining_quantity: number
    reserved: number
    available: number
  }>
  deviceRevMap: Map<string, string>
  onConflict: (err: unknown) => void
  onAdded: (newItemId: string) => Promise<void>
}) {
  const candidates = lines.filter(line => line.available > 0)
  const [chosenId, setLineId] = useState(preferredLineId ?? "")
  const lineId = candidates.find(line => line.id === chosenId)?.id ?? (candidates.length === 1 ? candidates[0].id : "")
  const [serialNumber, setSerialNumber] = useState("")
  const [idemKey] = useState(() => createIdempotencyKey("rcpt-item"))

  const mutation = useMutation({
    mutationFn: () =>
      receiptsService.createItem(
        receiptId,
        {
          expected_version: receiptVersion,
          purchase_line_id: lineId,
          serial_number: serialNumber.trim() || null,
          configuration_source: "order",
        },
        idemKey,
      ),
    onSuccess: async (res) => {
      notify.success("已按采购订单计划配置预填设备及组件明细")
      onOpenChange(false)
      await onAdded(res.data.item.id)
    },
    onError: (err) => {
      if (isVersionConflict(err)) {
        onOpenChange(false)
        onConflict(err)
        return
      }
      notify.error(getErrorMessage(err, "添加验收设备失败"))
    },
  })

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>添加待验设备</DialogTitle>
          <DialogDescription className="text-xs">
            选择采购订单明细行后，系统将按该行「每台计划配置」自动生成待核对的组件明细。
          </DialogDescription>
        </DialogHeader>
        <form
          className="min-w-0 space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (!lineId) {
              notify.warning("请选择采购订单明细行")
              return
            }
            mutation.mutate()
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="receipt-order-line" className="text-xs">采购订单明细行 *</Label>
            <Select
              items={[
                { value: "__empty__", label: "请选择明细行" },
                ...lines.map((l) => ({
                  value: l.id,
                  label: `行 #${l.line_no} · ${deviceRevMap.get(l.device_model_revision_id) ?? l.device_model_revision_id} · 订单未收 ${l.remaining_quantity} · 本批占用 ${l.reserved} · 可再录 ${l.available} 台`,
                })),
              ]}
              value={lineId === "" ? "__empty__" : lineId}
              onValueChange={(next) => setLineId(!next || next === "__empty__" ? "" : next)}
            >
              <SelectTrigger id="receipt-order-line" className="w-full">
                <SelectValue placeholder="请选择明细行" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__empty__">请选择明细行</SelectItem>
                {lines.map((l) => (
                  <SelectItem key={l.id} value={l.id} disabled={!l.available}>
                    行 #{l.line_no} · {deviceRevMap.get(l.device_model_revision_id) ?? l.device_model_revision_id} · 订单未收 {l.remaining_quantity} · 本批占用 {l.reserved} · 可再录 {l.available} 台
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs" htmlFor="receipt-new-sn">设备序列号（可先留空，稍后录入）</Label>
            <SerialScanInput
              value={serialNumber}
              id="receipt-new-sn"
              disabled={mutation.isPending}
              placeholder="扫描或输入设备机身序列号"
              onValueChange={(value) => setSerialNumber(value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" disabled={mutation.isPending || !lineId}>
              {mutation.isPending ? "预填中..." : "确定添加"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
