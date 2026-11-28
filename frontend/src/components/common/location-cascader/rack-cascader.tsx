import { useMemo, useState } from "react"
import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { ChevronDown, Server, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { cn } from "@/lib/utils"
import { locationsService, type LocationNode, type RackExt } from "@/services/locations"
import { mountsService, type MountRackOption } from "@/services/work-orders"
import { AsyncComboboxSelect, type ComboboxOption } from "./async-combobox-select"

export interface RackSelectionValue {
  rackId: string
  rackPath: string
  rack?: MountRackOption
  startUnit?: number
}

type NodeLevel = "datacenter" | "building" | "room" | "rack"

interface HierarchyState {
  datacenterId: string
  datacenterName: string
  buildingId: string
  buildingName: string
  roomId: string
  roomName: string
  rackName: string
}

const PAGE_SIZE = 30

function locationNodeToRackOption(node: LocationNode): MountRackOption {
  const ext = (node.ext ?? {}) as Partial<RackExt>
  const pathNames = node.path?.map((p) => p.name) ?? []
  const dc = node.path?.find((p) => p.type === "datacenter")
  const bldg = node.path?.find((p) => p.type === "building")
  const room = node.path?.find((p) => p.type === "room")
  return {
    id: node.uid,
    name: node.name,
    path: pathNames.length > 0 ? [...pathNames, node.name].join(" / ") : node.name,
    type: node.type,
    parent_id: node.parent,
    datacenter_id: dc?.uid ?? null,
    datacenter_name: dc?.name ?? "",
    building_id: bldg?.uid ?? null,
    building_name: bldg?.name ?? "",
    room_id: room?.uid ?? node.parent ?? null,
    room_name: room?.name ?? "",
    height_u: Number(ext.height_u ?? 42),
    free_units: Number(ext.height_u ?? 42),
    security_zone_id: node.security_zone_id ?? null,
    active: node.status === 1,
  }
}

function useLazyLevelQuery({
  source,
  level,
  parentId,
  search,
  enabled,
}: {
  source: "work-orders" | "locations"
  level: NodeLevel
  parentId?: string
  search: string
  enabled: boolean
}) {
  const term = useDebouncedValue(search.trim(), 200)
  return useInfiniteQuery({
    queryKey: ["location-cascader", source, level, parentId ?? "", term],
    queryFn: async ({ signal, pageParam }) => {
      if (source === "locations") {
        const res = await locationsService.list(
          {
            type: level,
            parent: parentId || undefined,
            status: 1,
            search: term || undefined,
            page: pageParam,
            page_size: PAGE_SIZE,
          },
          signal,
        )
        return {
          items: res.data.items.map(locationNodeToRackOption),
          page: res.data.page,
          page_size: res.data.page_size,
          total: res.data.total,
        }
      }
      const res = await mountsService.racks(
        {
          level: level === "rack" ? undefined : level,
          parent_id: level === "rack" ? undefined : parentId || undefined,
          room_id: level === "rack" ? parentId || undefined : undefined,
          search: term || undefined,
          page: pageParam,
          page_size: PAGE_SIZE,
        },
        signal,
      )
      return res.data
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.total > lastPage.page * lastPage.page_size ? lastPage.page + 1 : undefined,
    enabled,
    staleTime: 30 * 1000,
  })
}

/**
 * Clean, scalable 4-level lazy cascading dropdowns: 数据中心 -> 楼栋 -> 机房 -> 机柜.
 * Each level fetches only children of the selected parent with server-side search & pagination.
 */
export function RackLocationCascader({
  value,
  initialRack,
  source = "work-orders",
  layout = "stacked",
  disabledRackIds,
  disabled = false,
  allowClear = true,
  size = "default",
  idPrefix = "rack-cascader",
  onChange,
  className,
}: {
  value?: string
  initialRack?: MountRackOption
  source?: "work-orders" | "locations"
  layout?: "stacked" | "grid"
  disabledRackIds?: ReadonlySet<string>
  disabled?: boolean
  allowClear?: boolean
  size?: "default" | "sm"
  idPrefix?: string
  onChange: (rack: MountRackOption | null) => void
  className?: string
}) {
  const [dcOpen, setDcOpen] = useState(false)
  const [bldgOpen, setBldgOpen] = useState(false)
  const [roomOpen, setRoomOpen] = useState(false)
  const [rackOpen, setRackOpen] = useState(false)

  const [dcSearch, setDcSearch] = useState("")
  const [bldgSearch, setBldgSearch] = useState("")
  const [roomSearch, setRoomSearch] = useState("")
  const [rackSearch, setRackSearch] = useState("")

  // User-picked hierarchy state (null means derive from hydrated initial rack when available)
  const [picked, setPicked] = useState<HierarchyState | null>(null)

  // Hydrate ancestor chain when an initial rackId is provided without ancestor metadata
  const hydrateQuery = useQuery({
    queryKey: ["location-cascader-hydrate", source, value ?? ""],
    queryFn: async ({ signal }) => {
      if (!value) return null
      if (source === "locations") {
        const res = await locationsService.get(value, signal)
        return locationNodeToRackOption(res.data)
      }
      const res = await mountsService.racks({ rack_id: value, page: 1, page_size: 1 }, signal)
      return res.data.items.find((r) => r.id === value) ?? null
    },
    enabled: Boolean(value) && !picked && !initialRack?.room_id,
    staleTime: 60 * 1000,
  })

  const hydratedRack = initialRack?.id === value ? initialRack : hydrateQuery.data ?? undefined

  const effective: HierarchyState = useMemo(() => {
    if (picked) return picked
    if (hydratedRack) {
      return {
        datacenterId: hydratedRack.datacenter_id ?? "",
        datacenterName: hydratedRack.datacenter_name ?? "",
        buildingId: hydratedRack.building_id ?? "",
        buildingName: hydratedRack.building_name ?? "",
        roomId: hydratedRack.room_id ?? "",
        roomName: hydratedRack.room_name ?? "",
        rackName: hydratedRack.name ?? "",
      }
    }
    return {
      datacenterId: "",
      datacenterName: "",
      buildingId: "",
      buildingName: "",
      roomId: "",
      roomName: "",
      rackName: "",
    }
  }, [picked, hydratedRack])

  const dcQuery = useLazyLevelQuery({
    source,
    level: "datacenter",
    search: dcSearch,
    enabled: !disabled && dcOpen,
  })
  const bldgQuery = useLazyLevelQuery({
    source,
    level: "building",
    parentId: effective.datacenterId,
    search: bldgSearch,
    enabled: !disabled && Boolean(effective.datacenterId) && bldgOpen,
  })
  const roomQuery = useLazyLevelQuery({
    source,
    level: "room",
    parentId: effective.buildingId,
    search: roomSearch,
    enabled: !disabled && Boolean(effective.buildingId) && roomOpen,
  })
  const rackQuery = useLazyLevelQuery({
    source,
    level: "rack",
    parentId: effective.roomId,
    search: rackSearch,
    enabled: !disabled && Boolean(effective.roomId) && rackOpen,
  })

  const dcItems = useMemo(
    () => dcQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [dcQuery.data],
  )
  const bldgItems = useMemo(
    () => bldgQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [bldgQuery.data],
  )
  const roomItems = useMemo(
    () => roomQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [roomQuery.data],
  )
  const rackItems = useMemo(
    () => rackQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [rackQuery.data],
  )

  const dcOptions: ComboboxOption[] = useMemo(
    () => dcItems.map((n) => ({ id: n.id, label: n.name })),
    [dcItems],
  )
  const bldgOptions: ComboboxOption[] = useMemo(
    () => bldgItems.map((n) => ({ id: n.id, label: n.name })),
    [bldgItems],
  )
  const roomOptions: ComboboxOption[] = useMemo(
    () => roomItems.map((n) => ({ id: n.id, label: n.name })),
    [roomItems],
  )
  const rackOptions: ComboboxOption[] = useMemo(
    () =>
      rackItems.map((r) => ({
        id: r.id,
        label: r.name,
        detail: r.security_zone_name ? `安全域：${r.security_zone_name}` : undefined,
        badge: `${r.height_u}U · 空闲 ${r.free_units}U`,
        disabled: Boolean(disabledRackIds?.has(r.id)) && r.id !== value,
      })),
    [rackItems, disabledRackIds, value],
  )

  const fieldSpan = layout === "grid" ? "col-span-12 sm:col-span-6 lg:col-span-3" : "col-span-12"

  return (
    <div className={cn("grid grid-cols-12 gap-2.5", className)}>
      <Field className={fieldSpan}>
        <FieldLabel htmlFor={`${idPrefix}-dc`} className="text-xs">
          1. 数据中心
        </FieldLabel>
        <AsyncComboboxSelect
          id={`${idPrefix}-dc`}
          ariaLabel="数据中心"
          placeholder="请选择数据中心"
          value={effective.datacenterId}
          valueLabel={effective.datacenterName}
          options={dcOptions}
          loading={dcQuery.isPending && dcOpen}
          error={dcQuery.error}
          hasMore={dcQuery.hasNextPage}
          loadingMore={dcQuery.isFetchingNextPage}
          onLoadMore={() => void dcQuery.fetchNextPage()}
          onRetry={() => void dcQuery.refetch()}
          search={dcSearch}
          onSearch={setDcSearch}
          onOpenChange={setDcOpen}
          allowClear={allowClear}
          disabled={disabled}
          size={size}
          emptyText="未找到匹配的数据中心"
          onChange={(nextId) => {
            if (!nextId) {
              setPicked({
                datacenterId: "",
                datacenterName: "",
                buildingId: "",
                buildingName: "",
                roomId: "",
                roomName: "",
                rackName: "",
              })
              onChange(null)
              return
            }
            const node = dcItems.find((n) => n.id === nextId)
            setPicked({
              datacenterId: nextId,
              datacenterName: node?.name ?? "",
              buildingId: "",
              buildingName: "",
              roomId: "",
              roomName: "",
              rackName: "",
            })
            onChange(null)
          }}
        />
      </Field>

      <Field className={fieldSpan}>
        <FieldLabel htmlFor={`${idPrefix}-building`} className="text-xs">
          2. 楼栋
        </FieldLabel>
        <AsyncComboboxSelect
          id={`${idPrefix}-building`}
          ariaLabel="楼栋"
          placeholder={effective.datacenterId ? "请选择楼栋" : "请先选择数据中心"}
          value={effective.buildingId}
          valueLabel={effective.buildingName}
          options={bldgOptions}
          loading={bldgQuery.isPending && bldgOpen}
          error={bldgQuery.error}
          hasMore={bldgQuery.hasNextPage}
          loadingMore={bldgQuery.isFetchingNextPage}
          onLoadMore={() => void bldgQuery.fetchNextPage()}
          onRetry={() => void bldgQuery.refetch()}
          search={bldgSearch}
          onSearch={setBldgSearch}
          onOpenChange={setBldgOpen}
          allowClear={allowClear}
          disabled={disabled || !effective.datacenterId}
          size={size}
          emptyText="该数据中心下暂无楼栋"
          onChange={(nextId) => {
            if (!nextId) {
              setPicked({
                ...effective,
                buildingId: "",
                buildingName: "",
                roomId: "",
                roomName: "",
                rackName: "",
              })
              onChange(null)
              return
            }
            const node = bldgItems.find((n) => n.id === nextId)
            setPicked({
              ...effective,
              buildingId: nextId,
              buildingName: node?.name ?? "",
              roomId: "",
              roomName: "",
              rackName: "",
            })
            onChange(null)
          }}
        />
      </Field>

      <Field className={fieldSpan}>
        <FieldLabel htmlFor={`${idPrefix}-room`} className="text-xs">
          3. 机房
        </FieldLabel>
        <AsyncComboboxSelect
          id={`${idPrefix}-room`}
          ariaLabel="机房"
          placeholder={effective.buildingId ? "请选择机房" : "请先选择楼栋"}
          value={effective.roomId}
          valueLabel={effective.roomName}
          options={roomOptions}
          loading={roomQuery.isPending && roomOpen}
          error={roomQuery.error}
          hasMore={roomQuery.hasNextPage}
          loadingMore={roomQuery.isFetchingNextPage}
          onLoadMore={() => void roomQuery.fetchNextPage()}
          onRetry={() => void roomQuery.refetch()}
          search={roomSearch}
          onSearch={setRoomSearch}
          onOpenChange={setRoomOpen}
          allowClear={allowClear}
          disabled={disabled || !effective.buildingId}
          size={size}
          emptyText="该楼栋下暂无机房"
          onChange={(nextId) => {
            if (!nextId) {
              setPicked({
                ...effective,
                roomId: "",
                roomName: "",
                rackName: "",
              })
              onChange(null)
              return
            }
            const node = roomItems.find((n) => n.id === nextId)
            setPicked({
              ...effective,
              roomId: nextId,
              roomName: node?.name ?? "",
              rackName: "",
            })
            onChange(null)
          }}
        />
      </Field>

      <Field className={fieldSpan}>
        <FieldLabel htmlFor={`${idPrefix}-rack`} className="text-xs">
          4. 机柜
        </FieldLabel>
        <AsyncComboboxSelect
          id={`${idPrefix}-rack`}
          ariaLabel="机柜"
          placeholder={effective.roomId ? "请选择机柜" : "请先选择机房"}
          value={value ?? ""}
          valueLabel={effective.rackName}
          options={rackOptions}
          loading={rackQuery.isPending && rackOpen}
          error={rackQuery.error}
          hasMore={rackQuery.hasNextPage}
          loadingMore={rackQuery.isFetchingNextPage}
          onLoadMore={() => void rackQuery.fetchNextPage()}
          onRetry={() => void rackQuery.refetch()}
          search={rackSearch}
          onSearch={setRackSearch}
          onOpenChange={setRackOpen}
          allowClear={allowClear}
          disabled={disabled || !effective.roomId}
          size={size}
          emptyText="该机房下暂无启用机柜"
          onChange={(nextId) => {
            if (!nextId) {
              setPicked({ ...effective, rackName: "" })
              onChange(null)
              return
            }
            const matched = rackItems.find((r) => r.id === nextId)
            if (matched) {
              setPicked({
                ...effective,
                datacenterId: matched.datacenter_id ?? effective.datacenterId,
                datacenterName: matched.datacenter_name || effective.datacenterName,
                buildingId: matched.building_id ?? effective.buildingId,
                buildingName: matched.building_name || effective.buildingName,
                roomId: matched.room_id ?? effective.roomId,
                roomName: matched.room_name || effective.roomName,
                rackName: matched.name,
              })
              onChange(matched)
            }
          }}
        />
      </Field>
    </div>
  )
}

/**
 * Compact popover filter trigger for toolbars (e.g. MountDevicePicker "按机柜筛选").
 * Opens a tidy 4-step cascading dropdown popover (数据中心 -> 楼栋 -> 机房 -> 机柜) with lazy loading.
 */
export function RackCascader({
  value,
  valueLabel,
  source = "work-orders",
  placeholder = "选择机柜位置",
  ariaLabel = "选择机柜位置",
  allowClear = true,
  disabled = false,
  size = "default",
  id,
  "aria-invalid": ariaInvalid,
  className,
  onChange,
}: {
  value?: string | null
  valueLabel?: string
  source?: "work-orders" | "locations"
  placeholder?: string
  ariaLabel?: string
  allowClear?: boolean
  disabled?: boolean
  size?: "default" | "sm"
  id?: string
  "aria-invalid"?: boolean
  className?: string
  onChange: (next: RackSelectionValue | null) => void
}) {
  const [open, setOpen] = useState(false)
  const [selectedRack, setSelectedRack] = useState<MountRackOption | undefined>(undefined)

  const fullPathLabel = value
    ? (selectedRack?.id === value ? selectedRack.path || selectedRack.name : valueLabel) || "已选机柜"
    : ""
  const displayLabel = value
    ? selectedRack?.id === value
      ? selectedRack.room_name
        ? `${selectedRack.name} · ${selectedRack.room_name}`
        : selectedRack.name
      : valueLabel || "已选机柜"
    : ""

  return (
    <Popover open={open} onOpenChange={setOpen}>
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
              title={fullPathLabel || placeholder}
              className={cn(
                "w-full justify-between gap-2 bg-background font-normal",
                size === "sm" && "text-xs",
                allowClear && value && "pr-8",
                !displayLabel && "text-muted-foreground",
              )}
            />
          }
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <Server className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{displayLabel || placeholder}</span>
          </span>
          {!allowClear || !value ? (
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          ) : null}
        </PopoverTrigger>

        {allowClear && value && !disabled && (
          <button
            type="button"
            aria-label={`清除${ariaLabel}`}
            onClick={(e) => {
              e.stopPropagation()
              setSelectedRack(undefined)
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
            <span className="text-xs font-semibold text-foreground">级联定位机柜</span>
            {allowClear && value && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  setSelectedRack(undefined)
                  onChange(null)
                  setOpen(false)
                }}
              >
                清空
              </Button>
            )}
          </div>

          <RackLocationCascader
            value={value ?? undefined}
            initialRack={selectedRack}
            source={source}
            layout="stacked"
            size="sm"
            allowClear={allowClear}
            onChange={(rack) => {
              if (rack) {
                setSelectedRack(rack)
                onChange({ rackId: rack.id, rackPath: rack.path || rack.name, rack })
                setOpen(false)
              } else {
                setSelectedRack(undefined)
                onChange(null)
              }
            }}
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}
