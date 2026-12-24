import { useMemo, useState } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { Eye, History } from "lucide-react"
import {
  DataTable,
  DataTableCard,
  createActionsColumn,
  type ColumnDef,
} from "@/components/data-table"
import { StorageLocationCascader } from "@/components/common/location-cascader"
import { AssetStatusBadge } from "@/components/receiving/receiving-meta"
import { ReceivingHistorySheet } from "@/components/receiving/receiving-history-sheet"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { formatDateTime } from "@/lib/format"
import { queryKeys } from "@/lib/query-keys"
import { assetsService, type AssetComponentListParams, type AssetPartDetailDTO } from "@/services/assets"
import { formatDeviceHeadline } from "@/pages/work-orders/device-identity"
import { SerialEntryDialog } from "./serial-entry-dialog"
import { DiskRepairReport } from "./disk-repair-report"
import { DiskStockPolicies } from "./disk-stock-policies"
import { DeviceRepairs } from "./device-repairs"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
type PlacementKind = AssetPartDetailDTO["placement"]["kind"]
import { componentModelsService } from "@/services/receiving-models"
import { useAuth } from "@/stores/auth-context"

export default function ComponentAssetsPage() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { can } = useAuth()

  const canRead = can("assets:components:read")
  const canHistory = can("assets:components:history")
  const canReadDevices = can("assets:devices:read")

  const receiptId = searchParams.get("source_receipt_id") || undefined
  const deviceParams = { source_receipt_id: receiptId, page_size: 100 }
  const receiptDevices = useQuery({
    queryKey: queryKeys.assetDevices(deviceParams),
    queryFn: ({ signal }) => assetsService.listDevices(deviceParams, signal),
    enabled: Boolean(receiptId) && canReadDevices,
  })
  const deviceNames = useMemo(() => new Map(receiptDevices.data?.data.items.map(d =>
    [d.id, formatDeviceHeadline(d, d.asset_code)]
  )), [receiptDevices.data])
  const listSearch = searchParams.toString()
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const [search, setSearch] = useState("")
  const [partModelFilter, setPartModelFilter] = useState("all")
  const [warehouseFilter, setWarehouseFilter] = useState("all")
  function showPolicies(open: boolean) {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous)
      if (open) next.set("stockPolicies", "all")
      else next.delete("stockPolicies")
      return next
    }, {replace: true})
  }
  const [reportOpen,setReportOpen]=useState(false)
  const showReplenishments = searchParams.get("replenishments") === "1"
  function setShowReplenishments(open: boolean) {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous)
      if (open) next.set("replenishments", "1")
      else next.delete("replenishments")
      return next
    }, { replace: true })
  }
  const [placementFilter, setPlacementFilter] = useState<"all" | PlacementKind>("all")
  const serialParam = searchParams.get("serial_status")
  const serialStatusFilter = serialParam === "missing" || serialParam === "present" ? serialParam : "all"
  const [sourceInput, setSourceDeviceId] = useState(searchParams.get("source_device_id") ?? "")
  const sourceDeviceId = receiptId ? searchParams.get("source_device_id") ?? "" : sourceInput
  const [currentDeviceId, setCurrentDeviceId] = useState(searchParams.get("current_device_id") ?? "")
  const [serialEntry, setSerialEntry] = useState<{ filters: AssetComponentListParams; deviceId: string; deviceName: string } | null>(null)
  const [historyTarget, setHistoryTarget] = useState<AssetPartDetailDTO | null>(null)

  const debouncedSearch = useDebouncedValue(search.trim(), 250)
  const debouncedSourceInput = useDebouncedValue(sourceInput.trim(), 250)
  const sourceFilter = receiptId ? sourceDeviceId : debouncedSourceInput
  const debouncedCurrentDevice = useDebouncedValue(currentDeviceId.trim(), 250)

  const componentModelsQuery = useQuery({
    queryKey: queryKeys.componentModels({ page: 1, page_size: 100 }),
    queryFn: ({ signal }) => componentModelsService.list({ page: 1, page_size: 100 }, signal),
    enabled: canRead && can("model-management:component-models:read"),
    staleTime: 60 * 1000,
  })

  const queryParams = useMemo(
    () => ({
      source_receipt_id: receiptId,
      search: debouncedSearch || undefined,
      part_model_id: partModelFilter === "all" ? undefined : partModelFilter,
      source_device_id: sourceFilter || undefined,
      current_device_id: debouncedCurrentDevice || undefined,
      warehouse_id: warehouseFilter === "all" ? undefined : warehouseFilter,
      placement_kind: placementFilter === "all" ? undefined : placementFilter,
      serial_status: serialStatusFilter === "all" ? undefined : serialStatusFilter,
      page: pagination.pageIndex + 1,
      page_size: pagination.pageSize,
    } satisfies AssetComponentListParams),
    [
      receiptId,
      debouncedSearch,
      partModelFilter,
      sourceFilter,
      debouncedCurrentDevice,
      warehouseFilter,
      placementFilter,
      serialStatusFilter,
      pagination,
    ],
  )

  const listQuery = useQuery({
    queryKey: queryKeys.assetComponents(queryParams),
    queryFn: ({ signal }) => assetsService.listComponents(queryParams, signal),
    enabled: canRead,
  })

  const columns = useMemo<ColumnDef<AssetPartDetailDTO>[]>(
    () => [
      {
        accessorKey: "internal_code",
        header: "组件编码 / 序列号",
        cell: ({ row }) => {
          const item = row.original
          return (
            <div className="min-w-0 space-y-0.5">
              <button
                type="button"
                className="font-mono text-xs font-semibold text-primary hover:underline block"
                onClick={() => navigate(`/assets/components/${item.id}${listSearch ? "?" + listSearch : ""}`)}
              >
                {item.internal_code}
              </button>
              {item.serial_number ? (
                <div className="font-mono text-[11px] text-foreground">SN: {item.serial_number}</div>
              ) : (
                <Badge variant="outline" className="text-[10px] text-warning border-warning/40">
                  待补序列号
                </Badge>
              )}
            </div>
          )
        },
      },
      {
        id: "placement",
        header: "当前状态与位置",
        cell: ({ row }) => {
          const item = row.original
          return (
            <div className="text-xs space-y-0.5">
              <div className="flex items-center gap-1.5">
                <AssetStatusBadge state={item.placement.kind} />
                {item.slot_key && <span className="font-mono text-[11px]">槽位 {item.slot_key}</span>}
              </div>
              <div className="text-[11px] text-muted-foreground truncate max-w-52">
                {item.location?.path ||
                  [item.location?.warehouse_name, item.location?.bin_name].filter(Boolean).join(" / ") ||
                  "—"}
              </div>
            </div>
          )
        },
      },
      {
        id: "devices_relation",
        header: "来源设备 / 当前安装设备",
        cell: ({ row }) => {
          const item = row.original
          return (
            <div className="text-[11px] space-y-0.5 font-mono">
              <div className="flex items-center gap-1">
                <span className="text-muted-foreground font-sans">来源:</span>
                {item.source_device_id && canReadDevices ? (
                  <button
                    type="button"
                    className="text-left wrap-anywhere text-primary hover:underline"
                    onClick={() => navigate(`/assets/devices/${item.source_device_id}`)}
                  >
                    {deviceNames.get(item.source_device_id) ?? item.source_device_id}
                  </button>
                ) : (
                  <span className="truncate max-w-36">{item.source_device_id ?? "维保厂商供件"}</span>
                )}
              </div>
              <div className="flex items-center gap-1">
                <span className="text-muted-foreground font-sans">当前:</span>
                {item.current_device_id && item.current_device_id === item.source_device_id ? (
                  <span>仍装于来源设备</span>
                ) : item.current_device_id ? (
                  canReadDevices ? (
                    <button
                      type="button"
                      className="text-left wrap-anywhere text-primary hover:underline"
                      onClick={() => navigate(`/assets/devices/${item.current_device_id}`)}
                    >
                      {deviceNames.get(item.current_device_id) ?? item.current_device_id}
                    </button>
                  ) : (
                    <span className="truncate max-w-36">{item.current_device_id}</span>
                  )
                ) : (
                  <span className="text-muted-foreground font-sans">库房暂存（未装机）</span>
                )}
              </div>
            </div>
          )
        },
      },
      {
        accessorKey: "quality_state",
        header: "品质",
        cell: ({ row }) => <AssetStatusBadge state={row.original.quality_state} />,
      },
      {
        accessorKey: "created_at",
        header: "入库时间",
        cell: ({ row }) => (
          <span className="text-xs text-muted-foreground">{formatDateTime(row.original.created_at)}</span>
        ),
      },
      createActionsColumn<AssetPartDetailDTO>({
        actions: (item) => [
          {
            key: "detail",
            label: item.serial_number ? "查看组件详情" : "详情与补录序列号",
            icon: <Eye />,
            onSelect: () => navigate(`/assets/components/${item.id}${listSearch ? "?" + listSearch : ""}`),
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
    [canHistory, canReadDevices, navigate, deviceNames, listSearch],
  )

  return (
    <div className="table-workspace flex min-w-0 flex-col gap-2">
      {serialEntry && <SerialEntryDialog {...serialEntry} onClose={() => setSerialEntry(null)} />}
      <Dialog open={searchParams.has("stockPolicies")} onOpenChange={showPolicies}>
        <DialogContent className="max-h-[85svh] overflow-y-auto sm:max-w-4xl">
          <DialogTitle>硬盘安全库存</DialogTitle>
          {searchParams.has("stockPolicies") && <DiskStockPolicies initialLow={searchParams.get("stockPolicies")==="low"}/>}
        </DialogContent>
      </Dialog>
      <Dialog open={reportOpen} onOpenChange={setReportOpen}><DialogContent className="max-h-[85svh] overflow-y-auto sm:max-w-5xl"><DialogTitle>硬盘故障与备件消耗月报</DialogTitle>{reportOpen && <DiskRepairReport/>}</DialogContent></Dialog>
      <Dialog open={showReplenishments} onOpenChange={setShowReplenishments}><DialogContent className="max-h-[85svh] overflow-y-auto"><DialogTitle>库房垫件追踪</DialogTitle>{showReplenishments && <DeviceRepairs />}</DialogContent></Dialog>
      <DataTableCard
        className="table-workspace-body"
        label={receiptId ? "本次验收组件": "组件资产台账"}
        pageTitle="组件资产台账"
        pageMeta={receiptId ? "本次验收组件": undefined}
        pageActions={
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={()=>setReportOpen(true)}>硬盘维修月报</Button>
            <Button size="sm" variant="outline" onClick={()=>showPolicies(true)}>硬盘安全库存</Button>
            <Button size="sm" variant="outline" onClick={() => navigate("/assets/stocktakes")}>硬盘盘点</Button>
            <Button size="sm" variant="outline" onClick={() => setShowReplenishments(true)}>待厂商补件</Button>
          </div>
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
          groupBy={receiptId && !sourceDeviceId ? {
            label: "本页来源设备",
            key: part => part.source_device_id ? (deviceNames.get(part.source_device_id) ?? part.source_device_id) : "来源未登记",
          } : undefined}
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
          searchPlaceholder="搜索内部编码或组件序列号..."
          onRefresh={() => void listQuery.refetch()}
          isRefreshing={listQuery.isFetching}
          searchTrailing={
            <div className="flex flex-wrap items-center gap-2">
              <Select
                items={[
                  { value: "all", label: "全部序列号状态" },
                  { value: "missing", label: "待补序列号 (missing)" },
                  { value: "present", label: "已有序列号 (present)" },
                ]}
                value={serialStatusFilter}
                onValueChange={(value) => {
                  if (!value) return
                  const next = new URLSearchParams(searchParams)
                  if (value === "all") next.delete("serial_status")
                  else next.set("serial_status", value)
                  setSearchParams(next, { replace: true })
                  setPagination((p) => ({ ...p, pageIndex: 0 }))
                }}
              >
                <SelectTrigger aria-label="按序列号状态筛选" className="min-w-32">
                  <SelectValue placeholder="全部序列号状态" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部序列号状态</SelectItem>
                  <SelectItem value="missing">待补序列号 (missing)</SelectItem>
                  <SelectItem value="present">已有序列号 (present)</SelectItem>
                </SelectContent>
              </Select>

              <Select
                items={[
                  { value: "all", label: "全部放置状态" },
                  { value: "installed", label: "已安装到设备" },
                  { value: "vendor", label: "已交厂商" },
                  { value: "quarantined", label: "隔离留存" },
                  { value: "disposed", label: "已报废" },
                  { value: "stored", label: "库房暂存" },
                ]}
                value={placementFilter}
                onValueChange={(value) => {
                  if (!value) return
                  setPlacementFilter(value as "all" | PlacementKind)
                  setPagination((p) => ({ ...p, pageIndex: 0 }))
                }}
              >
                <SelectTrigger aria-label="按当前在位方式筛选" className="min-w-28">
                  <SelectValue placeholder="全部放置状态" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部放置状态</SelectItem>
                  <SelectItem value="installed">已安装到设备</SelectItem>
                  <SelectItem value="vendor">已交厂商</SelectItem>
                  <SelectItem value="quarantined">隔离留存</SelectItem>
                  <SelectItem value="disposed">已报废</SelectItem>
                  <SelectItem value="stored">库房暂存</SelectItem>
                </SelectContent>
              </Select>

              {componentModelsQuery.data && (
                <Select
                  items={[
                    { value: "all", label: "全部组件型号" },
                    ...componentModelsQuery.data.data.items.map((m) => ({
                      value: m.id,
                      label: m.name,
                    })),
                  ]}
                  value={partModelFilter}
                  onValueChange={(value) => {
                    if (!value) return
                    setPartModelFilter(value)
                    setPagination((p) => ({ ...p, pageIndex: 0 }))
                  }}
                >
                  <SelectTrigger aria-label="按组件型号筛选" className="min-w-32 max-w-52">
                    <SelectValue placeholder="全部组件型号" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">全部组件型号</SelectItem>
                    {componentModelsQuery.data.data.items.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}

              <StorageLocationCascader
                warehouseOnly
                includeDisabled
                allowClear
                ariaLabel="按所在库房筛选"
                placeholder="全部库房"
                className="w-44"
                value={
                  warehouseFilter !== "all"
                    ? { warehouse_id: warehouseFilter, bin_id: null }
                    : null
                }
                onChange={(next) => {
                  setWarehouseFilter(next?.warehouse_id ?? "all")
                  setPagination((p) => ({ ...p, pageIndex: 0 }))
                }}
              />

              {receiptId && canReadDevices ? (
                <Select
                  items={[
                    { value: "__all__", label: "本单全部设备" },
                    ...Array.from(deviceNames, ([id, label]) => ({ value: id, label })),
                  ]}
                  value={sourceDeviceId === "" ? "__all__" : sourceDeviceId}
                  onValueChange={(value) => {
                    const next = new URLSearchParams(searchParams)
                    if (value && value !== "__all__") next.set("source_device_id", value)
                    else next.delete("source_device_id")
                    setSearchParams(next, { replace: true })
                    setPagination((p) => ({ ...p, pageIndex: 0 }))
                  }}
                >
                  <SelectTrigger aria-label="按本单设备筛选" className="min-w-32 max-w-56">
                    <SelectValue placeholder="本单全部设备" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">本单全部设备</SelectItem>
                    {Array.from(deviceNames, ([id, label]) => (
                      <SelectItem key={id} value={id}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : !receiptId && <Input
                className="w-40"
                placeholder="来源设备 ID..."
                value={sourceDeviceId}
                onChange={(e) => {
                  setSourceDeviceId(e.target.value)
                  setPagination((p) => ({ ...p, pageIndex: 0 }))
                }}
              />}
              {receiptId && canReadDevices && can("assets:components:serial") && serialStatusFilter !== "present" && (
                <Button variant="outline" size="sm" disabled={!sourceDeviceId}
                  title={sourceDeviceId ? undefined : "请先选择本单的一台设备"}
                  onClick={() => setSerialEntry({ filters: queryParams, deviceId: sourceDeviceId, deviceName: deviceNames.get(sourceDeviceId) ?? sourceDeviceId })}>
                  连续补录序列号
                </Button>
              )}
              <Input
                className="w-40"
                placeholder="当前设备 ID..."
                value={currentDeviceId}
                onChange={(e) => {
                  setCurrentDeviceId(e.target.value)
                  setPagination((p) => ({ ...p, pageIndex: 0 }))
                }}
              />
            </div>
          }
        />
      </DataTableCard>

      <ReceivingHistorySheet
        open={Boolean(historyTarget)}
        onOpenChange={(open) => !open && setHistoryTarget(null)}
        title="组件资产"
        recordLabel={historyTarget?.internal_code}
        recordId={historyTarget?.id}
        queryKey={(page) => queryKeys.assetComponentHistory(historyTarget?.id ?? "", page)}
        fetchHistory={(id, params, signal) => assetsService.getComponentHistory(id, params, signal)}
      />
    </div>
  )
}
