import { useMemo, useState } from "react"
import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { ChevronDown, Warehouse, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { cn } from "@/lib/utils"
import { binsService, shelvesService, warehousesService } from "@/services/locations"
import type { AssetLocationInput } from "@/services/receiving-metadata"
import { AsyncComboboxSelect, type ComboboxOption } from "./async-combobox-select"

const PAGE_SIZE = 30

/**
 * Clean, lazy-loaded searchable cascading dropdowns for storage locations:
 * 库房 -> 货架（可选）-> 库位（可选）.
 * Supports:
 * - `warehouseOnly`: single searchable paginated warehouse dropdown (toolbar filters)
 * - `inline`: 3 clean inline cascading dropdowns in a 12-col grid (forms / AssetLocationPicker)
 * - default (compact popover): single button opening a tidy 3-dropdown popover
 */
export function StorageLocationCascader({
  value,
  onChange,
  disabled = false,
  allowClear = false,
  warehouseOnly = false,
  inline = false,
  showLabels = true,
  includeDisabled = false,
  size = "default",
  placeholder,
  ariaLabel = "选择仓储位置",
  id,
  idPrefix = "storage-loc",
  "aria-invalid": ariaInvalid,
  className,
}: {
  value: AssetLocationInput | null
  onChange: (next: AssetLocationInput | null) => void
  disabled?: boolean
  allowClear?: boolean
  warehouseOnly?: boolean
  inline?: boolean
  showLabels?: boolean
  includeDisabled?: boolean
  size?: "default" | "sm"
  placeholder?: string
  ariaLabel?: string
  id?: string
  idPrefix?: string
  "aria-invalid"?: boolean
  className?: string
}) {
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [whOpen, setWhOpen] = useState(false)
  const [shelfOpen, setShelfOpen] = useState(false)
  const [binOpen, setBinOpen] = useState(false)

  const [whSearch, setWhSearch] = useState("")
  const [shelfSearch, setShelfSearch] = useState("")
  const [binSearch, setBinSearch] = useState("")

  const [pickedShelf, setPickedShelf] = useState<{ warehouseId: string; shelfId: string } | null>(null)
  const [knownNames, setKnownNames] = useState<{
    whId?: string
    wh?: string
    shelfId?: string
    shelf?: string
    binId?: string
    bin?: string
  }>({})

  const whTerm = useDebouncedValue(whSearch.trim(), 200)
  const shelfTerm = useDebouncedValue(shelfSearch.trim(), 200)
  const binTerm = useDebouncedValue(binSearch.trim(), 200)

  const selectedWarehouseId = value?.warehouse_id ?? ""
  const selectedBinId = value?.bin_id ?? ""
  const statusFilter = includeDisabled ? undefined : 1

  const warehousesQuery = useInfiniteQuery({
    queryKey: ["storage-cascader", "warehouses", statusFilter ?? "all", whTerm],
    queryFn: ({ signal, pageParam }) =>
      warehousesService.list(
        { page: pageParam, page_size: PAGE_SIZE, status: statusFilter, search: whTerm || undefined },
        signal,
      ),
    initialPageParam: 1,
    getNextPageParam: ({ data }) =>
      data.total > data.page * data.page_size ? data.page + 1 : undefined,
    enabled: Boolean(selectedWarehouseId) || (!disabled && whOpen),
    staleTime: 60 * 1000,
  })
  const warehouses = useMemo(
    () => warehousesQuery.data?.pages.flatMap((p) => p.data.items) ?? [],
    [warehousesQuery.data],
  )

  const currentBinQuery = useQuery({
    queryKey: ["locations", "bin", selectedBinId],
    queryFn: ({ signal }) => binsService.get(selectedBinId, signal),
    enabled: !warehouseOnly && Boolean(selectedBinId),
    staleTime: 60 * 1000,
  })
  const hydratedShelfId = currentBinQuery.data?.data?.shelf_id ?? ""
  const effectiveShelfId =
    selectedWarehouseId === ""
      ? ""
      : pickedShelf?.warehouseId === selectedWarehouseId
        ? pickedShelf.shelfId
        : hydratedShelfId

  const shelvesQuery = useInfiniteQuery({
    queryKey: ["storage-cascader", "shelves", selectedWarehouseId, shelfTerm],
    queryFn: ({ signal, pageParam }) =>
      shelvesService.list(
        {
          page: pageParam,
          page_size: PAGE_SIZE,
          parent_id: selectedWarehouseId,
          status: 1,
          search: shelfTerm || undefined,
        },
        signal,
      ),
    initialPageParam: 1,
    getNextPageParam: ({ data }) =>
      data.total > data.page * data.page_size ? data.page + 1 : undefined,
    enabled:
      !warehouseOnly &&
      Boolean(selectedWarehouseId) &&
      (Boolean(hydratedShelfId) || (!disabled && shelfOpen)),
    staleTime: 60 * 1000,
  })
  const shelves = useMemo(
    () => shelvesQuery.data?.pages.flatMap((p) => p.data.items) ?? [],
    [shelvesQuery.data],
  )

  const binsQuery = useInfiniteQuery({
    queryKey: ["storage-cascader", "bins", effectiveShelfId, binTerm],
    queryFn: ({ signal, pageParam }) =>
      binsService.list(
        {
          page: pageParam,
          page_size: PAGE_SIZE,
          parent_id: effectiveShelfId,
          status: 1,
          search: binTerm || undefined,
        },
        signal,
      ),
    initialPageParam: 1,
    getNextPageParam: ({ data }) =>
      data.total > data.page * data.page_size ? data.page + 1 : undefined,
    enabled:
      !warehouseOnly &&
      !disabled &&
      Boolean(selectedWarehouseId) &&
      Boolean(effectiveShelfId) &&
      binOpen,
    staleTime: 60 * 1000,
  })
  const bins = useMemo(
    () => binsQuery.data?.pages.flatMap((p) => p.data.items) ?? [],
    [binsQuery.data],
  )

  const whOptions: ComboboxOption[] = useMemo(
    () =>
      warehouses.map((w) => ({
        id: w.id,
        label: w.name,
        detail: w.contact_person ? `负责人：${w.contact_person}` : undefined,
      })),
    [warehouses],
  )
  const shelfOptions: ComboboxOption[] = useMemo(
    () =>
      shelves.map((s) => ({
        id: s.id,
        label: s.name,
        detail: `${s.layer_count} 层 · 容量 ${s.capacity}`,
      })),
    [shelves],
  )
  const binOptions: ComboboxOption[] = useMemo(
    () =>
      bins.map((b) => ({
        id: b.id,
        label: b.name,
        badge: `L${b.layer}`,
      })),
    [bins],
  )

  const selectedWhLabel = selectedWarehouseId
    ? warehouses.find((w) => w.id === selectedWarehouseId)?.name ||
      (knownNames.whId === selectedWarehouseId ? knownNames.wh : "") ||
      ""
    : ""
  const selectedShelfLabel = effectiveShelfId
    ? shelves.find((s) => s.id === effectiveShelfId)?.name ||
      (knownNames.shelfId === effectiveShelfId ? knownNames.shelf : "") ||
      ""
    : ""
  const selectedBinObj =
    currentBinQuery.data?.data?.id === selectedBinId
      ? currentBinQuery.data.data
      : bins.find((b) => b.id === selectedBinId)
  const selectedBinLabel = selectedBinId
    ? selectedBinObj
      ? `${selectedBinObj.name} (L${selectedBinObj.layer})`
      : (knownNames.binId === selectedBinId ? knownNames.bin : "") || ""
    : ""

  // Mode 1: Single searchable warehouse dropdown (for toolbar filters)
  if (warehouseOnly) {
    return (
      <AsyncComboboxSelect
        id={id}
        ariaLabel={ariaLabel}
        placeholder={placeholder || "全部库房"}
        value={selectedWarehouseId}
        valueLabel={selectedWhLabel}
        options={whOptions}
        loading={warehousesQuery.isPending && whOpen}
        error={warehousesQuery.error}
        hasMore={warehousesQuery.hasNextPage}
        loadingMore={warehousesQuery.isFetchingNextPage}
        onLoadMore={() => void warehousesQuery.fetchNextPage()}
        onRetry={() => void warehousesQuery.refetch()}
        search={whSearch}
        onSearch={setWhSearch}
        onOpenChange={setWhOpen}
        allowClear={allowClear}
        disabled={disabled}
        size={size}
        aria-invalid={ariaInvalid}
        emptyText="未找到匹配库房"
        className={className}
        onChange={(nextId) => {
          if (!nextId) {
            setKnownNames({})
            onChange(null)
            return
          }
          const matched = warehouses.find((w) => w.id === nextId)
          setKnownNames({ whId: nextId, wh: matched?.name })
          onChange({ warehouse_id: nextId, bin_id: null })
        }}
      />
    )
  }

  const colSpan = inline ? "col-span-12 md:col-span-4" : "col-span-12"

  const cascadingFields = (
    <div className={cn("grid grid-cols-12 gap-2.5", inline && className)}>
      <Field className={colSpan}>
        {showLabels && (
          <FieldLabel htmlFor={id ?? `${idPrefix}-warehouse`} className="text-xs">
            库房
          </FieldLabel>
        )}
        <AsyncComboboxSelect
          id={id ?? `${idPrefix}-warehouse`}
          ariaLabel="库房"
          placeholder="请选择库房"
          value={selectedWarehouseId}
          valueLabel={selectedWhLabel}
          options={whOptions}
          loading={warehousesQuery.isPending && whOpen}
          error={warehousesQuery.error}
          hasMore={warehousesQuery.hasNextPage}
          loadingMore={warehousesQuery.isFetchingNextPage}
          onLoadMore={() => void warehousesQuery.fetchNextPage()}
          onRetry={() => void warehousesQuery.refetch()}
          search={whSearch}
          onSearch={setWhSearch}
          onOpenChange={setWhOpen}
          allowClear={allowClear}
          disabled={disabled}
          size={size}
          aria-invalid={ariaInvalid}
          emptyText="未找到匹配库房"
          onChange={(nextId) => {
            if (!nextId) {
              setPickedShelf(null)
              setKnownNames({})
              onChange(null)
              return
            }
            setPickedShelf({ warehouseId: nextId, shelfId: "" })
            const matched = warehouses.find((w) => w.id === nextId)
            setKnownNames({ whId: nextId, wh: matched?.name })
            onChange({ warehouse_id: nextId, bin_id: null })
          }}
        />
      </Field>

      <Field className={colSpan}>
        {showLabels && (
          <FieldLabel htmlFor={`${idPrefix}-shelf`} className="text-xs">
            货架（可选）
          </FieldLabel>
        )}
        <AsyncComboboxSelect
          id={`${idPrefix}-shelf`}
          ariaLabel="货架"
          placeholder={selectedWarehouseId ? "默认区域 / 可选货架" : "请先选择库房"}
          value={effectiveShelfId}
          valueLabel={selectedShelfLabel}
          options={shelfOptions}
          loading={shelvesQuery.isPending && shelfOpen}
          error={shelvesQuery.error}
          hasMore={shelvesQuery.hasNextPage}
          loadingMore={shelvesQuery.isFetchingNextPage}
          onLoadMore={() => void shelvesQuery.fetchNextPage()}
          onRetry={() => void shelvesQuery.refetch()}
          search={shelfSearch}
          onSearch={setShelfSearch}
          onOpenChange={setShelfOpen}
          allowClear
          disabled={disabled || !selectedWarehouseId}
          size={size}
          emptyText="该库房暂未配置货架"
          onChange={(nextId) => {
            const shelfId = nextId ?? ""
            setPickedShelf(selectedWarehouseId ? { warehouseId: selectedWarehouseId, shelfId } : null)
            const matched = nextId ? shelves.find((s) => s.id === nextId) : undefined
            setKnownNames((prev) => ({
              whId: selectedWarehouseId,
              wh: prev.whId === selectedWarehouseId ? prev.wh : undefined,
              shelfId: shelfId || undefined,
              shelf: matched?.name,
            }))
            if (selectedWarehouseId) {
              onChange({ warehouse_id: selectedWarehouseId, bin_id: null })
            }
          }}
        />
      </Field>

      <Field className={colSpan}>
        {showLabels && (
          <FieldLabel htmlFor={`${idPrefix}-bin`} className="text-xs">
            库位（可选）
          </FieldLabel>
        )}
        <AsyncComboboxSelect
          id={`${idPrefix}-bin`}
          ariaLabel="库位"
          placeholder={effectiveShelfId ? "库房默认区 / 可选库位" : "请先选择货架"}
          value={selectedBinId}
          valueLabel={selectedBinLabel}
          options={binOptions}
          loading={binsQuery.isPending && binOpen}
          error={binsQuery.error}
          hasMore={binsQuery.hasNextPage}
          loadingMore={binsQuery.isFetchingNextPage}
          onLoadMore={() => void binsQuery.fetchNextPage()}
          onRetry={() => void binsQuery.refetch()}
          search={binSearch}
          onSearch={setBinSearch}
          onOpenChange={setBinOpen}
          allowClear
          disabled={disabled || !selectedWarehouseId || !effectiveShelfId}
          size={size}
          emptyText="该货架暂无启用库位"
          onChange={(nextId) => {
            const matched = nextId ? bins.find((b) => b.id === nextId) : undefined
            setKnownNames((prev) => ({
              ...prev,
              binId: nextId || undefined,
              bin: matched ? `${matched.name} (L${matched.layer})` : undefined,
            }))
            if (selectedWarehouseId) {
              onChange({ warehouse_id: selectedWarehouseId, bin_id: nextId || null })
            }
          }}
        />
      </Field>
    </div>
  )

  // Mode 2: Inline 3-column searchable cascading dropdowns (forms)
  if (inline) {
    return cascadingFields
  }

  // Mode 3: Compact single-button popover trigger
  const summaryLabel = selectedWarehouseId
    ? [selectedWhLabel || "已选库房", selectedShelfLabel, selectedBinLabel]
        .filter(Boolean)
        .join(" / ")
    : ""

  return (
    <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
      <div className={cn("relative flex items-center", className)}>
        <PopoverTrigger
          render={
            <Button
              id={id}
              type="button"
              variant="outline"
              size={size}
              disabled={disabled}
              aria-label={ariaLabel}
              aria-invalid={ariaInvalid}
              className={cn(
                "w-full justify-between gap-2 bg-background font-normal",
                size === "sm" && "text-xs",
                allowClear && selectedWarehouseId && "pr-8",
                !summaryLabel && "text-muted-foreground",
              )}
            />
          }
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <Warehouse className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{summaryLabel || placeholder || "选择库房 / 货架 / 库位"}</span>
          </span>
          {!allowClear || !selectedWarehouseId ? (
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          ) : null}
        </PopoverTrigger>

        {allowClear && selectedWarehouseId && !disabled && (
          <button
            type="button"
            aria-label={`清除${ariaLabel}`}
            onClick={(e) => {
              e.stopPropagation()
              setPickedShelf(null)
              setKnownNames({})
              onChange(null)
            }}
            className="absolute right-2 flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>

      <PopoverContent align="start" sideOffset={6} className="w-80 max-w-[calc(100vw-2rem)] p-3.5">
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-foreground">选择仓储位置</span>
            <Button type="button" size="xs" variant="secondary" onClick={() => setPopoverOpen(false)}>
              完成
            </Button>
          </div>
          {cascadingFields}
        </div>
      </PopoverContent>
    </Popover>
  )
}
