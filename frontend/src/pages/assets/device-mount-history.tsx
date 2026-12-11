import { useState } from "react"
import { Link } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { DataTable, type ColumnDef } from "@/components/data-table"
import { formatDateTime } from "@/lib/format"
import {
  mountsService,
  mountRoles,
  type MountIPEvent,
  type MountPositionEvent,
} from "@/services/work-orders"
import { mountQueries } from "@/pages/work-orders/mount-query"
import { mountUnitRange } from "@/pages/work-orders/mount-planning"

const status = { free: "已释放", in_use: "正式占用", reserved: "已预占", released: "已释放" }

function OrderLink({ id }: { id: string }) {
  return (
    <Link to={"/work-orders/" + id} className="text-primary hover:underline">
      查看关联工单
    </Link>
  )
}

const positions: ColumnDef<MountPositionEvent>[] = [
  {
    accessorKey: "rack_path",
    header: "机柜 / U 位",
    cell: ({ row }) =>
      row.original.rack_path +
      " · " +
      mountUnitRange(row.original.start_unit, row.original.height_u),
  },
  { accessorKey: "state", header: "状态", cell: ({ row }) => status[row.original.state] },
  {
    accessorKey: "effective_at",
    header: "台账时间",
    cell: ({ row }) => formatDateTime(row.original.effective_at),
  },
  {
    accessorKey: "field_at",
    header: "现场时间",
    cell: ({ row }) => formatDateTime(row.original.field_at),
  },
  {
    accessorKey: "order_id",
    header: "来源",
    cell: ({ row }) => <OrderLink id={row.original.order_id} />,
  },
]
const ips: ColumnDef<MountIPEvent>[] = [
  {
    accessorKey: "address",
    header: "IP / 子网",
    cell: ({ row }) => row.original.address + " · " + row.original.cidr,
  },
  {
    accessorKey: "role",
    header: "用途 / 端口",
    cell: ({ row }) =>
      mountRoles[row.original.role] + (row.original.port ? " · " + row.original.port : ""),
  },
  { accessorKey: "to_state", header: "状态", cell: ({ row }) => status[row.original.to_state] },
  {
    accessorKey: "effective_at",
    header: "台账时间",
    cell: ({ row }) => formatDateTime(row.original.effective_at),
  },
  {
    accessorKey: "field_at",
    header: "现场时间",
    cell: ({ row }) => formatDateTime(row.original.field_at),
  },
  {
    accessorKey: "order_id",
    header: "来源",
    cell: ({ row }) => <OrderLink id={row.original.order_id} />,
  },
]

export function DeviceMountHistory({ device }: { device: string }) {
  const [positionPage, setPositionPage] = useState({ pageIndex: 0, pageSize: 20 })
  const [addressPage, setAddressPage] = useState({ pageIndex: 0, pageSize: 20 })
  const positionHistory = useQuery({
    queryKey: mountQueries.device(device, "positions", positionPage),
    queryFn: ({ signal }) =>
      mountsService.positions(
        device,
        { page: positionPage.pageIndex + 1, page_size: positionPage.pageSize },
        signal,
      ),
  })
  const ipHistory = useQuery({
    queryKey: mountQueries.device(device, "ips", addressPage),
    queryFn: ({ signal }) =>
      mountsService.ipHistory(
        device,
        { page: addressPage.pageIndex + 1, page_size: addressPage.pageSize },
        signal,
      ),
  })
  const positionItems = positionHistory.data?.data.items ?? []
  const ipItems = ipHistory.data?.data.items ?? []
  const positionEmpty =
    !positionHistory.isPending && !positionHistory.error && positionItems.length === 0
  const ipEmpty = !ipHistory.isPending && !ipHistory.error && ipItems.length === 0

  return (
    <div className="space-y-4">
      {positionEmpty ? (
        <div className="flex items-center justify-between rounded-lg border border-dashed px-4 py-3 text-xs">
          <span className="font-medium text-foreground">机位履历</span>
          <span className="text-muted-foreground">暂无机位记录</span>
        </div>
      ) : (
        <DataTable
          columns={positions}
          data={positionItems}
          getRowId={(row) => row.id}
          loading={positionHistory.isPending}
          error={positionHistory.error}
          onRetry={() => void positionHistory.refetch()}
          toolbarTitle="机位履历"
          serverFiltering
          hideSearch
          hideRefresh
          emptyTitle="暂无机位记录"
          serverPagination={{
            ...positionPage,
            total: positionHistory.data?.data.total ?? 0,
            onChange: setPositionPage,
          }}
        />
      )}
      {ipEmpty ? (
        <div className="flex items-center justify-between rounded-lg border border-dashed px-4 py-3 text-xs">
          <span className="font-medium text-foreground">IP 履历</span>
          <span className="text-muted-foreground">暂无 IP 分配记录</span>
        </div>
      ) : (
        <DataTable
          columns={ips}
          data={ipItems}
          getRowId={(row) => row.id}
          loading={ipHistory.isPending}
          error={ipHistory.error}
          onRetry={() => void ipHistory.refetch()}
          toolbarTitle="IP 履历"
          serverFiltering
          hideSearch
          hideRefresh
          emptyTitle="暂无 IP 分配记录"
          serverPagination={{
            ...addressPage,
            total: ipHistory.data?.data.total ?? 0,
            onChange: setAddressPage,
          }}
        />
      )}
    </div>
  )
}
