import { HardwareCell } from "./hardware-cell"
import { useMemo, useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { Eye, HardDrive, History } from "lucide-react"
import {
  DataTable,
  DataTableCard,
  DataTableTitle,
  createActionsColumn,
  type ColumnDef,
} from "@/components/data-table"
import { ManufacturerPicker, SupplierPicker } from "@/components/common/company-picker"
import { PageHeader } from "@/components/common/page-header"
import {
  AssetStatusBadge,
} from "@/components/receiving/receiving-meta"
import { ReceivingHistorySheet } from "@/components/receiving/receiving-history-sheet"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { formatDateTime } from "@/lib/format"
import { queryKeys } from "@/lib/query-keys"
import { assetsService, type AssetDeviceDTO } from "@/services/assets"
import { warehousesService } from "@/services/locations"
import { deviceModelsService } from "@/services/receiving-models"
import { useAuth } from "@/stores/auth-context"

import { formatYuan, hasProcurementRole } from "@/lib/procurement"

export default function DeviceAssetsPage() {
  const navigate = useNavigate()
  const { can, user } = useAuth()
  const showCost =
    hasProcurementRole(user) &&
    can("arrival-orders:pricing") &&
    can("api:GET:/api/v1/assets/devices/:id/acquisition-cost")
  const canReadReceipt = can("receipts:read")

  const canRead = can("assets:devices:read")
  const canHistory = can("assets:devices:history")

  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const [search, setSearch] = useState("")
  const [deviceModelFilter, setDeviceModelFilter] = useState("all")
  const [manufacturerFilter, setManufacturerFilter] = useState("all")
  const [supplierFilter, setSupplierFilter] = useState("all")
  const [warehouseFilter, setWarehouseFilter] = useState("all")
  const [stateFilter, setStateFilter] = useState("all")
  const [receiptNumber, setReceiptNumber] = useState("")
  const [historyTarget, setHistoryTarget] = useState<AssetDeviceDTO | null>(null)

  const debouncedSearch = useDebouncedValue(search.trim(), 250)
  const debouncedReceiptNumber = useDebouncedValue(receiptNumber.trim(), 250)

  const deviceModelsQuery = useQuery({
    queryKey: queryKeys.deviceModels({ page: 1, page_size: 100 }),
    queryFn: ({ signal }) => deviceModelsService.list({ page: 1, page_size: 100 }, signal),
    enabled: canRead && can("model-management:device-models:read"),
    staleTime: 60 * 1000,
  })

  const warehousesQuery = useQuery({
    queryKey: queryKeys.warehouses({ page: 1, page_size: 100 }),
    queryFn: ({ signal }) => warehousesService.list({ page: 1, page_size: 100 }, signal),
    enabled: canRead,
    staleTime: 60 * 1000,
  })

  const queryParams = useMemo(
    () => ({
      search: debouncedSearch || undefined,
      device_model_id: deviceModelFilter === "all" ? undefined : deviceModelFilter,
      manufacturer_id: manufacturerFilter === "all" ? undefined : manufacturerFilter,
      supplier_id: supplierFilter === "all" ? undefined : supplierFilter,
      warehouse_id: warehouseFilter === "all" ? undefined : warehouseFilter,
      lifecycle_state: stateFilter === "all" ? undefined : stateFilter,
      include_cost: showCost || undefined,
      receipt_number: debouncedReceiptNumber || undefined,
      page: pagination.pageIndex + 1,
      page_size: pagination.pageSize,
    }),
    [
      debouncedSearch,
      deviceModelFilter,
      manufacturerFilter,
      supplierFilter,
      warehouseFilter,
      stateFilter,
      debouncedReceiptNumber,
      showCost,
      pagination,
    ],
  )

  const listQuery = useQuery({
    queryKey: queryKeys.assetDevices(queryParams),
    queryFn: ({ signal }) => assetsService.listDevices(queryParams, signal),
    enabled: canRead,
  })

  const columns = useMemo<ColumnDef<AssetDeviceDTO>[]>(
    () => [
      {
        accessorKey: "asset_code",
        header: "资产编码 / 序列号",
        cell: ({ row }) => {
          const d = row.original
          return (
            <div className="min-w-0">
              <button
                type="button"
                className="font-mono text-xs font-semibold text-primary hover:underline text-left block"
                onClick={() => navigate(`/assets/devices/${d.id}`)}
              >
                {d.asset_code}
              </button>
              <div className="font-mono text-[11px] text-foreground">SN: {d.serial_number}</div>
            </div>
          )
        },
      },
      {
        accessorKey: "model_name",
        header: "设备型号",
        cell: ({ row: { original: d } }) => (
          <div>
            {[d.manufacturer_name, d.model_name].filter(Boolean).join(" · ") || "未记录型号"}
            <div className="text-xs text-muted-foreground">
              {d.configuration_name && "订购配置：" + d.configuration_name}
            </div>
          </div>
        ),
      },
      {
        id: "hardware",
        header: "当前装机配置",
        size: 180,
        cell: ({ row }) => <HardwareCell hardware={row.original.hardware} />,
      },
      {
        accessorKey: "lifecycle_state",
        header: "状态 / 当前位置",
        cell: ({ row: { original: d } }) => (
          <div>
            <AssetStatusBadge state={d.lifecycle_state} />
            <div className="text-xs text-muted-foreground">{d.location_path || "位置未登记"}</div>
          </div>
        ),
      },
      {
        id: "warranty",
        header: "维保状态",
        cell: ({ row }) => {
          const w = row.original.warranty
          const today = new Date().toISOString().slice(0, 10)
          if (!w?.end_date) return "未约定"
          const status =
            w.end_date < today ? "已到期" : w.start_date && w.start_date > today ? "待生效" : "在保"
          return (
            <div>
              {status}
              <div className="text-xs text-muted-foreground">{w.end_date} 到期</div>
            </div>
          )
        },
      },
      {
        accessorKey: "receipt_number",
        header: "来源验收单 / 入库日期",
        cell: ({ row: { original: d } }) => (
          <div>
            {canReadReceipt && d.receipt_id ? (
              <Link className="text-primary hover:underline" to={`/receipts/${d.receipt_id}`}>
                {d.receipt_number}
              </Link>
            ) : (
              d.receipt_number || "未记录"
            )}
            <div className="text-xs text-muted-foreground">
              {formatDateTime(d.accepted_at ?? d.created_at, "yyyy-MM-dd")}
            </div>
          </div>
        ),
      },
      {
        accessorKey: "supplier_name",
        header: "供应商",
        cell: ({ row }) => row.original.supplier_name || "未记录",
      },
      {
        accessorKey: "order_number",
        header: "采购订单号",
        cell: ({ row }) => row.original.order_number || "未记录",
      },
      {
        accessorKey: "contract_number",
        header: "合同号",
        cell: ({ row }) => row.original.contract_number || "未记录",
      },
      ...(showCost
        ? [
            {
              accessorKey: "purchase_price_cents",
              header: "含税采购单价",
              cell: ({ row }: { row: { original: AssetDeviceDTO } }) =>
                formatYuan(row.original.purchase_price_cents),
            },
          ]
        : []),
      createActionsColumn<AssetDeviceDTO>({
        actions: (item) => [
          {
            key: "detail",
            label: "查看设备配置与详情",
            icon: <Eye />,
            onSelect: () => navigate(`/assets/devices/${item.id}`),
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
    [canHistory, canReadReceipt, showCost, navigate],
  )

  return (
    <div className="table-workspace flex min-w-0 flex-col gap-2">
      <PageHeader
        title="设备资产台账"
        description="查询已验收建账的实物设备，追溯来源采购订单与验收基线、现场照片及配置变更差异。"
        icon={HardDrive}
      />

      <DataTableCard
        className="table-workspace-body"
        title={<DataTableTitle title="设备实物资产" count={listQuery.data?.data.total} />}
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
          showViewOptions
          columnLabels={{
            asset_code: "资产编码 / 序列号",
            model_name: "设备型号",
            lifecycle_state: "状态 / 当前位置",
            receipt_number: "来源验收单 / 入库日期",
            supplier_name: "供应商",
            order_number: "采购订单号",
            contract_number: "合同号",
            purchase_price_cents: "含税采购单价",
          }}
          initialColumnVisibility={{
            supplier_name: false,
            order_number: false,
            contract_number: false,
            purchase_price_cents: false,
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
          searchPlaceholder="搜索资产编码或设备序列号..."
          onRefresh={() => void listQuery.refetch()}
          isRefreshing={listQuery.isFetching}
          searchTrailing={
            <div className="flex flex-wrap items-center gap-2">
              {deviceModelsQuery.data && (
                <NativeSelect
                  aria-label="按设备型号筛选"
                  value={deviceModelFilter}
                  onChange={(e) => {
                    setDeviceModelFilter(e.target.value)
                    setPagination((p) => ({ ...p, pageIndex: 0 }))
                  }}
                >
                  <NativeSelectOption value="all">全部设备型号</NativeSelectOption>
                  {deviceModelsQuery.data.data.items.map((m) => (
                    <NativeSelectOption key={m.id} value={m.id}>
                      {m.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}

              <ManufacturerPicker
                aria-label="按制造商筛选"
                emptyOptionLabel="全部制造商"
                className="w-44"
                value={manufacturerFilter === "all" ? null : manufacturerFilter}
                onChange={(val) => {
                  setManufacturerFilter(val ?? "all")
                  setPagination((p) => ({ ...p, pageIndex: 0 }))
                }}
              />

              <SupplierPicker
                aria-label="按供应商筛选"
                emptyOptionLabel="全部供应商"
                className="w-44"
                value={supplierFilter === "all" ? null : supplierFilter}
                onChange={(val) => {
                  setSupplierFilter(val ?? "all")
                  setPagination((p) => ({ ...p, pageIndex: 0 }))
                }}
              />

              <NativeSelect
                aria-label="按所在库房筛选"
                value={warehouseFilter}
                onChange={(e) => {
                  setWarehouseFilter(e.target.value)
                  setPagination((p) => ({ ...p, pageIndex: 0 }))
                }}
              >
                <NativeSelectOption value="all">全部库房</NativeSelectOption>
                {(warehousesQuery.data?.data.items ?? []).map((w) => (
                  <NativeSelectOption key={w.id} value={w.id}>
                    {w.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>

              <NativeSelect
                aria-label="按生命周期状态筛选"
                value={stateFilter}
                onChange={(e) => {
                  setStateFilter(e.target.value)
                  setPagination((p) => ({ ...p, pageIndex: 0 }))
                }}
              >
                <NativeSelectOption value="all">全部状态</NativeSelectOption>
                <NativeSelectOption value="receiving">入库/待上架</NativeSelectOption>
                <NativeSelectOption value="in_stock">在库</NativeSelectOption>
                <NativeSelectOption value="in_service">服役中</NativeSelectOption>
              </NativeSelect>

              <Input
                className="w-44"
                placeholder="输入验收单号筛选…"
                value={receiptNumber}
                onChange={(e) => {
                  setReceiptNumber(e.target.value)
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
        title="设备资产"
        recordLabel={
          historyTarget ? `${historyTarget.asset_code} (${historyTarget.serial_number})` : undefined
        }
        recordId={historyTarget?.id}
        queryKey={(page) => queryKeys.assetDeviceHistory(historyTarget?.id ?? "", page)}
        fetchHistory={(id, params, signal) => assetsService.getDeviceHistory(id, params, signal)}
      />
    </div>
  )
}
