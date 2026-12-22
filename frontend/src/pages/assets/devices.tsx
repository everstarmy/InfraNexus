import { collection } from "@/services/collection"
import { CollectionConfig, collectionStatus } from "./collection-config"
import { CollectionCredentials } from "./collection-credentials"
import { DeviceScanButton } from "./device-scan-button"
import { BulkContractLink } from "./bulk-contract-link"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { endOfDay, format, isValid, parseISO, startOfDay } from "date-fns"
import {
  Activity,
  Bell,
  Building2,
  CalendarDays,
  ClipboardList,
  Clock,
  Download,
  Eye,
  FileCheck2,
  History,
  Layers,
  MapPin,
  PackageCheck,
  RotateCcw,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  SlidersHorizontal,
} from "lucide-react"
import type { DateRange } from "react-day-picker"
import type { RowSelectionState } from "@tanstack/react-table"
import {
  DataTable,
  DataTableCard,
  DataTableDateRangeFilter,
  DataTableTitle,
  copyTableText,
  createActionsColumn,
  createSelectColumn,
  exportLoadedRowsCSV,
  loadedRowsTSV,
  type ColumnDef,
  type Table,
} from "@/components/data-table"
import { ManufacturerPicker, SupplierPicker } from "@/components/common/company-picker"
import { StorageLocationCascader } from "@/components/common/location-cascader"
import { PageHeader } from "@/components/common/page-header"
import { ReceivingHistorySheet } from "@/components/receiving/receiving-history-sheet"
import { AssetStatusBadge, STATE_BADGE_MAP } from "@/components/receiving/receiving-meta"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { useIsMobile } from "@/hooks/use-mobile"
import { formatDateTime } from "@/lib/format"
import { notify } from "@/lib/notify"
import { formatYuan, hasProcurementRole } from "@/lib/procurement"
import { queryKeys } from "@/lib/query-keys"
import { cn } from "@/lib/utils"
import { deviceAssetViews, equipmentDetailPath } from "@/routing/device-asset-views"
import { healthMeta } from "@/pages/equipment/equipment-data"
import { assetsService, type AssetDeviceDTO } from "@/services/assets"
import { mountOrderLimit, workOrderKinds } from "@/services/work-orders"
import { useAuth } from "@/stores/auth-context"
import { DeviceModelPicker } from "./device-model-picker"
import { HardwareCell } from "./hardware-cell"
import { hardwareSummary } from "./hardware-summary"
import { serverPropertyColumnLabels, serverPropertyColumns } from "./server-property-columns"
import {
  countSecondaryServerFilters,
  readServerFilters,
  ServerFilterPicker,
  ServerModelFilters,
  validServerFilters,
  type ServerFilters,
} from "./server-ledger-filters"
import {
  AppliedFilterChip,
  filterDateRangeLabel,
  NamedAssetFilterChip,
  ServerFilterChips,
} from "./server-filter-chips"
import {
  buildInitialWorkOrderTasks,
  getWorkOrderAvailability,
  ServerWorkActions,
} from "./server-work-actions"
import { formatWarrantyExport, getWarrantyMeta } from "./warranty"

const DEFAULT_PAGE_SIZE = 20
const serverSelectionColumn = createSelectColumn<AssetDeviceDTO>()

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

const SERVER_COLUMN_LABELS = { ...DEVICE_COLUMN_LABELS, ...serverPropertyColumnLabels }

const VALID_LIFECYCLE_STATES = new Set(["receiving", "in_stock", "pre_mount", "in_service"])

const LIFECYCLE_FILTER_OPTIONS = [
  { value: "all", label: "全部" },
  { value: "receiving", label: "入库/待上架", dotClass: "bg-amber-500" },
  { value: "in_stock", label: "在库", dotClass: "bg-sky-500" },
  { value: "pre_mount", label: "预上架", dotClass: "bg-violet-500" },
  { value: "in_service", label: "服役中", dotClass: "bg-emerald-500" },
] as const

const LIFECYCLE_BADGE_STYLES: Record<
  string,
  { label: string; icon: typeof PackageCheck; className: string }
> = {
  receiving: {
    label: "入库/待上架",
    icon: Clock,
    className: "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  in_stock: {
    label: "在库",
    icon: PackageCheck,
    className: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  },
  pre_mount: {
    label: "预上架",
    icon: Clock,
    className: "border-violet-500/35 bg-violet-500/10 text-violet-700 dark:text-violet-300",
  },
  in_service: {
    label: "服役中",
    icon: Activity,
    className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
}

function DeviceLifecycleBadge({ state }: { state: string }) {
  const meta = LIFECYCLE_BADGE_STYLES[state]
  if (!meta) return <AssetStatusBadge state={state} />
  const Icon = meta.icon
  return (
    <Badge variant="outline" className={cn("gap-1 font-medium whitespace-nowrap", meta.className)}>
      <Icon aria-hidden className="size-3" />
      <span>{meta.label}</span>
    </Badge>
  )
}

function WarrantyStatusBadge({ warranty }: { warranty: AssetDeviceDTO["warranty"] }) {
  const meta = getWarrantyMeta(warranty)
  const Icon =
    meta.kind === "active"
      ? ShieldCheck
      : meta.kind === "expiring_soon"
        ? ShieldAlert
        : meta.kind === "expired"
          ? ShieldX
          : meta.kind === "pending"
            ? Clock
            : Shield
  return (
    <div className="space-y-1">
      <Badge
        variant={meta.variant}
        className={cn("gap-1 font-medium whitespace-nowrap", meta.className)}
      >
        <Icon aria-hidden className="size-3" />
        <span>{meta.label}</span>
      </Badge>
      {meta.detail && (
        <div
          className="flex items-center gap-1 truncate text-xs text-muted-foreground"
          title={meta.detail}
        >
          <CalendarDays aria-hidden className="size-3 shrink-0 text-muted-foreground/70" />
          <span className="truncate">{meta.detail}</span>
        </div>
      )}
    </div>
  )
}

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
  if (from && to && from > to) return { from, to: undefined }
  return { from, to }
}

function serverLocationAvailability(state: string) {
  return { warehouse: state !== "in_service", rack: state === "all" || state === "in_service" }
}

function normalizeServerLocation(state: string, warehouseId: string, filters: ServerFilters) {
  const allowed = serverLocationAvailability(state)
  const warehouse = allowed.warehouse ? warehouseId : "all"
  const useRackLocation = allowed.rack && warehouse === "all"
  return {
    warehouse,
    room_id: useRackLocation ? filters.room_id : undefined,
    rack_id: useRackLocation ? filters.rack_id : undefined,
  }
}

function readDeviceUrlState(params: URLSearchParams, isServer: boolean) {
  const rawState = params.get("lifecycle_state") ?? ""
  const stateFilter = VALID_LIFECYCLE_STATES.has(rawState) ? rawState : "all"
  let warehouseFilter = params.get("warehouse_id") || "all"
  const serverFilters = isServer ? validServerFilters(readServerFilters(params)) : {}
  if (isServer) {
    const location = normalizeServerLocation(stateFilter, warehouseFilter, serverFilters)
    warehouseFilter = location.warehouse
    serverFilters.room_id = location.room_id
    serverFilters.rack_id = location.rack_id
  }
  const createdDateRange = parseInitialDateRange(params)
  const deviceModelFilter = params.get("device_model_id") ?? "all"
  const manufacturerFilter = params.get("manufacturer_id") ?? "all"
  const supplierFilter = params.get("supplier_id") ?? "all"
  const hasSecondary = Boolean(
    deviceModelFilter !== "all" ||
    manufacturerFilter !== "all" ||
    supplierFilter !== "all" ||
    createdDateRange?.from ||
    createdDateRange?.to ||
    (isServer && countSecondaryServerFilters(serverFilters) > 0),
  )
  return {
    pagination: {
      pageIndex: parsePositiveInt(params.get("page"), 1) - 1,
      pageSize: Math.min(100, parsePositiveInt(params.get("page_size"), DEFAULT_PAGE_SIZE)),
    },
    search: params.get("search") ?? "",
    deviceModelFilter,
    manufacturerFilter,
    supplierFilter,
    warehouseFilter,
    stateFilter,
    receiptNumber: !isServer ? (params.get("receipt_number") ?? "") : "",
    managementIpInput: isServer ? (serverFilters.management_ip ?? "") : "",
    serverFilters,
    createdDateRange,
    hasSecondary,
  }
}

const WORK_ELIGIBLE_STATES = new Set(["in_stock", "in_service"])
const canSelectServerForWork = (device: AssetDeviceDTO) =>
  WORK_ELIGIBLE_STATES.has(device.lifecycle_state)
const serverSelectionDisabledReason = (device: AssetDeviceDTO) =>
  device.lifecycle_state === "pre_mount"
    ? "该服务器已关联未完结工单（预上架），暂不可重复选择"
    : "该服务器尚未入库就绪，暂不可办理工单"

function lifecycleLabel(state: string): string {
  return STATE_BADGE_MAP[state]?.label ?? (state || "—")
}

function DeviceLedgerExportControl({
  table,
  tableId,
  columnLabels,
  pending,
}: {
  table: Table<AssetDeviceDTO>
  tableId: string
  columnLabels: Record<string, string>
  pending: boolean
}) {
  const [open, setOpen] = useState(false)
  const rowCount = table.getRowModel().rows.length

  const handleDownloadCSV = () => {
    const filename = `${tableId}-${format(new Date(), "yyyyMMdd-HHmm")}.csv`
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
  const { pathname, search: locationSearch } = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  const { can, user } = useAuth()
  const isMobile = useIsMobile()
  const listPath = pathname.replace(/\/$/, "")
  const view = deviceAssetViews[listPath] ?? deviceAssetViews["/assets/devices"]
  const isCategoryView = Boolean(view.category)
  const isServer = view.category === "server"
  const pinColumns = !isCategoryView || !isMobile
  const columnLabels = isServer ? SERVER_COLUMN_LABELS : DEVICE_COLUMN_LABELS
  const DeviceIcon = view.category ? view.icon : Server

  const deviceDetailTarget = useCallback(
    (device: AssetDeviceDTO) =>
      isCategoryView
        ? { to: `${listPath}/${device.id}${locationSearch}`, state: undefined }
        : {
            to: `/assets/devices/${device.id}`,
            state: { deviceAssetList: listPath + locationSearch },
          },
    [isCategoryView, listPath, locationSearch],
  )

  const openDevice = useCallback(
    (device: AssetDeviceDTO) => {
      const target = deviceDetailTarget(device)
      navigate(target.to, target.state ? { state: target.state } : undefined)
    },
    [deviceDetailTarget, navigate],
  )

  const showCost =
    hasProcurementRole(user) &&
    can("arrival-orders:pricing") &&
    can("api:GET:/api/v1/assets/devices/:id/acquisition-cost")
  const canReadReceipt = can("receipts:read")
  const canReadOrders = can("arrival-orders:read")
  const canReadModels = can("model-management:device-models:read")
  const canReadCompanies = can("vendor-management:companies:read")

  const canRead = can("assets:devices:read")
  const canHistory = can("assets:devices:history")
  const canPlan = isCategoryView && canRead && can("work-orders:plan")
  const canLink = canRead && can("assets:devices:link-contract")
  const canMonitor = isCategoryView && canRead && can("collection:read")
  const canConfigure = canMonitor && can("collection:configure")
  const canManageCredentials = isCategoryView && can("collection:credentials")
  const [collectionIDs, setCollectionIDs] = useState<string[]>([])
  const [credentialOpen, setCredentialOpen] = useState(false)
  const canSelect = canPlan || canLink || canConfigure
  const allowWorkOrderChanges = can("work-orders:change")
  const [initialUrlState] = useState(() => readDeviceUrlState(searchParams, isServer))
  const currentUrlString = searchParams.toString()
  const lastSyncedUrlRef = useRef(currentUrlString)

  const [contractDevices, setContractDevices] = useState<AssetDeviceDTO[]>([])
  const [selectedDevices, setSelectedDevices] = useState<AssetDeviceDTO[]>([])
  const [serverFilters, setServerFilters] = useState<ServerFilters>(
    () => initialUrlState.serverFilters,
  )
  const [managementIpInput, setManagementIpInput] = useState(
    () => initialUrlState.managementIpInput,
  )
  const [pagination, setPagination] = useState(() => initialUrlState.pagination)
  const [search, setSearch] = useState(() => initialUrlState.search)
  const [deviceModelFilter, setDeviceModelFilter] = useState(
    () => initialUrlState.deviceModelFilter,
  )
  const [manufacturerFilter, setManufacturerFilter] = useState(
    () => initialUrlState.manufacturerFilter,
  )
  const [supplierFilter, setSupplierFilter] = useState(() => initialUrlState.supplierFilter)
  const [warehouseFilter, setWarehouseFilter] = useState(() => initialUrlState.warehouseFilter)
  const [stateFilter, setStateFilter] = useState(() => initialUrlState.stateFilter)
  const [receiptNumber, setReceiptNumber] = useState(() => initialUrlState.receiptNumber)
  const [createdDateRange, setCreatedDateRange] = useState<DateRange | undefined>(
    () => initialUrlState.createdDateRange,
  )

  const [moreFiltersOpen, setMoreFiltersOpen] = useState(() => initialUrlState.hasSecondary)
  const locationAvailability = serverLocationAvailability(stateFilter)
  const [historyTarget, setHistoryTarget] = useState<AssetDeviceDTO | null>(null)

  const debouncedSearchRaw = useDebouncedValue(search.trim(), 250)
  const debouncedReceiptRaw = useDebouncedValue(receiptNumber.trim(), 250)
  const debouncedManagementIpRaw = useDebouncedValue(managementIpInput.trim(), 250)

  const debouncedSearch = search.trim() ? debouncedSearchRaw : ""
  const debouncedReceiptNumber = !isServer && receiptNumber.trim() ? debouncedReceiptRaw : ""
  const debouncedManagementIp = isServer && managementIpInput.trim() ? debouncedManagementIpRaw : ""

  const serverParams = useMemo(
    () =>
      validServerFilters({
        ...serverFilters,
        management_ip: debouncedManagementIp || undefined,
      }),
    [serverFilters, debouncedManagementIp],
  )

  // Hydrate local filter state when URL search params change externally (e.g., sidebar click or browser Back/Forward).
  useEffect(() => {
    if (currentUrlString === lastSyncedUrlRef.current) return
    lastSyncedUrlRef.current = currentUrlString
    const parsed = readDeviceUrlState(new URLSearchParams(currentUrlString), isServer)
    setServerFilters(parsed.serverFilters)
    setManagementIpInput(parsed.managementIpInput)
    setPagination(parsed.pagination)
    setSearch(parsed.search)
    setDeviceModelFilter(parsed.deviceModelFilter)
    setManufacturerFilter(parsed.manufacturerFilter)
    setSupplierFilter(parsed.supplierFilter)
    setWarehouseFilter(parsed.warehouseFilter)
    setStateFilter(parsed.stateFilter)
    setReceiptNumber(parsed.receiptNumber)
    setCreatedDateRange(parsed.createdDateRange)
    if (parsed.hasSecondary) setMoreFiltersOpen(true)
  }, [currentUrlString, isServer])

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
    for (const [field, value] of Object.entries(serverParams)) if (value) next.set(field, value)
    if (createdDateRange?.from) {
      next.set("created_from", format(createdDateRange.from, "yyyy-MM-dd"))
    }
    if (createdDateRange?.to) {
      next.set("created_to", format(createdDateRange.to, "yyyy-MM-dd"))
    }
    const nextString = next.toString()
    if (nextString !== lastSyncedUrlRef.current) {
      lastSyncedUrlRef.current = nextString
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
    serverParams,
    setSearchParams,
  ])

  const queryParams = useMemo(
    () => ({
      ...serverParams,
      category: view.category,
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
      created_to: createdDateRange?.to ? endOfDay(createdDateRange.to).toISOString() : undefined,
      page: pagination.pageIndex + 1,
      page_size: pagination.pageSize,
    }),
    [
      serverParams,
      view.category,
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
  const selectionScope = JSON.stringify({ ...queryParams, page: undefined, page_size: undefined })
  useEffect(() => setSelectedDevices([]), [selectionScope])
  const pageDevices = useMemo(() => listQuery.data?.data.items ?? [], [listQuery.data])

  const monitoring = useQuery({
    queryKey: ["collection", "page", user?.id, pageDevices.map(d => d.id)],
    enabled: canMonitor && pageDevices.length > 0 && !listQuery.isPlaceholderData,
    queryFn: async ({signal}) => {
      const {data} = await collection.query(pageDevices.map(d => d.id), signal)
      return Object.fromEntries(data.map(row => [row.device_id, row]))
    },
    retry: false,
  })

  // Keep cross-page selected snapshots fresh after refetch and drop rows that became ineligible.
  useEffect(() => {
    if (!listQuery.data || listQuery.isPlaceholderData) return
    const byId = new Map(pageDevices.map((row) => [row.id, row]))
    setSelectedDevices((current) => {
      if (current.length === 0) return current
      let changed = false
      const next: AssetDeviceDTO[] = []
      for (const item of current) {
        const fresh = byId.get(item.id)
        if (!fresh) {
          next.push(item)
          continue
        }
        if (!canLink && !canConfigure && !canSelectServerForWork(fresh)) {
          changed = true
          continue
        }
        if (fresh !== item) changed = true
        next.push(fresh)
      }
      return changed ? next : current
    })
  }, [listQuery.data, listQuery.isPlaceholderData, pageDevices, canLink, canConfigure])
  const selection: RowSelectionState = Object.fromEntries(
    selectedDevices.map(({ id }) => [id, true]),
  )

  function selectDevices(next: RowSelectionState) {
    const rows = new Map(selectedDevices.filter(({ id }) => next[id]).map((row) => [row.id, row]))
    for (const row of pageDevices) if (next[row.id]) rows.set(row.id, row)
    if (rows.size > mountOrderLimit) {
      notify.info("每批最多选择 " + mountOrderLimit + " 台设备")
      return
    }
    setSelectedDevices([...rows.values()])
  }

  const secondaryFilterCount =
    Number(deviceModelFilter !== "all") +
    Number(manufacturerFilter !== "all") +
    Number(supplierFilter !== "all") +
    Number(Boolean(createdDateRange?.from || createdDateRange?.to)) +
    (isServer ? countSecondaryServerFilters(serverParams) : 0)

  const hasActiveFilters =
    Boolean(search.trim()) ||
    Boolean(!isServer && receiptNumber.trim()) ||
    stateFilter !== "all" ||
    warehouseFilter !== "all" ||
    Boolean(
      isServer &&
      (serverParams.room_id ||
        serverParams.rack_id ||
        serverParams.purchase_batch_id ||
        managementIpInput.trim()),
    ) ||
    secondaryFilterCount > 0

  const resetAllFilters = useCallback(() => {
    setSearch("")
    setDeviceModelFilter("all")
    setManufacturerFilter("all")
    setSupplierFilter("all")
    setWarehouseFilter("all")
    setStateFilter("all")
    setReceiptNumber("")
    setManagementIpInput("")
    setServerFilters({})
    setCreatedDateRange(undefined)
    setPagination((p) => (p.pageIndex ? { ...p, pageIndex: 0 } : p))
  }, [])

  const resetPage = useCallback(() => {
    setPagination((p) => (p.pageIndex ? { ...p, pageIndex: 0 } : p))
  }, [])

  function changeServerFilters(next: Partial<ServerFilters>) {
    setServerFilters((current) => ({ ...current, ...next }))
    resetPage()
  }

  function changeLifecycleFilter(state: string) {
    setStateFilter(state)
    if (isServer) {
      const { warehouse, room_id, rack_id } = normalizeServerLocation(
        state,
        warehouseFilter,
        serverFilters,
      )
      if (warehouse !== warehouseFilter) {
        notify.info("已清除库房筛选，服役中设备按机房或机柜查找")
      } else if ((!room_id && serverFilters.room_id) || (!rack_id && serverFilters.rack_id)) {
        notify.info("已清除机房和机柜筛选，可按当前库房查找")
      }
      setWarehouseFilter(warehouse)
      setServerFilters((current) => ({ ...current, room_id, rack_id }))
    }
    resetPage()
  }

  const columns = useMemo<ColumnDef<AssetDeviceDTO>[]>(
    () => [
      ...(canSelect ? [serverSelectionColumn] : []),
      {
        accessorKey: "asset_code",
        header: "资产编码 / 序列号",
        size: isServer ? 190 : isCategoryView ? 240 : 300,
        minSize: isServer ? 160 : isCategoryView ? 185 : 190,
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
          const target = deviceDetailTarget(d)
          return (
            <div className="min-w-0 space-y-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <DeviceIcon aria-hidden className="size-3.5 shrink-0 text-primary/75" />
                <Link
                  title={d.asset_code}
                  to={target.to}
                  state={target.state}
                  className="block min-w-0 truncate text-left font-mono text-xs font-semibold text-primary hover:underline"
                >
                  {d.asset_code}
                </Link>
              </div>
              <div
                title={d.serial_number ? `SN: ${d.serial_number}` : undefined}
                className="flex min-w-0 items-center gap-1.5"
              >
                <Badge
                  variant="outline"
                  className="h-4 shrink-0 rounded px-1 font-mono text-[10px] font-normal text-muted-foreground"
                >
                  SN
                </Badge>
                {d.serial_number ? (
                  <Link
                    to={target.to}
                    state={target.state}
                    className="truncate font-mono text-[11px] tabular-nums text-foreground/80 hover:text-primary hover:underline"
                  >
                    {d.serial_number}
                  </Link>
                ) : (
                  <span className="truncate font-mono text-[11px] tabular-nums text-foreground/80">
                    —
                  </span>
                )}
              </div>
            </div>
          )
        },
      },
      ...(canMonitor ? [{
        id: "collection",
        header: "采集配置",
        size: 194,
        minSize: 148,
        enableSorting: false,
        cell: ({row}) => {
          const config = monitoring.data?.[row.original.id]
          if (!config) return <span className="text-xs text-muted-foreground">{monitoring.isError ? "配置读取失败" : "读取中…"}</span>
          const status = collectionStatus(config)
          return <div className="grid gap-1 text-xs">
            {canConfigure ? <button type="button" aria-label={"配置采集 " + row.original.asset_code}
              className="truncate text-left font-medium text-primary hover:underline"
              onClick={() => setCollectionIDs([row.original.id])}>{status}</button> : status}
            <span className="truncate text-muted-foreground" title={config.block}>
              {[config.node,config.credential,config.adapter].filter(Boolean).join(" · ") || "—"}
            </span>
          </div>
        },
      }] satisfies ColumnDef<AssetDeviceDTO>[] : []),
      {
        accessorKey: "model_name",
        header: "设备型号",
        size: isServer ? 155 : isCategoryView ? 185 : 200,
        minSize: isServer ? 130 : 145,
        meta: {
          export: {
            enabled: true,
            label: "设备型号",
            value: (d) => {
              const title =
                [d.manufacturer_name, d.model_name].filter(Boolean).join(" · ") || "未记录型号"
              return !isCategoryView && d.configuration_name
                ? `${title} (${d.configuration_name})`
                : title
            },
          },
        },
        cell: ({ row: { original: d } }) =>
          isCategoryView ? (
            <div className="min-w-0 space-y-1">
              <span
                className="block truncate text-xs font-semibold text-foreground"
                title={d.model_name || undefined}
              >
                {d.model_name || "未记录型号"}
              </span>
              {d.manufacturer_name && (
                <Badge
                  variant="secondary"
                  title={d.manufacturer_name}
                  className="h-4.5 max-w-full rounded-md px-1.5 text-[10px] font-medium"
                >
                  <span className="truncate">{d.manufacturer_name}</span>
                </Badge>
              )}
            </div>
          ) : (
            <div className="min-w-0 space-y-1">
              <div className="flex min-w-0 items-center gap-1.5">
                {d.manufacturer_name && (
                  <Badge
                    variant="secondary"
                    title={d.manufacturer_name}
                    className="h-4.5 max-w-[45%] shrink-0 rounded-md px-1.5 text-[10px] font-medium"
                  >
                    <span className="truncate">{d.manufacturer_name}</span>
                  </Badge>
                )}
                <span
                  className="truncate text-xs font-semibold text-foreground"
                  title={d.model_name || undefined}
                >
                  {d.model_name || "未记录型号"}
                </span>
              </div>
              {d.configuration_name && (
                <div
                  className="flex items-center gap-1 truncate text-xs text-muted-foreground"
                  title={`订购配置：${d.configuration_name}`}
                >
                  <Layers aria-hidden className="size-3 shrink-0 text-muted-foreground/70" />
                  <span className="truncate">{d.configuration_name}</span>
                </div>
              )}
            </div>
          ),
      },
      ...(isServer
        ? serverPropertyColumns
        : [
            {
              id: "hardware",
              accessorFn: (row: AssetDeviceDTO) => hardwareSummary(row.hardware),
              header: "当前装机配置",
              size: 265,
              minSize: 180,
              meta: {
                export: {
                  enabled: true,
                  label: "当前装机配置",
                  value: (d: AssetDeviceDTO) => hardwareSummary(d.hardware),
                },
              },
              cell: ({ row }) => <HardwareCell hardware={row.original.hardware} />,
            } satisfies ColumnDef<AssetDeviceDTO>,
          ]),
      {
        accessorKey: "lifecycle_state",
        header: "状态 / 当前位置",
        size: isServer ? 155 : 165,
        minSize: isServer ? 125 : 135,
        meta: {
          export: {
            enabled: true,
            label: "状态 / 当前位置",
            value: (d) =>
              `${lifecycleLabel(d.lifecycle_state)} · ${d.location_path || "位置未登记"}`,
          },
        },
        cell: ({ row: { original: d } }) => {
          const obs = isCategoryView ? d.observation_summary : undefined
          const obsMeta = obs ? healthMeta[obs.health] : undefined
          return (
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <DeviceLifecycleBadge state={d.lifecycle_state} />
                {obs && obsMeta && (
                  <span
                    className="inline-flex items-center gap-1 text-[11px] text-muted-foreground"
                    title={`运行状态：${obsMeta.label}`}
                  >
                    <span aria-hidden className={cn("size-1.5 rounded-full", obsMeta.dotClass)} />
                    <span>{obsMeta.label}</span>
                  </span>
                )}
                {obs && obs.unhandled_alert_count > 0 && (
                  <Link
                    to={`${listPath}/${d.id}${locationSearch}#alerts`}
                    className="inline-flex items-center gap-0.5 rounded-full border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive hover:bg-destructive/15"
                  >
                    <Bell aria-hidden className="size-2.5" />
                    <span>{obs.unhandled_alert_count}</span>
                  </Link>
                )}
              </div>
              <div
                className="flex items-center gap-1 truncate text-xs text-muted-foreground"
                title={d.location_path || undefined}
              >
                <MapPin aria-hidden className="size-3 shrink-0 text-muted-foreground/70" />
                <span className={cn("truncate", !d.location_path && "italic")}>
                  {d.location_path || "位置未登记"}
                </span>
              </div>
            </div>
          )
        },
      },
      {
        id: "warranty",
        accessorFn: (row) => row.warranty?.end_date ?? "",
        header: "维保状态",
        size: isServer ? 140 : 160,
        minSize: isServer ? 120 : 130,
        meta: {
          export: {
            enabled: true,
            label: "维保状态",
            value: (d) => formatWarrantyExport(d.warranty),
          },
        },
        cell: ({ row }) => <WarrantyStatusBadge warranty={row.original.warranty} />,
      },
      {
        accessorKey: "receipt_number",
        header: "来源验收单 / 入库日期",
        size: isServer ? 248 : 300,
        minSize: 185,
        meta: {
          export: {
            enabled: true,
            label: "来源验收单 / 入库日期",
            value: (d) =>
              `${d.receipt_number || "未记录"} (${formatDateTime(d.accepted_at ?? d.created_at, "yyyy-MM-dd")})`,
          },
        },
        cell: ({ row: { original: d } }) => (
          <div className="min-w-0 space-y-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <FileCheck2 aria-hidden className="size-3.5 shrink-0 text-muted-foreground/75" />
              {canReadReceipt && d.receipt_id && d.receipt_number ? (
                <Link
                  title={d.receipt_number}
                  className="block min-w-0 truncate font-mono text-xs text-primary hover:underline"
                  to={`/receipts/${d.receipt_id}`}
                >
                  {d.receipt_number}
                </Link>
              ) : (
                <span
                  title={d.receipt_number || undefined}
                  className="block min-w-0 truncate font-mono text-xs"
                >
                  {d.receipt_number || "未记录"}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1 text-xs text-muted-foreground">
              <CalendarDays aria-hidden className="size-3 shrink-0 text-muted-foreground/70" />
              <span>{formatDateTime(d.accepted_at ?? d.created_at, "yyyy-MM-dd")}</span>
            </div>
          </div>
        ),
      },
      {
        accessorKey: "supplier_name",
        header: "供应商",
        size: 165,
        cell: ({ row }) =>
          row.original.supplier_name ? (
            <span
              title={row.original.supplier_name}
              className="flex min-w-0 max-w-full items-center gap-1.5 text-xs text-foreground/90"
            >
              <Building2 aria-hidden className="size-3.5 shrink-0 text-muted-foreground/75" />
              <span className="truncate">{row.original.supplier_name}</span>
            </span>
          ) : (
            <span className="text-xs italic text-muted-foreground/65">未记录</span>
          ),
      },
      {
        accessorKey: "order_number",
        header: "采购订单号",
        size: 155,
        cell: ({ row }) =>
          row.original.order_number ? (
            <span
              title={row.original.order_number}
              className="block truncate font-mono text-xs font-medium tabular-nums text-foreground/90"
            >
              {row.original.order_number}
            </span>
          ) : (
            <span className="text-xs italic text-muted-foreground/65">未记录</span>
          ),
      },
      {
        accessorKey: "contract_number",
        header: "合同号",
        size: 155,
        cell: ({ row }) =>
          row.original.contract_number ? (
            <span
              title={row.original.contract_number}
              className="block truncate font-mono text-xs font-medium tabular-nums text-foreground/90"
            >
              {row.original.contract_number}
            </span>
          ) : (
            <span className="text-xs italic text-muted-foreground/65">未记录</span>
          ),
      },
      ...(showCost
        ? [
            {
              accessorKey: "purchase_price_cents",
              header: "含税采购单价",
              size: 135,
              meta: {
                export: {
                  enabled: true,
                  label: "含税采购单价",
                  value: (d: AssetDeviceDTO) => formatYuan(d.purchase_price_cents),
                },
              },
              cell: ({ row }: { row: { original: AssetDeviceDTO } }) => (
                <span className="font-mono text-xs font-medium tabular-nums text-foreground">
                  {formatYuan(row.original.purchase_price_cents)}
                </span>
              ),
            } satisfies ColumnDef<AssetDeviceDTO>,
          ]
        : []),
      createActionsColumn<AssetDeviceDTO>({
        actions: (item) => {
          const equipPath = !isCategoryView ? equipmentDetailPath(item.category, item.id) : null
          const base = [
            {
              key: "detail",
              label: "查看设备配置与详情",
              icon: <Eye />,
              onSelect: () => openDevice(item),
            },
            ...(equipPath
              ? [
                  {
                    key: "equipment-workspace",
                    label: "查看专用设备工作台",
                    icon: <Server />,
                    onSelect: () => navigate(equipPath),
                  },
                ]
              : []),
            ...(isCategoryView
              ? [
                  {
                    key: "archive",
                    label: "查看资产档案",
                    icon: <FileCheck2 />,
                    onSelect: () =>
                      navigate(`/assets/devices/${item.id}`, {
                        state: { deviceAssetList: listPath + locationSearch },
                      }),
                  },
                ]
              : []),
            {
              key: "history",
              label: "操作历史",
              icon: <History />,
              hidden: !canHistory,
              onSelect: () => setHistoryTarget(item),
            },
          ]
          if (!canPlan) return base
          const { kinds, available } = getWorkOrderAvailability([item], allowWorkOrderChanges)
          return [
            ...base,
            ...kinds
              .filter((kind) => available[kind])
              .map((kind) => ({
                key: `work-order-${kind}`,
                label: workOrderKinds[kind],
                icon: <ClipboardList />,
                onSelect: () => {
                  const { initialTasks, deviceContext } = buildInitialWorkOrderTasks([item], kind)
                  navigate("/work-orders/new?task_type=" + kind, {
                    state: {
                      initialTasks,
                      deviceContext,
                      returnTo: listPath + locationSearch,
                    },
                  })
                },
              })),
          ]
        },
      }),
    ],
    [
      allowWorkOrderChanges,
      canHistory,
      canMonitor,
      canConfigure,
      monitoring.data,
      monitoring.isError,
      canPlan,
      canSelect,
      canReadReceipt,
      DeviceIcon,
      deviceDetailTarget,
      isCategoryView,
      isServer,
      listPath,
      locationSearch,
      navigate,
      openDevice,
      showCost,
    ],
  )

  const onboardingActions =
    canReadOrders || canReadReceipt || canManageCredentials ? (
      <div className="flex flex-wrap items-center gap-2">
        {canManageCredentials && <Button size="sm" variant="outline" onClick={()=>setCredentialOpen(true)}>采集凭据</Button>}
        {canReadOrders && (
          <Button size="sm" variant="outline" onClick={() => navigate("/arrival-orders")}>
            采购入库
          </Button>
        )}
        {canReadReceipt && (
          <Button size="sm" variant="outline" onClick={() => navigate("/receipts")}>
            到货验收
          </Button>
        )}
      </div>
    ) : undefined

  return (
    <div className="table-workspace flex min-w-0 flex-col gap-2">
      <PageHeader
        title={view.category ? view.title + "资产台账" : "设备资产台账"}
        description={view.description}
        icon={view.icon}
        actions={onboardingActions}
      />

      {credentialOpen && canManageCredentials && <CollectionCredentials close={() => setCredentialOpen(false)} />}
      {canConfigure && collectionIDs.length > 0 && <CollectionConfig ids={collectionIDs}
        orderFor={(id) => {
          const item = pageDevices.find(d=>d.id===id) ?? selectedDevices.find(d=>d.id===id)
          if(!canPlan || !item) return
          const {kinds,available} = getWorkOrderAvailability([item],allowWorkOrderChanges)
          const kind = item.lifecycle_state==="in_stock" ? "device.mount" : "device.management_ip"
          if(!kinds.includes(kind)||!available[kind]) return
          return {label:kind==="device.mount"?"上架并分配管理地址":"配置管理地址工单",open:()=>{
            navigate("/work-orders/new?task_type="+kind,{state:{...buildInitialWorkOrderTasks([item],kind),returnTo:listPath+locationSearch}})
          }}
        }}
        close={() => setCollectionIDs([])} done={() => {setSelectedDevices([]); setCollectionIDs([])}} />}
      {canLink && contractDevices.length > 0 && <BulkContractLink devices={contractDevices} close={()=>setContractDevices([])} onLinked={()=>setSelectedDevices([])} />}
      <DataTableCard
        className="table-workspace-body"
        title={
          <DataTableTitle
            title={view.tableTitle}
            count={listQuery.data?.data.total}
            trailing={
              selectedDevices.length === 0 && canSelect
                ? canPlan && canLink
                  ? "勾选设备后可批量发起工单或关联合同" + (canConfigure ? "、配置采集" : "")
                  : canConfigure ? "勾选设备后可批量配置采集" : canLink
                    ? "勾选设备后可批量关联合同"
                    : "勾选设备后可批量发起工单"
                : undefined
            }
          />
        }
        isPlaceholderData={listQuery.isPlaceholderData}
        error={listQuery.error}
        hasData={Boolean(listQuery.data)}
        onRetry={() => void listQuery.refetch()}
        retrying={listQuery.isFetching}
      >
        <DataTable
          preset="standard"
          fillWidth={isServer ? "proportional" : true}
          enableColumnPinning={pinColumns}
          enableColumnResizing={isServer}
          stickyActionColumn={pinColumns}
          initialColumnPinning={{
            start: canSelect ? ["select", "asset_code"] : ["asset_code"],
            end: ["actions"],
          }}
          tablePreference={
            user?.id
              ? { userId: user.id, tableId: view.tableId, schemaVersion: isServer ? 5 : 2 }
              : undefined
          }
          viewport={{
            mode: "fill",
            mobileContent: true,
            pending: listQuery.isPlaceholderData,
            queryKey: JSON.stringify(queryParams),
            restoreKey:
              isServer && user?.id ? `asset-ledger:${user.id}:${view.tableId}` : undefined,
            horizontalOverflowHint: isServer,
          }}
          showViewOptions
          columnLabels={canMonitor ? {...columnLabels, collection: "采集配置"} : columnLabels}
          initialColumnVisibility={{
            supplier_name: false,
            order_number: false,
            contract_number: false,
            purchase_price_cents: false,
            ...(isServer ? { server_hba: false, server_raid: false, receipt_number: false } : {}),
          }}
          columns={columns}
          data={pageDevices}
          loading={listQuery.isLoading}
          controlledSelection={canSelect ? { value: selection, onChange: selectDevices } : undefined}
          canSelectRow={canPlan && !canLink && !canConfigure ? canSelectServerForWork : undefined}
          rowSelectionDisabledReason={canPlan && !canLink && !canConfigure ? serverSelectionDisabledReason : undefined}
          selectionDisabled={listQuery.isPlaceholderData}
          selectionArea={
            canSelect
              ? {
                  count: selectedDevices.length,
                  currentPageCount: pageDevices.filter(({ id }) => selection[id]).length,
                  disabled: listQuery.isPlaceholderData,
                  placement: "toolbar",
                  actionLabel: canLink || canConfigure ? "批量操作" : "发起工单",
                  unit: "台",
                  onClear: () => setSelectedDevices([]),
                  actions: (
                    <>
                    {canConfigure && <Button size="sm" variant="outline" onClick={()=>setCollectionIDs(selectedDevices.map(d=>d.id))}>配置采集</Button>}
                    {canLink && <Button size="sm" variant="outline" onClick={()=>setContractDevices([...selectedDevices])}>关联已有合同</Button>}
                    {canPlan && selectedDevices.every(canSelectServerForWork) && <ServerWorkActions
                      devices={selectedDevices}
                      allowChanges={allowWorkOrderChanges}
                      returnTo={listPath + locationSearch}
                    />}
                    </>
                  ),
                }
              : undefined
          }
          getRowId={(r) => r.id}
          onRowDoubleClick={
            canSelect && selectedDevices.length > 0
              ? undefined
              : (device) => {
                  if (!listQuery.isPlaceholderData) {
                    openDevice(device)
                  }
                }
          }
          serverFiltering
          isFiltered={canRead && hasActiveFilters}
          onResetFilters={canRead ? resetAllFilters : undefined}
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
          searchLeading={canRead && <DeviceScanButton category={view.category} onOpen={openDevice} />}
          searchPlaceholder="搜索资产编码或序列号"
          onRefresh={() => {void listQuery.refetch(); if (canMonitor && pageDevices.length) void monitoring.refetch()}}
          isRefreshing={listQuery.isFetching}
          exportControl={(table) => (
            <DeviceLedgerExportControl
              table={table}
              tableId={view.tableId}
              columnLabels={canMonitor ? {...columnLabels, collection: "采集配置"} : columnLabels}
              pending={listQuery.isFetching}
            />
          )}
          emptyTitle={canRead ? "暂无已建账" + view.title : "没有查看设备台账的权限"}
          emptyDescription={
            canRead ? "完成到货验收并提交建账后，实物设备将自动进入本台账。" : undefined
          }
          emptyAction={canRead ? onboardingActions : undefined}
          searchTrailing={
            <>
              <div
                role="group"
                aria-label="按生命周期状态筛选"
                className="inline-flex h-8 max-w-full items-center overflow-x-auto rounded-lg border border-border/80 bg-muted/40 p-0.5"
              >
                {LIFECYCLE_FILTER_OPTIONS.map((opt) => {
                  const active = stateFilter === opt.value
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      onClick={() => changeLifecycleFilter(opt.value)}
                      className={cn(
                        "inline-flex h-6.5 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors",
                        active
                          ? "bg-background text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {"dotClass" in opt && (
                        <span aria-hidden className={cn("size-1.5 rounded-full", opt.dotClass)} />
                      )}
                      <span>{opt.label}</span>
                    </button>
                  )
                })}
              </div>

              {isServer ? (
                <>
                  <ServerFilterPicker
                    kind="warehouse"
                    label="库房"
                    disabledReason={
                      !locationAvailability.warehouse ? "服役中设备可按机房或机柜筛选" : undefined
                    }
                    value={warehouseFilter === "all" ? undefined : warehouseFilter}
                    onChange={(id) => {
                      setWarehouseFilter(id || "all")
                      if (id) changeServerFilters({ room_id: "", rack_id: "" })
                      resetPage()
                    }}
                  />
                  <ServerFilterPicker
                    kind="room"
                    label="机房"
                    disabledReason={
                      !locationAvailability.rack ? "当前状态可按实际库房筛选" : undefined
                    }
                    value={serverFilters.room_id}
                    onChange={(room_id) => {
                      if (room_id) setWarehouseFilter("all")
                      changeServerFilters({ room_id, rack_id: "" })
                    }}
                  />
                  <ServerFilterPicker
                    kind="rack"
                    label="机柜"
                    roomId={serverFilters.room_id || undefined}
                    disabledReason={
                      !locationAvailability.rack ? "当前状态可按实际库房筛选" : undefined
                    }
                    value={serverFilters.rack_id}
                    onChange={(rack_id) => {
                      if (rack_id) setWarehouseFilter("all")
                      changeServerFilters({ rack_id })
                    }}
                  />
                  <ServerFilterPicker
                    kind="order"
                    label="采购订单"
                    value={serverFilters.purchase_batch_id}
                    onChange={(purchase_batch_id) => changeServerFilters({ purchase_batch_id })}
                  />
                </>
              ) : (
                <>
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
                      resetPage()
                    }}
                  />
                  <Input
                    className="h-8 w-38 text-xs"
                    placeholder="输入验收单号筛选…"
                    value={receiptNumber}
                    onChange={(e) => {
                      setReceiptNumber(e.target.value)
                      resetPage()
                    }}
                  />
                </>
              )}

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
                  <Badge
                    variant="default"
                    className="h-4 min-w-4 rounded-sm px-1 font-mono text-[10px]"
                  >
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

              {isServer && !moreFiltersOpen && secondaryFilterCount > 0 && (
                <ServerFilterChips
                  filters={serverParams}
                  onChange={changeServerFilters}
                  onClearIP={() => {
                    setManagementIpInput("")
                    resetPage()
                  }}
                >
                  {deviceModelFilter !== "all" && (
                    <NamedAssetFilterChip
                      label="设备型号"
                      type="device_model"
                      id={deviceModelFilter}
                      enabled={canReadModels}
                      onClear={() => {
                        setDeviceModelFilter("all")
                        resetPage()
                      }}
                    />
                  )}
                  {manufacturerFilter !== "all" && (
                    <NamedAssetFilterChip
                      label="制造商"
                      type="company"
                      id={manufacturerFilter}
                      enabled={canReadCompanies}
                      onClear={() => {
                        setManufacturerFilter("all")
                        resetPage()
                      }}
                    />
                  )}
                  {supplierFilter !== "all" && (
                    <NamedAssetFilterChip
                      label="供应商"
                      type="company"
                      id={supplierFilter}
                      enabled={canReadCompanies}
                      onClear={() => {
                        setSupplierFilter("all")
                        resetPage()
                      }}
                    />
                  )}
                  {createdDateRange && (
                    <AppliedFilterChip
                      label="建账日期"
                      value={filterDateRangeLabel(
                        createdDateRange.from && format(createdDateRange.from, "yyyy-MM-dd"),
                        createdDateRange.to && format(createdDateRange.to, "yyyy-MM-dd"),
                      )}
                      onClear={() => {
                        setCreatedDateRange(undefined)
                        resetPage()
                      }}
                    />
                  )}
                </ServerFilterChips>
              )}

              {moreFiltersOpen && (
                <div
                  data-slot="device-secondary-filters"
                  className="flex basis-full flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-muted/30 p-2"
                >
                  {isServer && (
                    <ServerModelFilters
                      value={serverFilters}
                      ipInput={managementIpInput}
                      onIpInputChange={(next) => {
                        setManagementIpInput(next)
                        resetPage()
                      }}
                      onChange={changeServerFilters}
                    />
                  )}
                  {canReadModels && (
                    <DeviceModelPicker
                      category={view.category}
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

                  {canReadCompanies && (
                    <>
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
                    </>
                  )}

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
