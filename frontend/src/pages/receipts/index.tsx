import { useEffect, useMemo, useState } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { format } from "date-fns"
import type { DateRange } from "react-day-picker"
import { Eye, History, Plus } from "lucide-react"
import { CopyableCode, formatCompactCode } from "@/components/common/copyable-code"
import {
  DataTable,
  DataTableCard,
  createActionsColumn,
  type ColumnDef,
} from "@/components/data-table"
import { AssetStatusBadge } from "@/components/receiving/receiving-meta"
import { ReceivingHistorySheet } from "@/components/receiving/receiving-history-sheet"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { getErrorMessage } from "@/lib/api-error"
import { formatDateTime } from "@/lib/format"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import { arrivalOrdersService } from "@/services/arrival-orders"
import { receiptsService, type ReceiptDTO, type ReceiptListParams } from "@/services/receipts"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import { useAuth } from "@/stores/auth-context"

export default function ReceiptsPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useAuth()

  const canRead = can("receipts:read")
  const canCreate = can("receipts:create")
  const canHistory = can("receipts:history")
  const canReadOrders = can("arrival-orders:read")

  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const [search, setSearch] = useState("")
  const [params, setParams] = useSearchParams()
  const state = params.get("state")
  const stateFilter = state === "draft" || state === "completed" || state === "canceled" ? state : "all"
  const [orderFilter, setOrderFilter] = useState("all")
  const [dateRange, setDateRange] = useState<DateRange | undefined>(undefined)

  const [createOpen, setCreateOpen] = useState(false)
  const [historyTarget, setHistoryTarget] = useState<ReceiptDTO | null>(null)

  const debouncedSearch = useDebouncedValue(search.trim(), 250)

  const ordersQuery = useQuery({
    queryKey: queryKeys.arrivalOrders({ page: 1, page_size: 100 }),
    queryFn: ({ signal }) => arrivalOrdersService.list({ page: 1, page_size: 100 }, signal),
    enabled: canRead && canReadOrders,
    staleTime: 30 * 1000,
  })

  const orderMap = useMemo(() => {
    const map = new Map<string, { number: string; name: string }>()
    for (const o of ordersQuery.data?.data.items ?? []) {
      map.set(o.id, { number: o.number, name: o.name })
    }
    return map
  }, [ordersQuery.data])

  const openOrders = useMemo(
    () => (ordersQuery.data?.data.items ?? []).filter((o) => o.state === "open"),
    [ordersQuery.data],
  )

  const createdFromDate = dateRange?.from ? format(dateRange.from, "yyyy-MM-dd") :""
  const createdToDate = dateRange?.to ? format(dateRange.to, "yyyy-MM-dd") :""

  const queryParams = useMemo(
    () => ({
      search: debouncedSearch || undefined,
      state: stateFilter === "all" ? undefined : stateFilter,
      purchase_batch_id: orderFilter === "all" ? undefined : orderFilter,
      created_from: createdFromDate ? `${createdFromDate}T00:00:00Z` : undefined,
      created_to: createdToDate ? `${createdToDate}T23:59:59Z` : undefined,
      page: pagination.pageIndex + 1,
      page_size: pagination.pageSize,
    } satisfies ReceiptListParams),
    [debouncedSearch, stateFilter, orderFilter, createdFromDate, createdToDate, pagination],
  )

  const listQuery = useQuery({
    queryKey: queryKeys.receipts(queryParams),
    queryFn: ({ signal }) => receiptsService.list(queryParams, signal),
    enabled: canRead,
  })

  const columns = useMemo<ColumnDef<ReceiptDTO>[]>(
    () => [
      {
        accessorKey: "number",
        header: "验收单号",
        cell: ({ row }) => (
          <CopyableCode
            value={row.original.number}
            to={`/receipts/${row.original.id}`}
          />
        ),
      },
      {
        id: "arrival_order",
        header: "关联采购订单",
        cell: ({ row }) => {
          const ord = orderMap.get(row.original.purchase_batch_id)
          return ord ? (
            <div className="min-w-0">
              <CopyableCode
                value={ord.number}
                to={`/arrival-orders/${row.original.purchase_batch_id}`}
                accent={false}
              />
              <div className="max-w-48 truncate text-[11px] text-muted-foreground">{ord.name}</div>
            </div>
          ) : (
            <CopyableCode value={row.original.purchase_batch_id} accent={false} />
          )
        },
      },
      {
        id: "counts",
        header: "设备与组件统计",
        cell: ({ row }) => {
          const r = row.original
          return (
            <div className="text-xs space-y-0.5">
              <div>
                设备 {r.device_count} 台（通过 {r.passed_count} / 拒收 {r.rejected_count}）
              </div>
              <div className="text-[11px] text-muted-foreground">实收组件 {r.component_count} 件</div>
            </div>
          )
        },
      },
      {
        accessorKey: "note",
        header: "备注",
        cell: ({ row }) => (
          <span className="block max-w-36 truncate text-xs text-muted-foreground">{row.original.note || "—"}</span>
        ),
      },
      {
        accessorKey: "state",
        header: "状态",
        cell: ({ row }) => <AssetStatusBadge state={row.original.state} />,
      },
      {
        accessorKey: "updated_at",
        header: "更新时间",
        cell: ({ row }) => (
          <span className="font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums">{formatDateTime(row.original.updated_at)}</span>
        ),
      },
      createActionsColumn<ReceiptDTO>({
        actions: (item) => [
          {
            key: "detail",
            label: item.state === "draft" ? "进入验收工作台" : "查看验收结果",
            icon: <Eye />,
            onSelect: () => navigate(`/receipts/${item.id}`),
          },
          {
            key: "history",
            label: "操作历史",
            icon: <History />,
            hidden: !canHistory,
            onSelect: () => setHistoryTarget(item),
          },
        ],
      }),
    ],
    [canHistory, navigate, orderMap],
  )

  return (
    <div className="table-workspace flex min-w-0 flex-col gap-2">
      <DataTableCard
        className="table-workspace-body"
        label="验收工作台"
        pageTitle="验收工作台"
        pageActions={
          canCreate && (
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="mr-1.5 size-4" />
              发起分批验收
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
          }}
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
          searchPlaceholder="搜索验收单号或备注..."
          externalDateRange={{
            title: "创建日期",
            value: dateRange,
            onChange: (next) => {
              setDateRange(next)
              setPagination((p) => ({ ...p, pageIndex: 0 }))
            },
          }}
          isFiltered={Boolean(
            search.trim() ||
              stateFilter !== "all" ||
              orderFilter !== "all" ||
              dateRange?.from ||
              dateRange?.to,
          )}
          onResetFilters={() => {
            setSearch("")
            setOrderFilter("all")
            setDateRange(undefined)
            setParams((prev) => {
              prev.delete("state")
              return prev
            })
            setPagination((p) => ({ ...p, pageIndex: 0 }))
          }}
          onRefresh={() => void listQuery.refetch()}
          isRefreshing={listQuery.isFetching}
          searchTrailing={
            <>
              <Select
                items={[
                  { value: "all", label: "全部状态" },
                  { value: "draft", label: "草稿" },
                  { value: "completed", label: "已完成" },
                  { value: "canceled", label: "已取消" },
                ]}
                value={stateFilter}
                onValueChange={(next) => {
                  if (!next) return
                  setParams((prev) => {
                    if (next === "all") prev.delete("state")
                    else prev.set("state", next)
                    return prev
                  })
                  setPagination((p) => ({ ...p, pageIndex: 0 }))
                }}
              >
                <SelectTrigger aria-label="按验收单状态筛选" className="min-w-24">
                  <SelectValue placeholder="全部状态" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部状态</SelectItem>
                  <SelectItem value="draft">草稿</SelectItem>
                  <SelectItem value="completed">已完成</SelectItem>
                  <SelectItem value="canceled">已取消</SelectItem>
                </SelectContent>
              </Select>

              {canReadOrders && (
                <Select
                  items={[
                    { value: "all", label: "全部采购订单" },
                    ...(ordersQuery.data?.data.items ?? []).map((o) => ({
                      value: o.id,
                      label: `${formatCompactCode(o.number)} · ${o.name}`,
                    })),
                  ]}
                  value={orderFilter}
                  onValueChange={(next) => {
                    if (!next) return
                    setOrderFilter(next)
                    setPagination((p) => ({ ...p, pageIndex: 0 }))
                  }}
                >
                  <SelectTrigger aria-label="按关联采购订单筛选" className="max-w-52">
                    <SelectValue placeholder="全部采购订单" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">全部采购订单</SelectItem>
                    {(ordersQuery.data?.data.items ?? []).map((o) => (
                      <SelectItem key={o.id} value={o.id}>
                        {formatCompactCode(o.number)} · {o.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </>
          }
        />
      </DataTableCard>

      <ReceiptCreateDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        openOrders={openOrders}
        onCreated={(rec) => {
          queryClient.invalidateQueries({ queryKey: queryKeys.receiptsAll })
          navigate(`/receipts/${rec.id}`)
        }}
      />

      <ReceivingHistorySheet
        open={Boolean(historyTarget)}
        onOpenChange={(open) => !open && setHistoryTarget(null)}
        title="验收单"
        recordLabel={historyTarget?.number}
        recordId={historyTarget?.id}
        queryKey={(page) => queryKeys.receiptHistory(historyTarget?.id ?? "", page)}
        fetchHistory={(id, params, signal) => receiptsService.history(id, params, signal)}
      />
    </div>
  )
}

function ReceiptCreateDialog({
  open,
  onOpenChange,
  openOrders,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  openOrders: Array<{ id: string; number: string; name: string; remaining_quantity: number }>
  onCreated: (rec: ReceiptDTO) => void
}) {
  const [orderId, setOrderId] = useState("")
  const [note, setNote] = useState("")
  const [idemKey, setIdemKey] = useState(() => createIdempotencyKey("rcpt"))

  useEffect(() => {
    if (!open) return
    setOrderId(openOrders[0]?.id ?? "")
    setNote("")
    setIdemKey(createIdempotencyKey("rcpt"))
  }, [open, openOrders])

  const mutation = useMutation({
    mutationFn: () => receiptsService.create(orderId, note.trim(), idemKey),
    onSuccess: (res) => {
      notify.success(`验收单 ${res.data.number} 已创建`)
      onOpenChange(false)
      onCreated(res.data)
    },
    onError: (err) => notify.error(getErrorMessage(err, "创建验收单失败")),
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>发起分批验收</DialogTitle>
          {openOrders.length === 0 && (
            <DialogDescription className="text-xs">
              当前没有处于收货中的采购订单
            </DialogDescription>
          )}
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            if (!orderId) {
              notify.warning("请选择开放收货中的采购订单")
              return
            }
            mutation.mutate()
          }}
        >
          <div className="space-y-1.5">
            <Label className="text-xs">收货中的采购订单 *</Label>
            <Select
              items={[
                { value: "__empty__", label: "请选择采购订单" },
                ...openOrders.map((o) => ({
                  value: o.id,
                  label: `${formatCompactCode(o.number)} · ${o.name}（待收 ${o.remaining_quantity} 台）`,
                })),
              ]}
              value={orderId === "" ? "__empty__" : orderId}
              onValueChange={(next) => setOrderId(!next || next === "__empty__" ? "" : next)}
            >
              <SelectTrigger aria-label="收货中的采购订单" className="w-full">
                <SelectValue placeholder="请选择采购订单" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__empty__">请选择采购订单</SelectItem>
                {openOrders.map((o) => (
                  <SelectItem key={o.id} value={o.id}>
                    {formatCompactCode(o.number)} · {o.name}（待收 {o.remaining_quantity} 台）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">本批验收备注</Label>
            <Textarea
              rows={2}
              value={note}
              placeholder="如 第一批机柜到货 2 台"
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" disabled={mutation.isPending}>
              {mutation.isPending ? "创建中..." : "创建并进入工作台"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
