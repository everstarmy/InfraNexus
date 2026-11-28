import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import type { RowSelectionState } from "@tanstack/react-table"
import { FilterX, Repeat } from "lucide-react"
import {
  RackCascader,
  StorageLocationCascader,
} from "@/components/common/location-cascader"
import { createSelectColumn, DataTable, type ColumnDef } from "@/components/data-table"
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert"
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { hardwareSummary } from "@/pages/assets/hardware-summary"
import {
  mountsService,
  workOrderKinds,
  type MountDeviceOption,
  type WorkOrderTaskType,
} from "@/services/work-orders"
import {
  formatDeviceCurrentLocation,
  formatDeviceModel,
  formatLifecycleState,
  SerialNumberBadge,
} from "./device-identity"
import { mountQueries } from "./mount-query"

const ALL_VALUE = "__all__"

const columns: ColumnDef<MountDeviceOption>[] = [
  createSelectColumn<MountDeviceOption>(),
  {
    accessorKey: "model_name",
    header: "设备型号 / 硬件规格",
    cell: ({ row }) => {
      const dev = row.original
      const hw = dev.hardware?.length ? hardwareSummary(dev.hardware) : dev.configuration_name || ""
      return (
        <div className="flex max-w-[260px] min-w-0 flex-col gap-1 whitespace-normal">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-foreground break-words">
              {formatDeviceModel(dev)}
            </span>
            {dev.height_u > 0 && (
              <Badge variant="outline" className="shrink-0 font-mono">
                {dev.height_u}U
              </Badge>
            )}
          </div>
          {hw && (
            <div
              title={hw}
              className="line-clamp-2 break-words whitespace-normal text-xs text-muted-foreground"
            >
              {hw}
            </div>
          )}
        </div>
      )
    },
  },
  {
    accessorKey: "serial_number",
    header: "序列号 (SN)",
    cell: ({ row }) => (
      <div className="flex flex-col items-start gap-1">
        <SerialNumberBadge serial={row.original.serial_number} />
        {row.original.claimed_order_number && (
          <span className="text-xs text-warning">
            占用单号：{row.original.claimed_order_number}
          </span>
        )}
      </div>
    ),
  },
  {
    id: "location",
    header: "当前位置 / 在用 IP",
    cell: ({ row }) => {
      const dev = row.original
      return (
        <div className="flex max-w-[250px] min-w-0 flex-col gap-1 whitespace-normal text-xs">
          <div className="break-words text-foreground">
            {formatDeviceCurrentLocation(dev)}
          </div>
          {(dev.allocated_ips?.length ?? 0) > 0 && (
            <div className="flex flex-wrap gap-1">
              {dev.allocated_ips!.slice(0, 2).map((ip) => (
                <Badge key={ip.address_id} variant="outline" className="font-mono">
                  {ip.address}
                </Badge>
              ))}
              {dev.allocated_ips!.length > 2 && (
                <Badge variant="ghost">+{dev.allocated_ips!.length - 2}</Badge>
              )}
            </div>
          )}
        </div>
      )
    },
  },
  {
    accessorKey: "lifecycle_state",
    header: "状态",
    cell: ({ row }) => (
      <div className="flex flex-col items-start gap-1">
        <Badge
          variant={row.original.lifecycle_state === "in_stock" ? "outline" : "secondary"}
        >
          {formatLifecycleState(row.original.lifecycle_state)}
        </Badge>
        {row.original.security_zone_name && (
          <span className="text-xs text-muted-foreground">
            {row.original.security_zone_name}
          </span>
        )}
      </div>
    ),
  },
]

function taskLocationScope(taskType: WorkOrderTaskType) {
  switch (taskType) {
    case "device.mount":
      return { allowsInStock: true, allowsInService: false }
    case "device.relocate":
    case "device.management_ip":
    case "device.offboard":
      return { allowsInStock: false, allowsInService: true }
    default:
      return { allowsInStock: true, allowsInService: true }
  }
}

export function MountDevicePicker({
  taskType,
  included,
  capacity,
  reusableDevices = [],
  onClose,
  onAdd,
}: {
  taskType: WorkOrderTaskType
  included: Set<string>
  capacity: number
  reusableDevices?: MountDeviceOption[]
  onClose: () => void
  onAdd: (devices: MountDeviceOption[]) => void
}) {
  const [page, setPage] = useState({ pageIndex: 0, pageSize: 25 })
  const [search, setSearch] = useState("")
  const [rackId, setRackId] = useState(ALL_VALUE)
  const [warehouseId, setWarehouseId] = useState(ALL_VALUE)
  const [securityZoneId, setSecurityZoneId] = useState(ALL_VALUE)
  const [selected, setSelected] = useState<Map<string, MountDeviceOption>>(() => new Map())

  const { allowsInStock, allowsInService } = taskLocationScope(taskType)
  const term = useDebouncedValue(search.trim(), 250)

  const racksQuery = useQuery({
    queryKey: mountQueries.options("picker-racks", "all"),
    queryFn: ({ signal }) => mountsService.racks({ page: 1, page_size: 200 }, signal),
    enabled: allowsInService,
    staleTime: 60 * 1000,
  })

  const rackOptions = useMemo(() => racksQuery.data?.data.items ?? [], [racksQuery.data])
  const securityZones = useMemo(() => {
    const map = new Map<string, string>()
    for (const r of rackOptions) {
      if (r.security_zone_id && r.security_zone_name) {
        map.set(r.security_zone_id, r.security_zone_name)
      }
    }
    return [...map.entries()].map(([id, name]) => ({ id, name }))
  }, [rackOptions])

  const zoneSelectItems = useMemo(
    () => [
      { value: ALL_VALUE, label: "全部安全域" },
      ...securityZones.map((z) => ({ value: z.id, label: z.name })),
    ],
    [securityZones],
  )

  const activeRackId = rackId !== ALL_VALUE ? rackId : undefined
  const activeWarehouseId = warehouseId !== ALL_VALUE ? warehouseId : undefined
  const activeZoneId = securityZoneId !== ALL_VALUE ? securityZoneId : undefined

  const params = {
    page: page.pageIndex + 1,
    page_size: page.pageSize,
    search: term || undefined,
    task_type: taskType,
    rack_id: activeRackId,
    warehouse_id: activeWarehouseId,
    security_zone_id: activeZoneId,
  }
  const devices = useQuery({
    queryKey: mountQueries.options("devices", params),
    queryFn: ({ signal }) => mountsService.devices(params, signal),
  })
  const items = devices.data?.data.items ?? []
  const selection: RowSelectionState = Object.fromEntries(
    [...selected.keys()].map((id) => [id, true as const]),
  )
  const limit = capacity - selected.size

  const reusableAvailable = useMemo(
    () => reusableDevices.filter((d) => !included.has(d.id) && !selected.has(d.id)),
    [reusableDevices, included, selected],
  )

  function toggle(next: RowSelectionState) {
    setSelected((current) => {
      const updated = new Map(current)
      for (const item of items) {
        if (included.has(item.id)) continue
        if (next[item.id] && updated.size < capacity) updated.set(item.id, item)
        if (!next[item.id]) updated.delete(item.id)
      }
      return updated
    })
  }

  function addReusable() {
    if (!reusableAvailable.length || capacity <= 0) return
    onAdd(reusableAvailable.slice(0, capacity))
    onClose()
  }

  const hasActiveFilters = Boolean(activeRackId || activeWarehouseId || activeZoneId || search)

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[calc(100svh-2rem)] flex-col gap-4 sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>快速查找「{workOrderKinds[taskType]}」目标服务器</DialogTitle>
          <DialogDescription>
            {allowsInStock && !allowsInService
              ? `按所在库房、品牌型号或序列号 (SN) 快速筛选在库服务器；翻页保留勾选（最多还可添加 ${Math.max(0, capacity)} 台）。`
              : !allowsInStock && allowsInService
                ? `按所在机柜、安全域、型号、序列号 (SN) 或在用 IP 筛选在服服务器；翻页保留勾选（最多还可添加 ${Math.max(0, capacity)} 台）。`
                : `支持按库房、机柜、安全域及型号 / 序列号 (SN) 筛选服务器；翻页保留勾选（最多还可添加 ${Math.max(0, capacity)} 台）。`}
          </DialogDescription>
        </DialogHeader>

        {reusableAvailable.length > 0 && (
          <Alert>
            <Repeat />
            <AlertDescription>
              当前工单其他任务已选 {reusableAvailable.length} 台设备，可直接带入本任务继续编排。
            </AlertDescription>
            <AlertAction>
              <Button type="button" size="xs" variant="secondary" onClick={addReusable}>
                <Repeat data-icon="inline-start" />
                复用本单已有设备（{Math.min(reusableAvailable.length, capacity)}）
              </Button>
            </AlertAction>
          </Alert>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto">
          <DataTable
            columns={columns}
            data={items}
            getRowId={(row) => row.id}
            loading={devices.isPending}
            error={devices.error}
            onRetry={() => void devices.refetch()}
            controlledSelection={{ value: selection, onChange: toggle }}
            canSelectRow={(row) => !included.has(row.id) && (selected.has(row.id) || limit > 0)}
            hideViewOptions
            hideRefresh
            serverFiltering
            serverPagination={{ ...page, total: devices.data?.data.total ?? 0, onChange: setPage }}
            externalSearch={{
              value: search,
              onChange: (value) => {
                setSearch(value)
                setPage((current) => ({ ...current, pageIndex: 0 }))
              },
            }}
            searchPlaceholder="搜索型号、品牌、SN 或 IP"
            searchTrailing={
              <div className="flex flex-wrap items-center gap-2">
                {allowsInStock && (
                  <StorageLocationCascader
                    warehouseOnly
                    includeDisabled
                    allowClear
                    ariaLabel="按库房筛选"
                    placeholder="全部库房"
                    className="w-44"
                    value={activeWarehouseId ? { warehouse_id: activeWarehouseId, bin_id: null } : null}
                    onChange={(next) => {
                      const nextId = next?.warehouse_id ?? ALL_VALUE
                      setWarehouseId(nextId)
                      if (nextId !== ALL_VALUE) setRackId(ALL_VALUE)
                      setPage((cur) => ({ ...cur, pageIndex: 0 }))
                    }}
                  />
                )}

                {allowsInService && (
                  <RackCascader
                    source="work-orders"
                    allowClear
                    ariaLabel="按机柜筛选"
                    placeholder="全部所在机柜"
                    className="w-52"
                    value={activeRackId ?? null}
                    onChange={(next) => {
                      const nextId = next?.rackId ?? ALL_VALUE
                      setRackId(nextId)
                      if (nextId !== ALL_VALUE) setWarehouseId(ALL_VALUE)
                      setPage((cur) => ({ ...cur, pageIndex: 0 }))
                    }}
                  />
                )}

                {allowsInService && securityZones.length > 0 && (
                  <Select
                    value={securityZoneId}
                    items={zoneSelectItems}
                    onValueChange={(v) => {
                      setSecurityZoneId(String(v ?? ALL_VALUE))
                      setPage((cur) => ({ ...cur, pageIndex: 0 }))
                    }}
                  >
                    <SelectTrigger aria-label="按安全域筛选" className="w-40">
                      <SelectValue placeholder="全部安全域" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {zoneSelectItems.map((opt) => (
                          <SelectItem key={opt.value} value={opt.value}>
                            {opt.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                )}

                {hasActiveFilters && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setSearch("")
                      setRackId(ALL_VALUE)
                      setWarehouseId(ALL_VALUE)
                      setSecurityZoneId(ALL_VALUE)
                      setPage((cur) => ({ ...cur, pageIndex: 0 }))
                    }}
                  >
                    <FilterX data-icon="inline-start" />
                    重置
                  </Button>
                )}
              </div>
            }
            emptyTitle="没有匹配当前筛选条件的可用服务器"
          />
        </div>

        <DialogFooter className="flex items-center justify-between gap-2 sm:justify-between">
          <div className="text-xs text-muted-foreground">
            已勾选{" "}
            <span className="font-mono font-semibold text-foreground tabular-nums">
              {selected.size}
            </span>{" "}
            台服务器
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button
              type="button"
              disabled={!selected.size}
              onClick={() => {
                onAdd([...selected.values()])
                onClose()
              }}
            >
              添加所选设备（{selected.size}）
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
