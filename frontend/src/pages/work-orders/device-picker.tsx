import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { DataTable, createSelectColumn, type ColumnDef } from "@/components/data-table"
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
import { notify } from "@/lib/notify"
import { mountsService, type MountDeviceOption } from "@/services/work-orders"
import { mountQueries } from "./mount-query"

const columns: ColumnDef<MountDeviceOption>[] = [
  createSelectColumn<MountDeviceOption>(),
  {
    accessorKey: "asset_code",
    header: "设备",
    cell: ({ row }) => (
      <div>
        <div className="font-medium">{row.original.asset_code}</div>
        <div className="text-xs text-muted-foreground">{row.original.serial_number}</div>
      </div>
    ),
  },
  { accessorKey: "model_name", header: "型号" },
  { accessorKey: "height_u", header: "高度", cell: ({ row }) => row.original.height_u + "U" },
  { accessorKey: "location_path", header: "库房 / 库位" },
]

export function MountDevicePicker({
  included,
  capacity,
  onClose,
  onAdd,
}: {
  included: Set<string>
  capacity: number
  onClose: () => void
  onAdd: (devices: MountDeviceOption[]) => void
}) {
  const [search, setSearch] = useState("")
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 25 })
  const [selected, setSelected] = useState<Map<string, MountDeviceOption>>(() => new Map())
  const debounced = useDebouncedValue(search.trim(), 250)
  const params = {
    page: pagination.pageIndex + 1,
    page_size: pagination.pageSize,
    search: debounced || undefined,
  }
  const devices = useQuery({
    queryKey: mountQueries.options("devices", params),
    queryFn: ({ signal }) => mountsService.devices(params, signal),
  })
  const rows = devices.data?.data.items ?? []

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="min-w-0 sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>选择在库设备</DialogTitle>
          <DialogDescription>支持跨页多选。当前可再添加 {capacity} 台。</DialogDescription>
        </DialogHeader>
        <DataTable
          columns={columns}
          data={rows}
          getRowId={(row) => row.device_id}
          loading={devices.isPending}
          error={devices.error}
          onRetry={() => void devices.refetch()}
          serverFiltering
          serverPagination={{
            ...pagination,
            total: devices.data?.data.total ?? 0,
            onChange: setPagination,
          }}
          pageSizeOptions={[25, 50, 100]}
          viewport={{ mode: "max-height", maxHeight: "min(44svh, 28rem)", stickyHeader: true }}
          externalSearch={{
            value: search,
            onChange: (value) => {
              setSearch(value)
              setPagination((previous) => ({ ...previous, pageIndex: 0 }))
            },
          }}
          searchPlaceholder="搜索资产编号、SN、型号或库房"
          canSelectRow={(row) => !included.has(row.device_id)}
          rowSelectionDisabledReason={() => "已在本单清单内"}
          controlledSelection={{
            value: Object.fromEntries(
              rows.filter((row) => selected.has(row.device_id)).map((row) => [row.device_id, true]),
            ),
            onChange: (chosen) => {
              const next = new Map(selected)
              for (const row of rows) {
                if (chosen[row.device_id] && !included.has(row.device_id))
                  next.set(row.device_id, row)
                else next.delete(row.device_id)
              }
              if (next.size > capacity) {
                notify.error("超出工单剩余数量", "请先取消部分设备的选择。")
                return
              }
              setSelected(next)
            },
          }}
          emptyTitle="暂无可上架的在库设备"
          onRefresh={() => void devices.refetch()}
          isRefreshing={devices.isFetching}
        />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button disabled={!selected.size} onClick={() => onAdd([...selected.values()])}>
            添加所选设备（{selected.size}）
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
