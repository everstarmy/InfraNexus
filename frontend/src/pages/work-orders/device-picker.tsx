import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import type { RowSelectionState } from "@tanstack/react-table"
import { Repeat } from "lucide-react"
import { createSelectColumn, DataTable, type ColumnDef } from "@/components/data-table"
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
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import {
  mountsService,
  workOrderKinds,
  type MountDeviceOption,
  type WorkOrderTaskType,
} from "@/services/work-orders"
import { mountQueries } from "./mount-query"

const columns: ColumnDef<MountDeviceOption>[] = [
  createSelectColumn<MountDeviceOption>(),
  {
    accessorKey: "asset_code",
    header: "资产编码 / 序列号",
    cell: ({ row }) => (
      <div className="min-w-0 space-y-0.5">
        <div className="font-medium break-all">{row.original.asset_code}</div>
        <div className="text-xs text-muted-foreground break-all">{row.original.serial_number}</div>
      </div>
    ),
  },
  {
    accessorKey: "model_name",
    header: "设备型号 / 高度",
    cell: ({ row }) =>
      row.original.height_u > 0
        ? `${row.original.model_name} · ${row.original.height_u}U`
        : row.original.model_name,
  },
  {
    id: "location",
    header: "当前位置",
    cell: ({ row }) =>
      row.original.rack_path || row.original.custody_path || "未定位",
  },
  {
    accessorKey: "lifecycle_state",
    header: "状态",
    cell: ({ row }) => (
      <Badge variant="outline">
        {row.original.lifecycle_state === "in_stock"
          ? "在库"
          : row.original.lifecycle_state === "in_service"
            ? "在服"
            : row.original.lifecycle_state}
      </Badge>
    ),
  },
]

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
  const [selected, setSelected] = useState<Map<string, MountDeviceOption>>(() => new Map())
  const term = useDebouncedValue(search.trim(), 250)
  const params = {
    page: page.pageIndex + 1,
    page_size: page.pageSize,
    search: term || undefined,
    task_type: taskType,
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

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[calc(100svh-2rem)] flex-col sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>选择「{workOrderKinds[taskType]}」目标服务器</DialogTitle>
          <DialogDescription>
            翻页保留勾选，最多还可添加 {Math.max(0, capacity)} 台。
          </DialogDescription>
        </DialogHeader>
        {reusableAvailable.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-xs">
            <span>当前工单前置任务已包含 {reusableAvailable.length} 台未加入本任务的设备</span>
            <Button type="button" size="xs" variant="secondary" onClick={addReusable}>
              <Repeat />
              复用本单已有设备（{Math.min(reusableAvailable.length, capacity)}）
            </Button>
          </div>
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
            searchPlaceholder="搜索资产编码、序列号或型号"
            emptyTitle="没有符合该任务条件的可用服务器"
          />
        </div>
        <DialogFooter>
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
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
