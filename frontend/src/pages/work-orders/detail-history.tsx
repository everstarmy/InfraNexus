import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { DataTable, type ColumnDef } from "@/components/data-table"
import { Badge } from "@/components/ui/badge"
import { formatDateTime } from "@/lib/format"
import {
  mountsService,
  mountOutcomes,
  mountStates,
  type MountDeviceOption,
  type MountEvent,
  type MountFact,
  type MountState,
  type WorkOrderTask,
} from "@/services/work-orders"
import { formatDeviceHeadline } from "./device-identity"
import { mountQueries } from "./mount-query"

const actionLabels: Record<string, string> = {
  create: "新建草稿",
  update: "保存草稿",
  submit: "提交审批",
  withdraw: "撤回审批",
  approve: "允许执行确认通过",
  reject: "驳回审批",
  renew: "延长预占",
  assign: "指派执行人",
  claim_task: "认领子任务",
  start: "开始现场执行",
  auto_execute: "系统自动执行",
  record_execution: "登记现场结果",
  cancel_task: "局部撤销子任务",
  submit_acceptance: "提交验收",
  return: "退回现场执行",
  accept: "验收并归档",
  cancel: "撤销工单",
  expire: "预占到期释放",
}

export function MountActionHistory({ order }: { order: string }) {
  const [page, setPage] = useState({ pageIndex: 0, pageSize: 25 })
  const history = useQuery({
    queryKey: mountQueries.history(order, page.pageIndex + 1, page.pageSize),
    queryFn: ({ signal }) =>
      mountsService.history(order, { page: page.pageIndex + 1, page_size: page.pageSize }, signal),
  })
  const columns = useMemo<ColumnDef<MountEvent>[]>(
    () => [
      {
        accessorKey: "action_type",
        header: "动作",
        cell: ({ row }) => actionLabels[row.original.action_type] ?? row.original.action_type,
      },
      {
        id: "transition",
        header: "状态变更",
        cell: ({ row }) => {
          const from = row.original.from_state
            ? mountStates[row.original.from_state as MountState] ?? row.original.from_state
            : ""
          const to = mountStates[row.original.to_state as MountState] ?? row.original.to_state
          return from ? `${from} → ${to}` : to
        },
      },
      {
        accessorKey: "actor_name",
        header: "操作人",
        cell: ({ row }) => row.original.actor_name || "系统",
      },
      {
        accessorKey: "created_at",
        header: "操作时间",
        cell: ({ row }) => formatDateTime(row.original.created_at),
      },
      {
        accessorKey: "comment",
        header: "说明",
        cell: ({ row }) => (
          <span className="block max-w-sm whitespace-normal break-words">
            {row.original.comment || "—"}
          </span>
        ),
      },
    ],
    [],
  )
  return (
    <DataTable
      columns={columns}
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

export function MountFieldHistory({
  order,
  tasks,
  deviceContext,
}: {
  order: string
  tasks: WorkOrderTask[]
  deviceContext?: Record<string, MountDeviceOption>
}) {
  const [page, setPage] = useState({ pageIndex: 0, pageSize: 25 })
  const taskMap = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks])
  const facts = useQuery({
    queryKey: mountQueries.facts(order, page.pageIndex + 1, page.pageSize),
    queryFn: ({ signal }) =>
      mountsService.facts(order, { page: page.pageIndex + 1, page_size: page.pageSize }, signal),
  })
  const columns = useMemo<ColumnDef<MountFact>[]>(
    () => [
      {
        id: "task",
        header: "所属任务",
        cell: ({ row }) => {
          const t = taskMap.get(row.original.task_id)
          return t ? `#${t.stage_order} ${t.title}` : row.original.task_id
        },
      },
      {
        id: "subject",
        header: "目标设备 / 检查项",
        cell: ({ row }) => {
          if (row.original.device_id) {
            const dev = deviceContext?.[row.original.device_id]
            return dev
              ? formatDeviceHeadline(dev, row.original.device_id)
              : row.original.device_id
          }
          return row.original.subject_key
        },
      },
      {
        accessorKey: "outcome",
        header: "结果",
        cell: ({ row }) => (
          <Badge variant={row.original.outcome === "restored" ? "outline" : "secondary"}>
            {mountOutcomes[row.original.outcome] ?? row.original.outcome}
          </Badge>
        ),
      },
      {
        accessorKey: "evidence",
        header: "现场说明",
        cell: ({ row }) => (
          <span className="block max-w-sm whitespace-normal break-words">
            {row.original.evidence || "—"}
          </span>
        ),
      },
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
    [deviceContext, taskMap],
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
      emptyTitle="尚无现场执行记录"
      serverPagination={{ ...page, total: facts.data?.data.total ?? 0, onChange: setPage }}
    />
  )
}
