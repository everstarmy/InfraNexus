import { useMemo, useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Copy, Plus, Power, PowerOff, Trash2 } from "lucide-react"
import { BuiltinBadge, StatusDot } from "@/components/common/badges"
import { useConfirm } from "@/components/common/confirm-dialog"
import { DataTable, DataTableCard, type ColumnDef } from "@/components/data-table"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { notify } from "@/lib/notify"
import { formatDateTime } from "@/lib/format"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import {
  mountsService,
  workOrderKinds,
  type WorkflowTemplate,
} from "@/services/work-orders"
import { useAuth } from "@/stores/auth-context"
import { mountQueries } from "./mount-query"

const modeNames: Record<string, string> = {
  none: "免审批",
  single: "单签",
  any: "或签",
  all: "会签",
}

export function WorkflowTemplatesPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const { can } = useAuth()
  const canManage = can("work-orders:workflow:manage")

  const [search, setSearch] = useState("")
  const debounced = useDebouncedValue(search.trim(), 250)
  const [page, setPage] = useState({ pageIndex: 0, pageSize: 20 })

  const queryParams = {
    page: page.pageIndex + 1,
    page_size: page.pageSize,
    search: debounced || undefined,
    include_disabled: true,
  }

  const listQuery = useQuery({
    queryKey: mountQueries.workflowTemplates(queryParams),
    queryFn: ({ signal }) => mountsService.workflowTemplates.list(queryParams, signal),
  })

  const statusMut = useMutation({
    mutationFn: (item: WorkflowTemplate) =>
      mountsService.workflowTemplates.setStatus(
        item.id,
        { expected_version: item.version ?? 1, is_enabled: !item.is_enabled },
        createIdempotencyKey(),
      ),
    onSuccess: async (_res, item) => {
      notify.success(item.is_enabled ? "流程模板已停用" : "流程模板已启用")
      await queryClient.invalidateQueries({ queryKey: mountQueries.all })
    },
    onError: (err) => notify.apiError(err, "更新模板状态失败"),
  })

  const deleteMut = useMutation({
    mutationFn: (id: string) =>
      mountsService.workflowTemplates.remove(id, createIdempotencyKey()),
    onSuccess: async () => {
      notify.success("流程模板已删除")
      await queryClient.invalidateQueries({ queryKey: mountQueries.all })
    },
    onError: (err) => notify.apiError(err, "删除流程模板失败"),
  })

  async function handleToggleStatus(item: WorkflowTemplate) {
    const ok = await confirm({
      title: item.is_enabled ? `停用模板「${item.name}」` : `启用模板「${item.name}」`,
      description: item.is_enabled
        ? "停用后新建工单将无法再选择此模板，已创建工单继续按快照流程流转。"
        : "启用后工单编排页将重新可选此流程模板。",
      confirmText: item.is_enabled ? "确认停用" : "确认启用",
      tone: item.is_enabled ? "destructive" : "default",
    })
    if (!ok) return
    await statusMut.mutateAsync(item)
  }

  async function handleDelete(item: WorkflowTemplate) {
    const ok = await confirm({
      title: `删除流程模板「${item.name}」`,
      description: "删除后不可恢复；若模板已被历史工单引用将拒绝删除（请改用停用）。",
      confirmText: "确认删除",
      tone: "destructive",
    })
    if (!ok) return
    await deleteMut.mutateAsync(item.id)
  }

  const columns = useMemo<ColumnDef<WorkflowTemplate>[]>(
    () => [
      {
        accessorKey: "name",
        header: "模板名称 / 编码",
        cell: ({ row }) => (
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Link
                to={`/work-orders/workflows/${row.original.id}`}
                className="font-medium text-primary hover:underline"
              >
                {row.original.name}
              </Link>
              {row.original.is_builtin && <BuiltinBadge />}
            </div>
            <div className="font-mono text-xs text-muted-foreground">
              {row.original.code}
            </div>
          </div>
        ),
      },
      {
        id: "approval",
        header: "审批路由",
        cell: ({ row }) => {
          const wf = row.original
          const badges: string[] = []
          if (wf.auto_execute) badges.push("自动执行")
          if (wf.auto_accept) badges.push("自动验收")
          return (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <Badge variant={wf.approval_mode === "none" ? "secondary" : "outline"}>
                {modeNames[wf.approval_mode] ?? wf.approval_mode} ·{" "}
                {wf.approval_mode === "none" ? 0 : wf.approval_steps?.length ?? 0} 级
              </Badge>
              {badges.map((b) => (
                <Badge key={b} variant="secondary" className="text-[11px]">
                  {b}
                </Badge>
              ))}
            </div>
          )
        },
      },
      {
        id: "task_types",
        header: "允许任务 / 蓝图",
        cell: ({ row }) => {
          const wf = row.original
          const defaultCount = wf.default_tasks?.length ?? 0
          return (
            <div className="flex flex-wrap items-center gap-1 text-xs">
              {(wf.task_types ?? []).slice(0, 3).map((tt) => (
                <Badge key={tt} variant="outline" className="text-[11px]">
                  {workOrderKinds[tt] ?? tt}
                </Badge>
              ))}
              {(wf.task_types?.length ?? 0) > 3 && (
                <span className="text-muted-foreground">
                  +{(wf.task_types?.length ?? 0) - 3}
                </span>
              )}
              {defaultCount > 0 && (
                <Badge variant="secondary" className="text-[11px]">
                  预置 {defaultCount} 任务
                </Badge>
              )}
            </div>
          )
        },
      },
      {
        accessorKey: "order_count",
        header: "关联工单",
        cell: ({ row }) => (
          <span className="tabular-nums text-xs text-muted-foreground">
            {row.original.order_count ?? 0}
          </span>
        ),
      },
      {
        accessorKey: "is_enabled",
        header: "状态",
        cell: ({ row }) => (
          <StatusDot
            active={row.original.is_enabled}
            activeText="启用"
            inactiveText="停用"
          />
        ),
      },
      {
        accessorKey: "updated_at",
        header: "更新时间",
        cell: ({ row }) => (
          <span className="text-xs text-muted-foreground">
            {formatDateTime(row.original.updated_at)}
          </span>
        ),
      },
      {
        id: "actions",
        header: "操作",
        cell: ({ row }) => {
          const item = row.original
          return (
            <div className="flex flex-wrap items-center gap-1">
              {canManage && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => navigate(`/work-orders/workflows/new?clone=${item.id}`)}
                >
                  <Copy className="size-3.5" />
                  复制新建
                </Button>
              )}
              {canManage && !item.is_builtin && (
                <>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={statusMut.isPending}
                    onClick={() => void handleToggleStatus(item)}
                  >
                    {item.is_enabled ? (
                      <>
                        <PowerOff className="size-3.5" />
                        停用
                      </>
                    ) : (
                      <>
                        <Power className="size-3.5" />
                        启用
                      </>
                    )}
                  </Button>
                  {(item.order_count ?? 0) === 0 && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="text-destructive"
                      disabled={deleteMut.isPending}
                      onClick={() => void handleDelete(item)}
                    >
                      <Trash2 className="size-3.5" />
                      删除
                    </Button>
                  )}
                </>
              )}
            </div>
          )
        },
      },
    ],
    [canManage, statusMut.isPending, deleteMut.isPending],
  )

  const items = listQuery.data?.data.items ?? []
  const total = listQuery.data?.data.total ?? 0

  return (
    <div className="table-workspace flex min-w-0 flex-col gap-3">
      <DataTableCard
        className="table-workspace-body"
        label="流程模板列表"
        pageTitle="工单流程模板"
        pageActions={
          canManage ? (
            <Button type="button" onClick={() => navigate("/work-orders/workflows/new")}>
              <Plus className="size-4" />
              新建流程模板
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
          onRowDoubleClick={(row) => navigate(`/work-orders/workflows/${row.id}`)}
          externalSearch={{
            value: search,
            onChange: (val) => {
              setSearch(val)
              setPage((p) => ({ ...p, pageIndex: 0 }))
            },
          }}
          searchPlaceholder="搜索模板名称、编码或说明"
          serverPagination={{
            ...page,
            total,
            onChange: setPage,
          }}
          emptyTitle="暂无自定义流程模板"
        />
      </DataTableCard>
    </div>
  )
}

export default WorkflowTemplatesPage
