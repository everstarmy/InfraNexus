import { useCallback, useEffect, useMemo, useState } from "react"
import { Link, useNavigate, useSearchParams } from "react-router-dom"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { endOfDay, format, isValid, parseISO, startOfDay } from "date-fns"
import { Download, Eye, HardDrive, History, RotateCcw, SlidersHorizontal } from "lucide-react"
import type { DateRange } from "react-day-picker"
import {
  DataTable,
  DataTableCard,
  DataTableDateRangeFilter,
  DataTableTitle,
  copyTableText,
  createActionsColumn,
  exportLoadedRowsCSV,
  loadedRowsTSV,
  type ColumnDef,
  type Table,
} from "@/components/data-table"
import { ManufacturerPicker, SupplierPicker } from "@/components/common/company-picker"
import { PageHeader } from "@/components/common/page-header"
import { ReceivingHistorySheet } from "@/components/receiving/receiving-history-sheet"
import { AssetStatusBadge, STATE_BADGE_MAP } from "@/components/receiving/receiving-meta"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { formatDateTime } from "@/lib/format"
import { notify } from "@/lib/notify"
import { formatYuan, hasProcurementRole } from "@/lib/procurement"
import { queryKeys } from "@/lib/query-keys"
import { cn } from "@/lib/utils"
import { assetsService, type AssetDeviceDTO } from "@/services/assets"
import { warehousesService } from "@/services/locations"
import { useAuth } from "@/stores/auth-context"
import { DeviceModelPicker } from "./device-model-picker"
import { HardwareCell } from "./hardware-cell"
import { hardwareSummary } from "./hardware-summary"
import { formatWarrantyExport, getWarrantyMeta } from "./warranty"

const DEFAULT_PAGE_SIZE = 20

const DEVICE_COLUMN_LABELS: Record<string, string> = {
  asset_code: "资产编码 / 序列号",
  model_name: "设备型号",
  hardware: "当前装机配置",
  lifecycle_state: "状态 / 当前位置",
  warranty: "维保状态",
  receipt_number: "来源验收单 / 入库日期",
  supplier_name: "供应商",
  order_number: "采购订单号",
  contract_number: "合同号",
  purchase_price_cents: "含税采购单价",
}

const VALID_LIFECYCLE_STATES = new Set(["receiving", "in_stock", "in_service"])

function parsePositiveInt(raw: string | null, fallback: number): number {
  if (!raw) return fallback
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function parseDateParam(raw: string | null): Date | undefined {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return undefined
  const d = parseISO(raw)
  return isValid(d) ? d : undefined
}

function parseInitialDateRange(params: URLSearchParams): DateRange | undefined {
  const from = parseDateParam(params.get("created_from"))
  const to = parseDateParam(params.get("created_to"))
  if (!from && !to) return undefined
  return { from, to }
}

function lifecycleLabel(state: string): string {
  return STATE_BADGE_MAP[state]?.label ?? (state || "—")
}

function DeviceLedgerExportControl({
  table,
  columnLabels,
  pending,
}: {
  table: Table<AssetDeviceDTO>
  columnLabels: Record<string, string>
  pending: boolean
}) {
  const [open, setOpen] = useState(false)
  const rowCount = table.getRowModel().rows.length

  const handleDownloadCSV = () => {
    const filename = `device-assets-${format(new Date(), "yyyyMMdd-HHmm")}.csv`
    exportLoadedRowsCSV(table, { columnLabels, filename })
    setOpen(false)
    notify.success(`已导出当前页 ${rowCount} 条设备台账`)
  }

  const handleCopyTSV = async () => {
    try {
      await copyTableText(loadedRowsTSV(table, columnLabels))
      setOpen(false)
      notify.success(`已复制当前页 ${rowCount} 行表格文本 (TSV)`)
    } catch {
      notify.error("复制失败，请检查浏览器剪贴板权限")
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="icon"
            title="导出当前页"
            aria-label="导出当前页"
            disabled={pending || rowCount === 0}
          />
        }
      >
        <Download className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 space-y-2.5 p-3">
        <div>
          <PopoverTitle className="text-sm font-medium">导出台账数据</PopoverTitle>
          <p className="mt-0.5 text-xs text-muted-foreground">
            自动匹配当前可见列与列顺序（当前页 {rowCount} 条）
          </p>
        </div>
        <div className="space-y-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="w-full justify-start"
            disabled={pending || rowCount === 0}
            onClick={handleDownloadCSV}
          >
            下载当前页 CSV
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="w-full justify-start"
            disabled={pending || rowCount === 0}
            onClick={() => void handleCopyTSV()}
          >
            复制当前页 TSV
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

export default function DeviceAssetsPage() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { can, user } = useAuth()

  const showCost =
    hasProcurementRole(user) &&
    can("arrival-orders:pricing") &&
    can("api:GET:/api/v1/assets/devices/:id/acquisition-cost")
  const canReadReceipt = can("receipts:read")
  const canReadModels = can("model-management:device-models:read")

  const canRead = can("assets:devices:read")
  const canHistory = can("assets:devices:history")

  const [pagination, setPagination] = useState(() => ({
    pageIndex: parsePositiveInt(searchParams.get("page"), 1) - 1,
    pageSize: Math.min(100, parsePositiveInt(searchParams.get("page_size"), DEFAULT_PAGE_SIZE)),
  }))
  const [search, setSearch] = useState(() => searchParams.get("search") ?? "")
  const [deviceModelFilter, setDeviceModelFilter] = useState(
    () => searchParams.get("device_model_id") ?? "all",
  )
  const [manufacturerFilter, setManufacturerFilter] = useState(
    () => searchParams.get("manufacturer_id") ?? "all",
  )
  const [supplierFilter, setSupplierFilter] = useState(
    () => searchParams.get("supplier_id") ?? "all",
  )
  const [warehouseFilter, setWarehouseFilter] = useState(
    () => searchParams.get("warehouse_id") ?? "all",
  )
  const [stateFilter, setStateFilter] = useState(() => {
    const initial = searchParams.get("lifecycle_state") ?? ""
    return VALID_LIFECYCLE_STATES.has(initial) ? initial : "all"
  })
  const [receiptNumber, setReceiptNumber] = useState(
    () => searchParams.get("receipt_number") ?? "",
  )
  const [createdDateRange, setCreatedDateRange] = useState<DateRange | undefined>(() =>
    parseInitialDateRange(searchParams),
  )

  const [moreFiltersOpen, setMoreFiltersOpen] = useState(() =>
    Boolean(
      searchParams.get("device_model_id") ||
        searchParams.get("manufacturer_id") ||
        searchParams.get("supplier_id") ||
        searchParams.get("created_from") ||
        searchParams.get("created_to"),
    ),
  )
  const [historyTarget, setHistoryTarget] = useState<AssetDeviceDTO | null>(null)

  const debouncedSearch = useDebouncedValue(search.trim(), 250)
  const debouncedReceiptNumber = useDebouncedValue(receiptNumber.trim(), 250)

  // Keep URL query parameters synchronized for shareable views & back-navigation preservation.
  useEffect(() => {
    const next = new URLSearchParams()
    if (pagination.pageIndex > 0) next.set("page", String(pagination.pageIndex + 1))
    if (pagination.pageSize !== DEFAULT_PAGE_SIZE) {
      next.set("page_size", String(pagination.pageSize))
    }
    if (debouncedSearch) next.set("search", debouncedSearch)
    if (deviceModelFilter !== "all") next.set("device_model_id", deviceModelFilter)
    if (manufacturerFilter !== "all") next.set("manufacturer_id", manufacturerFilter)
    if (supplierFilter !== "all") next.set("supplier_id", supplierFilter)
    if (warehouseFilter !== "all") next.set("warehouse_id", warehouseFilter)
    if (stateFilter !== "all") next.set("lifecycle_state", stateFilter)
    if (debouncedReceiptNumber) next.set("receipt_number", debouncedReceiptNumber)
    if (createdDateRange?.from) {
      next.set("created_from", format(createdDateRange.from, "yyyy-MM-dd"))
    }
    if (createdDateRange?.to) {
      next.set("created_to", format(createdDateRange.to, "yyyy-MM-dd"))
    }
    if (next.toString() !== searchParams.toString()) {
      setSearchParams(next, { replace: true })
    }
  }, [
    pagination.pageIndex,
    pagination.pageSize,
    debouncedSearch,
    deviceModelFilter,
    manufacturerFilter,
    supplierFilter,
    warehouseFilter,
    stateFilter,
    debouncedReceiptNumber,
    createdDateRange,
    searchParams,
    setSearchParams,
  ])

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
      created_from: createdDateRange?.from
        ? startOfDay(createdDateRange.from).toISOString()
        : undefined,
      created_to: createdDateRange?.to
        ? endOfDay(createdDateRange.to).toISOString()
        : undefined,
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
      createdDateRange,
      showCost,
      pagination,
    ],
  )

  const listQuery = useQuery({
    queryKey: queryKeys.assetDevices(queryParams),
    queryFn: ({ signal }) => assetsService.listDevices(queryParams, signal),
    enabled: canRead,
    placeholderData: keepPreviousData,
  })

  const secondaryFilterCount =
    Number(deviceModelFilter !== "all") +
    Number(manufacturerFilter !== "all") +
    Number(supplierFilter !== "all") +
    Number(Boolean(createdDateRange?.from || createdDateRange?.to))

  const hasActiveFilters =
    Boolean(search.trim()) ||
    Boolean(receiptNumber.trim()) ||
    stateFilter !== "all" ||
    warehouseFilter !== "all" ||
    secondaryFilterCount > 0

  const resetAllFilters = useCallback(() => {
    setSearch("")
    setDeviceModelFilter("all")
    setManufacturerFilter("all")
    setSupplierFilter("all")
    setWarehouseFilter("all")
    setStateFilter("all")
    setReceiptNumber("")
    setCreatedDateRange(undefined)
    setPagination((p) => (p.pageIndex ? { ...p, pageIndex: 0 } : p))
  }, [])

  const resetPage = useCallback(() => {
    setPagination((p) => (p.pageIndex ? { ...p, pageIndex: 0 } : p))
  }, [])

  const columns = useMemo<ColumnDef<AssetDeviceDTO>[]>(
    () => [
      {
        accessorKey: "asset_code",
        header: "资产编码 / 序列号",
        size: 285,
        minSize: 180,
        meta: {
          export: {
            enabled: true,
            label: "资产编码 / 序列号",
            value: (d) =>
              d.serial_number ? `${d.asset_code} (SN: ${d.serial_number})` : d.asset_code,
          },
        },
        cell: ({ row }) => {
          const d = row.original
          return (
            <div className="min-w-0">
              <button
                type="button"
                title={d.asset_code}
                className="block max-w-full truncate text-left font-mono text-xs font-semibold text-primary hover:underline"
                onClick={() => navigate(`/assets/devices/${d.id}`)}
              >
                {d.asset_code}
              </button>
              <div
                title={d.serial_number ? `SN: ${d.serial_number}` : undefined}
                className="truncate font-mono text-[11px] text-foreground"
              >
                SN: {d.serial_number}
              </div>
            </div>
          )
        },
      },
      {
        accessorKey: "model_name",
        header: "设备型号",
        size: 180,
        minSize: 140,
        meta: {
          export: {
            enabled: true,
            label: "设备型号",
            value: (d) => {
              const title =
                [d.manufacturer_name, d.model_name].filter(Boolean).join(" · ") || "未记录型号"
              return d.configuration_name ? `${title} (${d.configuration_name})` : title
            },
          },
        },
        cell: ({ row: { original: d } }) => (
          <div className="min-w-0">
            <div className="truncate font-medium">
              {[d.manufacturer_name, d.model_name].filter(Boolean).join(" · ") || "未记录型号"}
            </div>
            {d.configuration_name && (
              <div className="truncate text-xs text-muted-foreground">
                订购配置：{d.configuration_name}
              </div>
            )}
          </div>
        ),
      },
      {
        id: "hardware",
        accessorFn: (row) => hardwareSummary(row.hardware),
        header: "当前装机配置",
        size: 260,
        minSize: 180,
        meta: {
          export: {
            enabled: true,
            label: "当前装机配置",
            value: (d) => hardwareSummary(d.hardware),
          },
        },
        cell: ({ row }) => <HardwareCell hardware={row.original.hardware} />,
      },
      {
        accessorKey: "lifecycle_state",
        header: "状态 / 当前位置",
        size: 140,
        minSize: 110,
        meta: {
          export: {
            enabled: true,
            label: "状态 / 当前位置",
            value: (d) =>
              `${lifecycleLabel(d.lifecycle_state)} · ${d.location_path || "位置未登记"}`,
          },
        },
        cell: ({ row: { original: d } }) => (
          <div className="space-y-1">
            <AssetStatusBadge state={d.lifecycle_state} />
            <div className="truncate text-xs text-muted-foreground" title={d.location_path || undefined}>
              {d.location_path || "位置未登记"}
            </div>
          </div>
        ),
      },
      {
        id: "warranty",
        accessorFn: (row) => row.warranty?.end_date ?? "",
        header: "维保状态",
        size: 130,
        minSize: 110,
        meta: {
          export: {
            enabled: true,
            label: "维保状态",
            value: (d) => formatWarrantyExport(d.warranty),
          },
        },
        cell: ({ row }) => {
          const meta = getWarrantyMeta(row.original.warranty)
          return (
            <div className="space-y-1">
              <Badge
                variant={meta.variant}
                className={cn("font-normal whitespace-nowrap", meta.className)}
              >
                {meta.label}
              </Badge>
              {meta.detail && (
                <div className="truncate text-xs text-muted-foreground" title={meta.detail}>
                  {meta.detail}
                </div>
              )}
            </div>
          )
        },
      },
      {
        accessorKey: "receipt_number",
        header: "来源验收单 / 入库日期",
        size: 285,
        minSize: 160,
        meta: {
          export: {
            enabled: true,
            label: "来源验收单 / 入库日期",
            value: (d) =>
              `${d.receipt_number || "未记录"} (${formatDateTime(d.accepted_at ?? d.created_at, "yyyy-MM-dd")})`,
          },
        },
        cell: ({ row: { original: d } }) => (
          <div className="min-w-0">
            {canReadReceipt && d.receipt_id ? (
              <Link
                title={d.receipt_number}
                className="block truncate font-mono text-xs text-primary hover:underline"
                to={`/receipts/${d.receipt_id}`}
              >
                {d.receipt_number}
              </Link>
            ) : (
              <span
                title={d.receipt_number || undefined}
                className="block truncate font-mono text-xs"
              >
                {d.receipt_number || "未记录"}
              </span>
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
        size: 150,
        cell: ({ row }) => row.original.supplier_name || "未记录",
      },
      {
        accessorKey: "order_number",
        header: "采购订单号",
        size: 150,
        cell: ({ row }) => (
          <span className="font-mono text-xs">{row.original.order_number || "未记录"}</span>
        ),
      },
      {
        accessorKey: "contract_number",
        header: "合同号",
        size: 150,
        cell: ({ row }) => (
          <span className="font-mono text-xs">{row.original.contract_number || "未记录"}</span>
        ),
      },
      ...(showCost
        ? [
            {
              accessorKey: "purchase_price_cents",
              header: "含税采购单价",
              size: 130,
              meta: {
                export: {
                  enabled: true,
                  label: "含税采购单价",
                  value: (d: AssetDeviceDTO) => formatYuan(d.purchase_price_cents),
                },
              },
              cell: ({ row }: { row: { original: AssetDeviceDTO } }) => (
                <span className="font-mono text-xs tabular-nums">
                  {formatYuan(row.original.purchase_price_cents)}
                </span>
              ),
            } satisfies ColumnDef<AssetDeviceDTO>,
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
          preset="standard"
          enableColumnPinning
          initialColumnPinning={{ start: ["asset_code"], end: ["actions"] }}
          tablePreference={
            user?.id ? { userId: user.id, tableId: "asset-devices", schemaVersion: 2 } : undefined
          }
          viewport={{
            mode: "fill",
            mobileContent: true,
            pending: listQuery.isPlaceholderData,
            queryKey: JSON.stringify(queryParams),
          }}
          showViewOptions
          columnLabels={DEVICE_COLUMN_LABELS}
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
          onRowClick={(device) => {
            if (!listQuery.isPlaceholderData) {
              navigate(`/assets/devices/${device.id}`)
            }
          }}
          serverFiltering
          externalSearch={{
            value: search,
            onChange: (val) => {
              setSearch(val)
              resetPage()
            },
          }}
          serverPagination={{
            pageIndex: pagination.pageIndex,
            pageSize: pagination.pageSize,
            total: listQuery.data?.data.total ?? 0,
            onChange: setPagination,
          }}
          defaultPageSize={DEFAULT_PAGE_SIZE}
          searchPlaceholder="搜索资产编码或设备序列号..."
          onRefresh={() => void listQuery.refetch()}
          isRefreshing={listQuery.isFetching}
          exportControl={(table) => (
            <DeviceLedgerExportControl
              table={table}
              columnLabels={DEVICE_COLUMN_LABELS}
              pending={listQuery.isFetching}
            />
          )}
          emptyTitle={
            canRead
              ? hasActiveFilters
                ? "没有匹配的设备资产"
                : "暂无已建账设备资产"
              : "没有查看设备台账的权限"
          }
          emptyDescription={
            canRead
              ? hasActiveFilters
                ? "当前筛选条件下未找到符合要求的实物设备，请尝试调整或清空筛选条件。"
                : "完成到货验收并提交建账后，实物设备将自动进入本台账。"
              : undefined
          }
          emptyAction={
            canRead && hasActiveFilters ? (
              <Button type="button" variant="outline" size="sm" onClick={resetAllFilters}>
                <RotateCcw className="mr-1.5 size-3.5" />
                清空筛选条件
              </Button>
            ) : undefined
          }
          searchTrailing={
            <>
              <NativeSelect
                aria-label="按生命周期状态筛选"
                className="w-34"
                value={stateFilter}
                onChange={(e) => {
                  setStateFilter(e.target.value)
                  resetPage()
                }}
              >
                <NativeSelectOption value="all">全部状态</NativeSelectOption>
                <NativeSelectOption value="receiving">入库/待上架</NativeSelectOption>
                <NativeSelectOption value="in_stock">在库</NativeSelectOption>
                <NativeSelectOption value="in_service">服役中</NativeSelectOption>
              </NativeSelect>

              <NativeSelect
                aria-label="按所在库房筛选"
                className="w-36"
                value={warehouseFilter}
                onChange={(e) => {
                  setWarehouseFilter(e.target.value)
                  resetPage()
                }}
              >
                <NativeSelectOption value="all">全部库房</NativeSelectOption>
                {(warehousesQuery.data?.data.items ?? []).map((w) => (
                  <NativeSelectOption key={w.id} value={w.id}>
                    {w.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>

              <Input
                className="h-8 w-40 text-xs"
                placeholder="输入验收单号筛选…"
                value={receiptNumber}
                onChange={(e) => {
                  setReceiptNumber(e.target.value)
                  resetPage()
                }}
              />

              <Button
                type="button"
                variant={moreFiltersOpen || secondaryFilterCount > 0 ? "secondary" : "outline"}
                size="sm"
                className="h-8 gap-1.5 px-2.5 text-xs font-normal"
                aria-expanded={moreFiltersOpen}
                onClick={() => setMoreFiltersOpen((open) => !open)}
              >
                <SlidersHorizontal className="size-3.5 text-muted-foreground" />
                <span>更多筛选</span>
                {secondaryFilterCount > 0 && (
                  <Badge variant="default" className="h-4 min-w-4 rounded-sm px-1 font-mono text-[10px]">
                    {secondaryFilterCount}
                  </Badge>
                )}
              </Button>

              {hasActiveFilters && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1 px-2 text-xs font-normal text-muted-foreground hover:text-foreground"
                  onClick={resetAllFilters}
                >
                  <RotateCcw className="size-3.5" />
                  重置筛选
                </Button>
              )}

              {moreFiltersOpen && (
                <div
                  data-slot="device-secondary-filters"
                  className="flex basis-full flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-muted/30 p-2"
                >
                  {canReadModels && (
                    <DeviceModelPicker
                      aria-label="按设备型号筛选"
                      emptyOptionLabel="全部设备型号"
                      className="w-48"
                      value={deviceModelFilter === "all" ? null : deviceModelFilter}
                      onChange={(val) => {
                        setDeviceModelFilter(val ?? "all")
                        resetPage()
                      }}
                    />
                  )}

                  <ManufacturerPicker
                    aria-label="按制造商筛选"
                    emptyOptionLabel="全部制造商"
                    className="w-44"
                    value={manufacturerFilter === "all" ? null : manufacturerFilter}
                    onChange={(val) => {
                      setManufacturerFilter(val ?? "all")
                      resetPage()
                    }}
                  />

                  <SupplierPicker
                    aria-label="按供应商筛选"
                    emptyOptionLabel="全部供应商"
                    className="w-44"
                    value={supplierFilter === "all" ? null : supplierFilter}
                    onChange={(val) => {
                      setSupplierFilter(val ?? "all")
                      resetPage()
                    }}
                  />

                  <DataTableDateRangeFilter
                    title="入库日期"
                    dateRange={createdDateRange}
                    onDateRangeChange={(range) => {
                      setCreatedDateRange(range)
                      resetPage()
                    }}
                  />
                </div>
              )}
            </>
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
