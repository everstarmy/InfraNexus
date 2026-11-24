import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { DataTable, type ColumnDef } from "@/components/data-table"
import { Badge } from "@/components/ui/badge"
import { formatDateTime } from "@/lib/format"
import {
  mountsService,
  mountOutcomes,
  type MountEvent,
  type MountFact,
  type MountPlanItem,
} from "@/services/work-orders"
import { mountQueries } from "./mount-query"

const actionLabels: Record<string, string> = {
  create: "新建草稿",
  update: "保存草稿",
  submit: "提交审批",
  withdraw: "撤回审批",
  approve: "审批通过并预占",
  reject: "驳回审批",
  renew: "延长预占",
  start: "开始现场上架",
  record: "登记现场结果",
  "submit-acceptance": "提交验收",
  return: "退回现场执行",
  accept: "验收并归档",
  cancel: "撤销",
  expire: "预占到期释放",
}

const historyColumns: ColumnDef<MountEvent>[] = [
  {
    accessorKey: "action",
    header: "动作",
    cell: ({ row }) => actionLabels[row.original.action] ?? row.original.action,
  },
  {
    accessorKey: "actor_name",
    header: "操作人",
    cell: ({ row }) => row.original.actor_name || "系统",
  },
  {
    accessorKey: "recorded_at",
    header: "登记时间",
    cell: ({ row }) => formatDateTime(row.original.recorded_at),
  },
  { accessorKey: "reason", header: "说明", cell: ({ row }) => row.original.reason || "—" },
  { accessorKey: "version", header: "版本" },
]

export function MountActionHistory({ order }: { order: string }) {
  const [page, setPage] = useState({ pageIndex: 0, pageSize: 25 })
  const history = useQuery({
    queryKey: mountQueries.history(order, page.pageIndex + 1, page.pageSize),
    queryFn: ({ signal }) =>
      mountsService.history(order, { page: page.pageIndex + 1, page_size: page.pageSize }, signal),
  })
  return (
    <DataTable
      columns={historyColumns}
      data={history.data?.data.items ?? []}
      getRowId={(row) => row.id}
      loading={history.isPending}
      error={history.error}
      onRetry={() => void history.refetch()}
      serverFiltering
      hideSearch
      hideRefresh
      emptyTitle="暂无操作历史"
      serverPagination={{ ...page, total: history.data?.data.total ?? 0, onChange: setPage }}
    />
  )
}

export function MountFieldHistory({ order, items }: { order: string; items: MountPlanItem[] }) {
  const [page, setPage] = useState({ pageIndex: 0, pageSize: 25 })
  const names = useMemo(
    () =>
      new Map(items.map((item) => [item.device_id, item.asset_code + " · " + item.serial_number])),
    [items],
  )
  const facts = useQuery({
    queryKey: mountQueries.facts(order, page.pageIndex + 1, page.pageSize),
    queryFn: ({ signal }) =>
      mountsService.facts(order, { page: page.pageIndex + 1, page_size: page.pageSize }, signal),
  })
  const columns = useMemo<ColumnDef<MountFact>[]>(
    () => [
      {
        accessorKey: "device_id",
        header: "设备 / SN",
        cell: ({ row }) => names.get(row.original.device_id) ?? row.original.device_id,
      },
      {
        accessorKey: "outcome",
        header: "结果",
        cell: ({ row }) => (
          <Badge variant={row.original.outcome === "failed" ? "destructive" : "secondary"}>
            {mountOutcomes[row.original.outcome]}
          </Badge>
        ),
      },
      { accessorKey: "evidence", header: "现场说明" },
      {
        accessorKey: "effective_at",
        header: "现场时间",
        cell: ({ row }) => formatDateTime(row.original.effective_at),
      },
      {
        accessorKey: "recorded_at",
        header: "登记时间",
        cell: ({ row }) => formatDateTime(row.original.recorded_at),
      },
    ],
    [names],
  )
  return (
    <DataTable
      columns={columns}
      data={facts.data?.data.items ?? []}
      getRowId={(row) => row.id}
      loading={facts.isPending}
      error={facts.error}
      onRetry={() => void facts.refetch()}
      serverFiltering
      hideSearch
      hideRefresh
      emptyTitle="暂无现场记录"
      serverPagination={{ ...page, total: facts.data?.data.total ?? 0, onChange: setPage }}
    />
  )
}
