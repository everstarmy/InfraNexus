import { useMemo, useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { ClipboardList, ExternalLink, Plus } from "lucide-react"
import { PageHeader } from "@/components/common/page-header"
import { DataTable, type ColumnDef } from "@/components/data-table"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { formatDateTime } from "@/lib/format"
import {
  mountsService,
  mountStates,
  workOrderKinds,
  type MountOrder,
  type MountState,
  type WorkOrderTaskType,
} from "@/services/work-orders"
import { useAuth } from "@/stores/auth-context"
import { mountQueries } from "./mount-query"
import { orderedTaskTypes, taskPluginRegistry } from "./task-registry"

function stateBadgeVariant(
  state: MountState,
): "default" | "secondary" | "destructive" | "outline" {
  if (state === "completed") return "default"
  if (state === "rejected" || state === "canceled") return "destructive"
  if (state === "draft") return "outline"
  return "secondary"
}

function summarizeOrderTasks(order: MountOrder) {
  const activeTasks = (order.tasks ?? []).filter((t) => t.state !== "canceled")
  const allTasks = activeTasks.length > 0 ? activeTasks : order.tasks ?? []
  const waves = new Set(allTasks.map((t) => t.stage_order))
  const byType = new Map<WorkOrderTaskType, number>()
  for (const task of allTasks) {
    byType.set(task.task_type, (byType.get(task.task_type) ?? 0) + 1)
  }
  return {
    totalTasks: order.tasks?.length ?? 0,
    activeTasks: activeTasks.length,
    waveCount: waves.size,
    typeEntries: Array.from(byType.entries()),
  }
}

export function MountOrdersPage() {
  const navigate = useNavigate()
  const { can } = useAuth()
  const canPlan = can("work-orders:plan")

  const [stateFilter, setStateFilter] = useState<string>("")
  const [taskTypeFilter, setTaskTypeFilter] = useState<string>("")
  const [page, setPage] = useState({ pageIndex: 0, pageSize: 20 })

  const listQuery = useQuery({
    queryKey: mountQueries.list({
      page: page.pageIndex + 1,
      page_size: page.pageSize,
      state: stateFilter || undefined,
      task_type: (taskTypeFilter as WorkOrderTaskType) || undefined,
    }),
    queryFn: ({ signal }) =>
      mountsService.list(
        {
          page: page.pageIndex + 1,
          page_size: page.pageSize,
          state: stateFilter || undefined,
          task_type: (taskTypeFilter as WorkOrderTaskType) || undefined,
        },
        signal,
      ),
  })

  const columns = useMemo<ColumnDef<MountOrder>[]>(
    () => [
      {
        accessorKey: "number",
        header: "工单编号",
        cell: ({ row }) => (
          <Link
            to={`/work-orders/${row.original.id}`}
            className="font-mono text-xs font-medium text-primary hover:underline"
          >
            {row.original.number}
          </Link>
        ),
      },
      {
        accessorKey: "title",
        header: "工单名称 / 流程",
        cell: ({ row }) => (
          <div className="min-w-0 space-y-0.5">
            <div className="truncate font-medium text-foreground">
              {row.original.title}
            </div>
            <div className="truncate text-xs text-muted-foreground">
              {row.original.workflow_snapshot?.name || "默认标准审批流"} · v
              {row.original.version}
            </div>
          </div>
        ),
      },
      {
        id: "tasks",
        header: "子任务编排",
        cell: ({ row }) => {
          const summary = summarizeOrderTasks(row.original)
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              {summary.typeEntries.map(([tt, count]) => {
                const plugin = taskPluginRegistry[tt]
                const Icon = plugin?.icon
                return (
                  <Badge key={tt} variant="secondary" className="gap-1 text-[11px]">
                    {Icon && <Icon className="size-3" />}
                    {workOrderKinds[tt] ?? tt}
                    {count > 1 ? ` · ${count}` : ""}
                  </Badge>
                )
              })}
              <span className="text-xs text-muted-foreground">
                {summary.totalTasks} 任务 / {summary.waveCount || 1} 波次
              </span>
            </div>
          )
        },
      },
      {
        accessorKey: "state",
        header: "状态",
        cell: ({ row }) => (
          <Badge variant={stateBadgeVariant(row.original.state)}>
            {mountStates[row.original.state] ?? row.original.state}
          </Badge>
        ),
      },
      {
        accessorKey: "reservation_expires_at",
        header: "预占到期",
        cell: ({ row }) =>
          row.original.reservation_expires_at ? (
            <span className="text-xs text-muted-foreground">
              {formatDateTime(row.original.reservation_expires_at)}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          ),
      },
      {
        accessorKey: "created_at",
        header: "创建时间",
        cell: ({ row }) => (
          <span className="text-xs text-muted-foreground">
            {formatDateTime(row.original.created_at)}
          </span>
        ),
      },
      {
        id: "actions",
        header: "操作",
        cell: ({ row }) => (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => navigate(`/work-orders/${row.original.id}`)}
          >
            <ExternalLink className="size-3.5" />
            详情
          </Button>
        ),
      },
    ],
    [navigate],
  )

  const items = listQuery.data?.data.items ?? []
  const total = listQuery.data?.data.total ?? 0

  return (
    <div className="space-y-6">
      <PageHeader
        title="多任务设备工单"
        description="支持单工单跨波次组合上架、移位、管理 IP、硬件配置、维保、下线与人工检查；双击任意行可查看详情。"
        icon={ClipboardList}
        badge={<Badge variant="secondary">{total}</Badge>}
        actions={
          canPlan ? (
            <Button type="button" onClick={() => navigate("/work-orders/new")}>
              <Plus className="size-4" />
              新建多任务工单
            </Button>
          ) : undefined
        }
      />

      <DataTable
        columns={columns}
        data={items}
        getRowId={(row) => row.id}
        loading={listQuery.isPending}
        error={listQuery.error}
        onRetry={() => void listQuery.refetch()}
        onRefresh={() => void listQuery.refetch()}
        isRefreshing={listQuery.isFetching}
        serverFiltering
        hideSearch
        onRowDoubleClick={(row) => navigate(`/work-orders/${row.id}`)}
        toolbarTitle={
          <span className="text-sm font-medium text-foreground">
            工单列表（双击行进入详情）
          </span>
        }
        searchTrailing={
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              aria-label="筛选工单状态"
              value={stateFilter}
              onChange={(e) => {
                setStateFilter(e.target.value)
                setPage((p) => ({ ...p, pageIndex: 0 }))
              }}
            >
              <NativeSelectOption value="">全部状态</NativeSelectOption>
              {(Object.keys(mountStates) as MountState[]).map((st) => (
                <NativeSelectOption key={st} value={st}>
                  {mountStates[st]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <NativeSelect
              aria-label="筛选任务类型"
              value={taskTypeFilter}
              onChange={(e) => {
                setTaskTypeFilter(e.target.value)
                setPage((p) => ({ ...p, pageIndex: 0 }))
              }}
            >
              <NativeSelectOption value="">全部任务类型</NativeSelectOption>
              {orderedTaskTypes.map((tt) => (
                <NativeSelectOption key={tt} value={tt}>
                  {workOrderKinds[tt]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        }
        serverPagination={{
          ...page,
          total,
          onChange: setPage,
        }}
        emptyTitle="暂无匹配的多任务工单"
        emptyDescription="可点击右上角新建工单，或前往服务器资产台账勾选设备发起批量作业。"
        emptyAction={
          canPlan ? (
            <Button type="button" onClick={() => navigate("/work-orders/new")}>
              <Plus className="size-4" />
              新建多任务工单
            </Button>
          ) : undefined
        }
      />
    </div>
  )
}

export default MountOrdersPage
