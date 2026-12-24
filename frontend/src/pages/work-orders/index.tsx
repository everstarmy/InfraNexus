import { useMemo, useState } from "react"
import { Link, useNavigate, useSearchParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { ExternalLink, Plus } from "lucide-react"
import { CopyableCode } from "@/components/common/copyable-code"
import { DataTable, DataTableCard, type ColumnDef } from "@/components/data-table"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { formatDateTime } from "@/lib/format"
import {
  mountsService,
  mountStates,
  workOrderKinds,
  type MountOrder,
  type MountState,
  type WorkOrderScope,
  type WorkOrderTaskType,
} from "@/services/work-orders"
import { useAuth } from "@/stores/auth-context"
import { mountQueries } from "./mount-query"
import { orderedTaskTypes, taskPluginRegistry } from "./task-registry"

const ALL_VALUE = "__all__"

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
  const completedCount = activeTasks.filter((t) => t.state === "completed").length
  const waves = new Set(allTasks.map((t) => t.stage_order))
  const byType = new Map<WorkOrderTaskType, number>()
  for (const task of allTasks) {
    byType.set(task.task_type, (byType.get(task.task_type) ?? 0) + 1)
  }
  return {
    totalTasks: order.tasks?.length ?? 0,
    activeTasks: activeTasks.length,
    completedCount,
    waveCount: waves.size,
    typeEntries: Array.from(byType.entries()),
  }
}

function summarizeExecutors(order: MountOrder): string {
  const active = (order.tasks ?? []).filter((t) => t.state !== "canceled")
  if (active.length === 0) return "—"
  const names = new Set<string>()
  let unassigned = 0
  for (const t of active) {
    if (t.assignee_id) {
      names.add(t.assignee_name || t.assignee_id)
    } else if (t.execution_mode !== "auto") {
      unassigned++
    }
  }
  if (names.size === 0) return unassigned > 0 ? "待认领" : "系统自动"
  const list = [...names].join("、")
  return unassigned > 0 ? `${list}（含待认领）` : list
}

const scopeTabs: { value: WorkOrderScope; label: string }[] = [
  { value: "all", label: "全部工单" },
  { value: "my_approval", label: "待我审批" },
  { value: "my_execution", label: "待我执行" },
  { value: "my_acceptance", label: "待我验收" },
  { value: "expiring_reservations", label: "24 小时内预占到期" },
  { value: "my_created", label: "我发起的" },
]

const stateSelectItems = [
  { value: ALL_VALUE, label: "全部状态" },
  ...(Object.keys(mountStates) as MountState[]).map((st) => ({
    value: st,
    label: mountStates[st],
  })),
]

const taskTypeSelectItems = [
  { value: ALL_VALUE, label: "全部任务类型" },
  ...orderedTaskTypes.map((tt) => ({
    value: tt,
    label: workOrderKinds[tt],
  })),
]

export function MountOrdersPage() {
  const navigate = useNavigate()
  const { can } = useAuth()
  const canPlan = can("work-orders:plan")

  const [params, setParams] = useSearchParams()
  const scope = scopeTabs.find((tab) => tab.value === params.get("scope"))?.value ?? "all"
  const [stateFilter, setStateFilter] = useState<string>(ALL_VALUE)
  const [taskTypeFilter, setTaskTypeFilter] = useState<string>(ALL_VALUE)
  const [page, setPage] = useState({ pageIndex: 0, pageSize: 20 })

  const activeState = stateFilter === ALL_VALUE ? undefined : stateFilter
  const activeTaskType =
    taskTypeFilter === ALL_VALUE ? undefined : (taskTypeFilter as WorkOrderTaskType)

  const listQuery = useQuery({
    queryKey: mountQueries.list({
      page: page.pageIndex + 1,
      page_size: page.pageSize,
      state: activeState,
      task_type: activeTaskType,
      scope: scope === "all" ? undefined : scope,
    }),
    queryFn: ({ signal }) =>
      mountsService.list(
        {
          page: page.pageIndex + 1,
          page_size: page.pageSize,
          state: activeState,
          task_type: activeTaskType,
          scope: scope === "all" ? undefined : scope,
        },
        signal,
      ),
  })

  const columns = useMemo<ColumnDef<MountOrder>[]>(
    () => [
      {
        accessorKey: "number",
        header: "工单编号",
        size: 160,
        cell: ({ row }) => (
          <CopyableCode
            value={row.original.number}
            to={`/work-orders/${row.original.id}`}
          />
        ),
      },
      {
        accessorKey: "title",
        header: "工单名称 / 流程",
        size: 210,
        cell: ({ row }) => (
          <div className="flex max-w-[220px] min-w-0 flex-col gap-0.5">
            <Link
              to={`/work-orders/${row.original.id}`}
              className="truncate font-medium text-foreground hover:text-primary hover:underline"
              title={row.original.title}
            >
              {row.original.title}
            </Link>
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
        size: 230,
        cell: ({ row }) => {
          const summary = summarizeOrderTasks(row.original)
          return (
            <div className="flex max-w-[240px] flex-wrap items-center gap-1.5">
              {summary.typeEntries.map(([tt, count]) => {
                const plugin = taskPluginRegistry[tt]
                const Icon = plugin?.icon
                return (
                  <Badge key={tt} variant="secondary">
                    {Icon && <Icon data-icon="inline-start" />}
                    {workOrderKinds[tt] ?? tt}
                    {count > 1 ? ` · ${count}` : ""}
                  </Badge>
                )
              })}
              <span className="font-mono text-xs text-muted-foreground tabular-nums">
                完成 {summary.completedCount}/{summary.activeTasks || summary.totalTasks} ·{" "}
                {summary.waveCount || 1} 波次
              </span>
            </div>
          )
        },
      },
      {
        id: "executors",
        header: "执行人",
        size: 112,
        cell: ({ row }) => (
          <span className="block max-w-[112px] truncate text-xs text-muted-foreground" title={summarizeExecutors(row.original)}>
            {summarizeExecutors(row.original)}
          </span>
        ),
      },
      {
        accessorKey: "state",
        header: "状态",
        size: 88,
        cell: ({ row }) => (
          <Badge variant={stateBadgeVariant(row.original.state)}>
            {mountStates[row.original.state] ?? row.original.state}
          </Badge>
        ),
      },
      {
        accessorKey: "reservation_expires_at",
        header: "预占到期",
        size: 136,
        cell: ({ row }) =>
          row.original.reservation_expires_at ? (
            <span className="font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums">
              {formatDateTime(row.original.reservation_expires_at)}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          ),
      },
      {
        accessorKey: "created_at",
        header: "创建时间",
        size: 136,
        cell: ({ row }) => (
          <span className="font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums">
            {formatDateTime(row.original.created_at)}
          </span>
        ),
      },
      {
        id: "actions",
        header: "操作",
        size: 76,
        cell: ({ row }) => (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => navigate(`/work-orders/${row.original.id}`)}
          >
            <ExternalLink data-icon="inline-start" />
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
    <div className="table-workspace flex min-w-0 flex-col gap-3">
      <DataTableCard
        className="table-workspace-body"
        label="多任务设备工单"
        pageTitle="多任务设备工单"
        pageActions={
          canPlan ? (
            <Button type="button" onClick={() => navigate("/work-orders/new")}>
              <Plus data-icon="inline-start" />
              新建多任务工单
            </Button>
          ) : undefined
        }
        error={listQuery.error}
        hasData={Boolean(listQuery.data)}
        onRetry={() => void listQuery.refetch()}
        retrying={listQuery.isFetching}
      >
        <DataTable
          viewport={{ mode: "fill", mobileContent: true, pending: listQuery.isFetching }}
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
          searchLeading={
            <div className="max-w-full overflow-x-auto overflow-y-hidden">
              <ToggleGroup
                variant="outline"
                size="sm"
                spacing={0}
                value={[scope]}
                aria-label="工单待办视角"
                onValueChange={(vals) => {
                  const next = vals[0] as WorkOrderScope | undefined
                  if (!next) return
                  setParams((prev) => {
                    if (next === "all") prev.delete("scope")
                    else prev.set("scope", next)
                    return prev
                  })
                  setPage((p) => ({ ...p, pageIndex: 0 }))
                }}
              >
                {scopeTabs.map((tab) => (
                  <ToggleGroupItem key={tab.value} value={tab.value}>
                    {tab.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          }
          searchTrailing={
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <Select
                value={stateFilter}
                items={stateSelectItems}
                onValueChange={(v) => {
                  setStateFilter(String(v ?? ALL_VALUE))
                  setPage((p) => ({ ...p, pageIndex: 0 }))
                }}
              >
                <SelectTrigger aria-label="筛选工单状态" className="min-w-32 flex-1 sm:w-36 sm:flex-none">
                  <SelectValue placeholder="全部状态"/>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {stateSelectItems.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>

              <Select
                value={taskTypeFilter}
                items={taskTypeSelectItems}
                onValueChange={(v) => {
                  setTaskTypeFilter(String(v ?? ALL_VALUE))
                  setPage((p) => ({ ...p, pageIndex: 0 }))
                }}
              >
                <SelectTrigger aria-label="筛选任务类型" className="min-w-36 flex-1 sm:w-40 sm:flex-none">
                  <SelectValue placeholder="全部任务类型"/>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {taskTypeSelectItems.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
          }
          serverPagination={{
            ...page,
            total,
            onChange: setPage,
          }}
          emptyTitle="暂无匹配的多任务工单"
          emptyAction={
            canPlan ? (
              <Button type="button" onClick={() => navigate("/work-orders/new")}>
                <Plus data-icon="inline-start"/>
                新建多任务工单
              </Button>
            ) : undefined
          }
        />
      </DataTableCard>
    </div>
  )
}

export default MountOrdersPage
