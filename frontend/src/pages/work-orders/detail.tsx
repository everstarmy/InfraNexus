import { useMemo, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Layers,
  Play,
  RotateCcw,
  ShieldAlert,
  Trash2,
  XCircle,
} from "lucide-react"
import { useConfirm } from "@/components/common/confirm-dialog"
import { PageHeader } from "@/components/common/page-header"
import { QueryErrorState } from "@/components/common/query-error-state"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { getErrorMessage } from "@/lib/api-error"
import { formatDateTime } from "@/lib/format"
import { notify } from "@/lib/notify"
import {
  mountsService,
  mountOutcomes,
  mountStates,
  taskStates,
  type MountFact,
  type MountIssue,
  type MountOrder,
  type MountOrderDetail,
  type MountState,
  type TaskState,
  type WorkOrderApprovalStep,
  type WorkOrderCommand,
  type WorkOrderTask,
  type WorkOrderTaskPreview,
} from "@/services/work-orders"
import { useAuth } from "@/stores/auth-context"
import { MountActionHistory, MountFieldHistory } from "./detail-history"
import { MountDraftEditor, extractWorkOrderIssues } from "./draft-editor"
import { mountUnitRange } from "./mount-planning"
import { mountQueries, useMountCommand } from "./mount-query"
import {
  buildExecutionTargets,
  describeTaskItem,
  nextOutcomesForTask,
  taskPluginRegistry,
} from "./task-registry"
import {
  MountActionDialog,
  MountExecutionDialog,
  type ExecutionTargetItem,
  type MountFormAction,
} from "./workflow-dialogs"

function orderStateVariant(
  state: MountState,
): "default" | "secondary" | "destructive" | "outline" {
  if (state === "completed") return "default"
  if (state === "rejected" || state === "canceled") return "destructive"
  if (state === "draft") return "outline"
  return "secondary"
}

function taskStateVariant(
  state: TaskState,
): "default" | "secondary" | "destructive" | "outline" {
  if (state === "completed") return "default"
  if (state === "canceled") return "destructive"
  if (state === "pending") return "outline"
  return "secondary"
}

function approvalStatusLabel(step: WorkOrderApprovalStep) {
  switch (step.state) {
    case "approved":
      return "已通过"
    case "rejected":
      return "已驳回"
    case "skipped":
      return "已跳过"
    default:
      return "待审批"
  }
}

export function MountOrderDetailPage() {
  const { id = "" } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const { can } = useAuth()
  const command = useMountCommand()

  const [tab, setTab] = useState("tasks")
  const [formDialog, setFormDialog] = useState<{
    action: MountFormAction
    taskId?: string
    taskTitle?: string
  } | null>(null)
  const [execDialog, setExecDialog] = useState<{
    task: WorkOrderTask
    targets: ExecutionTargetItem[]
  } | null>(null)
  const [dialogError, setDialogError] = useState("")
  const [bannerError, setBannerError] = useState("")
  const [bannerIssues, setBannerIssues] = useState<MountIssue[]>([])

  const detailQuery = useQuery({
    queryKey: mountQueries.detail(id),
    queryFn: ({ signal }) => mountsService.detail(id, signal),
    enabled: Boolean(id),
  })

  const order: MountOrderDetail | undefined = detailQuery.data?.data

  const previewByTask = useMemo(() => {
    const map = new Map<string, WorkOrderTaskPreview>()
    for (const tp of order?.preview?.tasks ?? []) {
      map.set(tp.task_id, tp)
    }
    return map
  }, [order?.preview?.tasks])

  const factsBySubject = useMemo(() => {
    const map = new Map<string, MountFact>()
    for (const fact of order?.latest_facts ?? []) {
      map.set(`${fact.task_id}:${fact.subject_key}`, fact)
    }
    return map
  }, [order?.latest_facts])

  const waveGroups = useMemo(() => {
    const sorted = [...(order?.tasks ?? [])].sort((a, b) =>
      a.stage_order !== b.stage_order
        ? a.stage_order - b.stage_order
        : a.sequence - b.sequence,
    )
    const groups: Array<{ stage: number; tasks: WorkOrderTask[] }> = []
    for (const task of sorted) {
      const last = groups[groups.length - 1]
      if (last && last.stage === task.stage_order) {
        last.tasks.push(task)
      } else {
        groups.push({ stage: task.stage_order, tasks: [task] })
      }
    }
    return groups
  }, [order?.tasks])

  const canPlan = can("work-orders:plan")
  const canChange = can("work-orders:change")
  const canSubmit = can("work-orders:submit")
  const canApprove = can("work-orders:approve")
  const canExecute = can("work-orders:execute")
  const canAccept = can("work-orders:accept")
  const canCancel = can("work-orders:cancel")
  const busy = command.isPending

  async function refreshAll() {
    await queryClient.invalidateQueries({ queryKey: mountQueries.detail(id) })
    await detailQuery.refetch()
  }

  async function runDirectAction(
    action: "withdraw" | "start" | "submit-acceptance" | "accept",
    successMsg: string,
    confirmOpts?: { title: string; description: string; confirmText: string },
  ) {
    if (!order) return
    setBannerError("")
    setBannerIssues([])
    if (confirmOpts) {
      const ok = await confirm(confirmOpts)
      if (!ok) return
    }
    try {
      await command.mutateAsync({
        id: order.id,
        action,
        input: { expected_version: order.version },
      })
      notify.success(successMsg)
      await refreshAll()
    } catch (cause) {
      const issues = extractWorkOrderIssues(cause)
      if (issues.length) setBannerIssues(issues)
      setBannerError(getErrorMessage(cause, "工单操作失败"))
    }
  }

  async function handleDialogSubmit(input: WorkOrderCommand): Promise<boolean> {
    if (!order || !formDialog) return false
    setDialogError("")
    setBannerError("")
    setBannerIssues([])
    const payload: WorkOrderCommand = {
      expected_version: order.version,
      ...input,
    }

    if (formDialog.action === "cancel-task") {
      if (!formDialog.taskId) return false
      try {
        await command.mutateAsync({
          id: order.id,
          action: "cancel-task",
          taskId: formDialog.taskId,
          input: payload,
        })
        notify.success("子任务已撤销")
        await refreshAll()
        return true
      } catch (cause) {
        const issues = extractWorkOrderIssues(cause)
        if (issues.length) setBannerIssues(issues)
        setDialogError(getErrorMessage(cause, "撤销子任务失败"))
        return false
      }
    }

    try {
      await command.mutateAsync({
        id: order.id,
        action: formDialog.action,
        input: payload,
      })
      const msgMap: Record<Exclude<MountFormAction, "cancel-task">, string> = {
        approve: "工单已批准并分配资源预占",
        renew: "资源预占有效期已延长",
        reject: "工单已驳回",
        return: "工单已退回现场重检",
        cancel: "工单已撤销",
      }
      notify.success(msgMap[formDialog.action])
      await refreshAll()
      return true
    } catch (cause) {
      const issues = extractWorkOrderIssues(cause)
      if (issues.length) setBannerIssues(issues)
      setDialogError(getErrorMessage(cause, "工单操作失败"))
      return false
    }
  }

  async function handleExecutionSubmit(input: WorkOrderCommand): Promise<boolean> {
    if (!order) return false
    setDialogError("")
    setBannerError("")
    setBannerIssues([])
    try {
      await command.mutateAsync({
        id: order.id,
        action: "execution",
        input: {
          expected_version: order.version,
          ...input,
        },
      })
      notify.success("现场执行结果已登记")
      await refreshAll()
      return true
    } catch (cause) {
      const issues = extractWorkOrderIssues(cause)
      if (issues.length) setBannerIssues(issues)
      setDialogError(getErrorMessage(cause, "登记执行结果失败"))
      return false
    }
  }

  async function startTaskCancel(task: WorkOrderTask) {
    const ok = await confirm({
      title: `撤销任务「${task.title}」`,
      description:
        "撤销后将释放该任务关联的 U 位/IP/配件预占，并联动撤销同设备在下游波次的任务。是否继续填写撤销原因？",
      tone: "destructive",
      confirmText: "继续撤销",
    })
    if (!ok) return
    setDialogError("")
    setFormDialog({
      action: "cancel-task",
      taskId: task.id,
      taskTitle: task.title,
    })
  }

  if (detailQuery.isPending) {
    return (
      <div className="flex min-h-64 items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner className="size-4 text-primary" />
        正在加载工单详情…
      </div>
    )
  }

  if (detailQuery.isError || !order) {
    return (
      <QueryErrorState
        error={detailQuery.error}
        label="加载工单失败"
        onRetry={() => void detailQuery.refetch()}
      />
    )
  }

  const editable =
    (order.state === "draft" || order.state === "rejected") && canPlan
  const canCancelOrder =
    (order.state === "approved" || order.state === "executing") && canCancel
  const totalWaves = waveGroups.length

  const headerActions = (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => navigate("/work-orders")}
      >
        <ArrowLeft className="size-3.5" />
        返回列表
      </Button>

      {order.state === "submitted" && canSubmit && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() =>
            void runDirectAction("withdraw", "已撤回审批", {
              title: "撤回工单审批",
              description: "撤回后工单将回到草稿状态以便重新编辑。",
              confirmText: "确认撤回",
            })
          }
        >
          <RotateCcw className="size-3.5" />
          撤回审批
        </Button>
      )}

      {order.state === "submitted" && canApprove && (
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              setDialogError("")
              setFormDialog({ action: "reject" })
            }}
          >
            <XCircle className="size-3.5" />
            驳回
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => {
              setDialogError("")
              setFormDialog({ action: "approve" })
            }}
          >
            <CheckCircle2 className="size-3.5" />
            批准并预占
          </Button>
        </>
      )}

      {order.state === "approved" && canApprove && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => {
            setDialogError("")
            setFormDialog({ action: "renew" })
          }}
        >
          <Clock className="size-3.5" />
          延长预占
        </Button>
      )}

      {order.state === "approved" && canExecute && (
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={() =>
            void runDirectAction("start", "已开始现场执行", {
              title: "开始现场执行",
              description: "确认工单进入现场执行阶段，随后可按波次登记任务结果。",
              confirmText: "开始执行",
            })
          }
        >
          <Play className="size-3.5" />
          开始执行
        </Button>
      )}

      {order.state === "executing" && canExecute && (
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={() =>
            void runDirectAction("submit-acceptance", "已提交验收", {
              title: "提交最终验收",
              description: "提交后工单进入待验收状态，请确认所有有效波次已核验完成。",
              confirmText: "提交验收",
            })
          }
        >
          <CheckCircle2 className="size-3.5" />
          提交验收
        </Button>
      )}

      {order.state === "acceptance_pending" && canAccept && (
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              setDialogError("")
              setFormDialog({ action: "return" })
            }}
          >
            <RotateCcw className="size-3.5" />
            退回执行
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() =>
              void runDirectAction("accept", "工单已验收并归档", {
                title: "验收并归档工单",
                description: "确认所有任务与资产事实无误，归档后工单将变为已完成。",
                confirmText: "验收归档",
              })
            }
          >
            <CheckCircle2 className="size-3.5" />
            验收并归档
          </Button>
        </>
      )}

      {canCancelOrder && (
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={busy}
          onClick={() => {
            setDialogError("")
            setFormDialog({ action: "cancel" })
          }}
        >
          <Trash2 className="size-3.5" />
          撤销工单
        </Button>
      )}
    </div>
  )

  return (
    <div className="space-y-6">
      <PageHeader
        title={`${order.number} · ${order.title}`}
        icon={Layers}
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={orderStateVariant(order.state)}>
              {mountStates[order.state] ?? order.state}
            </Badge>
            <Badge variant="outline">
              {order.tasks.length} 个任务 · {totalWaves} 波次
            </Badge>
          </div>
        }
        description={
          order.notes
            ? `${order.notes} · 版本 v${order.version}`
            : `版本 v${order.version} · 创建于 ${formatDateTime(order.created_at)}`
        }
        actions={headerActions}
      />

      {/* Order status & reason metadata strip */}
      <div className="grid grid-cols-12 gap-3 rounded-lg border bg-card p-4 text-xs">
        <div className="col-span-6 space-y-1 md:col-span-3">
          <div className="text-muted-foreground">审批流程模板</div>
          <div className="font-medium text-foreground">
            {order.workflow_snapshot?.name || "默认标准审批流"}
          </div>
        </div>
        <div className="col-span-6 space-y-1 md:col-span-3">
          <div className="text-muted-foreground">预占有效期</div>
          <div className="font-medium text-foreground">
            {order.reservation_expires_at
              ? formatDateTime(order.reservation_expires_at)
              : "未生效"}
          </div>
        </div>
        <div className="col-span-6 space-y-1 md:col-span-3">
          <div className="text-muted-foreground">开始执行时间</div>
          <div className="font-medium text-foreground">
            {order.started_at ? formatDateTime(order.started_at) : "—"}
          </div>
        </div>
        <div className="col-span-6 space-y-1 md:col-span-3">
          <div className="text-muted-foreground">完成/归档时间</div>
          <div className="font-medium text-foreground">
            {order.completed_at ? formatDateTime(order.completed_at) : "—"}
          </div>
        </div>
        {(order.rejected_reason || order.returned_reason || order.cancel_reason) && (
          <div className="col-span-12 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-destructive">
            {order.rejected_reason && <div>驳回原因：{order.rejected_reason}</div>}
            {order.returned_reason && <div>退回原因：{order.returned_reason}</div>}
            {order.cancel_reason && <div>撤销原因：{order.cancel_reason}</div>}
          </div>
        )}
      </div>

      {!editable && order.preview && order.preview.issues.length > 0 && (
        <div className="space-y-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-1.5 font-medium">
            <ShieldAlert className="size-4 shrink-0" />
            工单检查提醒（{order.preview.issues.length} 项）
          </div>
          <ul className="list-disc space-y-0.5 pl-5">
            {order.preview.issues.map((issue, idx) => (
              <li key={idx}>{issue.message}</li>
            ))}
          </ul>
        </div>
      )}

      {(bannerError || bannerIssues.length > 0) && (
        <div
          role="alert"
          className="space-y-1 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {bannerError && <div className="font-medium">{bannerError}</div>}
          {bannerIssues.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-5 text-xs">
              {bannerIssues.map((issue, idx) => (
                <li key={idx}>{issue.message}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="tasks">
            任务波次（{order.tasks.length}）
          </TabsTrigger>
          <TabsTrigger value="approvals">
            审批步骤（{order.approval_steps.length}）
          </TabsTrigger>
          <TabsTrigger value="facts">现场记录</TabsTrigger>
          <TabsTrigger value="actions">操作审计</TabsTrigger>
        </TabsList>

        <TabsContent value="tasks" className="mt-4 space-y-6">
          {editable ? (
            <MountDraftEditor
              original={order}
              initialDeviceContext={order.device_context}
              canSubmit={canSubmit}
              canChange={canChange}
              onSaved={(saved: MountOrder) => {
                if (saved.id !== order.id) {
                  navigate(`/work-orders/${saved.id}`, { replace: true })
                } else {
                  void refreshAll()
                }
              }}
              onReload={() => void refreshAll()}
            />
          ) : (
            <div className="space-y-6">
              {waveGroups.map((group) => (
                <section key={group.stage} className="space-y-3">
                  <div className="flex items-center gap-2 border-b pb-2">
                    <Badge variant="outline" className="font-mono">
                      第 {group.stage} 波次
                    </Badge>
                    <span className="text-xs text-muted-foreground">
                      共 {group.tasks.length} 个子任务
                    </span>
                  </div>

                  <div className="space-y-4">
                    {group.tasks.map((task) => {
                      const plugin = taskPluginRegistry[task.task_type]
                      const Icon = plugin?.icon ?? Layers
                      const taskPreview = previewByTask.get(task.id)
                      const targets = buildExecutionTargets(task, order.device_context)
                      const isCanceled = task.state === "canceled"
                      const isLocked = Boolean(taskPreview?.wave_locked)
                      const canRecordTask =
                        order.state === "executing" &&
                        !isCanceled &&
                        !isLocked &&
                        canExecute &&
                        targets.length > 0
                      const canCancelThisTask =
                        (order.state === "approved" || order.state === "executing") &&
                        !isCanceled &&
                        taskPreview?.can_cancel !== false &&
                        canCancel

                      return (
                        <article
                          key={task.id}
                          className="space-y-3 rounded-lg border bg-card p-4"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2 border-b pb-3">
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge variant="secondary" className="gap-1">
                                  <Icon className="size-3.5" />
                                  {plugin?.label ?? task.task_type}
                                </Badge>
                                <h2 className="text-sm font-semibold text-foreground">
                                  {task.title}
                                </h2>
                                <Badge variant={taskStateVariant(task.state)}>
                                  {taskStates[task.state] ?? task.state}
                                </Badge>
                                {taskPreview?.cross_zone_moved && (
                                  <Badge
                                    variant="outline"
                                    className="gap-1 border-amber-500/40 text-amber-700 dark:text-amber-300"
                                  >
                                    <AlertTriangle className="size-3" />
                                    跨区迁移
                                  </Badge>
                                )}
                                {isLocked && !isCanceled && (
                                  <Badge variant="outline" className="gap-1">
                                    <Clock className="size-3" />
                                    等待前置波次
                                  </Badge>
                                )}
                                {!isCanceled && taskPreview?.can_cancel === false && (
                                  <Badge variant="outline">不可局部撤销</Badge>
                                )}
                              </div>
                              {task.cancel_reason && (
                                <p className="text-xs text-destructive">
                                  任务撤销原因：{task.cancel_reason}
                                </p>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              {canRecordTask && (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() => {
                                    setDialogError("")
                                    setExecDialog({ task, targets })
                                  }}
                                >
                                  批量登记
                                </Button>
                              )}
                              {canCancelThisTask && (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="destructive"
                                  disabled={busy}
                                  onClick={() => void startTaskCancel(task)}
                                >
                                  撤销此任务
                                </Button>
                              )}
                            </div>
                          </div>

                          {taskPreview?.summary_lines &&
                            taskPreview.summary_lines.length > 0 && (
                              <ul className="space-y-1 rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                                {taskPreview.summary_lines.map((line, i) => (
                                  <li key={i}>{line}</li>
                                ))}
                              </ul>
                            )}

                          {targets.length > 0 ? (
                            <div className="divide-y rounded-md border">
                              {targets.map((target) => {
                                const latest = factsBySubject.get(
                                  `${task.id}:${target.subjectKey}`,
                                )
                                return (
                                  <div
                                    key={target.subjectKey}
                                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                                  >
                                    <div className="min-w-0 space-y-0.5">
                                      <div className="font-medium text-foreground">
                                        {target.title}
                                      </div>
                                      <div className="text-muted-foreground">
                                        {describeTaskItem(
                                          task,
                                          target.subjectKey,
                                          order.device_context,
                                        )}
                                        {target.rackPath &&
                                        target.startUnit &&
                                        target.heightU
                                          ? ` · ${target.rackPath} ${mountUnitRange(
                                              target.startUnit,
                                              target.heightU,
                                            )}`
                                          : ""}
                                      </div>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                      {latest ? (
                                        <Badge
                                          variant={
                                            latest.outcome === "restored"
                                              ? "outline"
                                              : "secondary"
                                          }
                                        >
                                          {mountOutcomes[latest.outcome] ??
                                            latest.outcome}{" "}
                                          · {formatDateTime(latest.effective_at)}
                                        </Badge>
                                      ) : (
                                        <span className="text-muted-foreground">
                                          未登记现场结果
                                        </span>
                                      )}
                                      {canRecordTask && (
                                        <Button
                                          type="button"
                                          size="xs"
                                          variant="outline"
                                          disabled={busy}
                                          onClick={() => {
                                            setDialogError("")
                                            setExecDialog({
                                              task,
                                              targets: [target],
                                            })
                                          }}
                                        >
                                          登记结果
                                        </Button>
                                      )}
                                    </div>
                                  </div>
                                )
                              })}
                            </div>
                          ) : (
                            <p className="text-xs text-muted-foreground">
                              此任务暂无目标条目
                            </p>
                          )}

                          {taskPreview?.issues && taskPreview.issues.length > 0 && (
                            <ul className="list-disc space-y-0.5 rounded-md border border-destructive/40 bg-destructive/5 py-2 pl-6 pr-3 text-xs text-destructive">
                              {taskPreview.issues.map((issue, idx) => (
                                <li key={idx}>{issue.message}</li>
                              ))}
                            </ul>
                          )}
                        </article>
                      )
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="approvals" className="mt-4">
          {order.approval_steps.length === 0 ? (
            <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
              暂无审批节点记录（通常在提交审批后生成）。
            </div>
          ) : (
            <div className="divide-y rounded-lg border bg-card">
              {order.approval_steps.map((step) => (
                <div
                  key={step.id}
                  className="flex flex-wrap items-center justify-between gap-2 p-4 text-sm"
                >
                  <div className="space-y-0.5">
                    <div className="font-medium">
                      步骤 {step.step_order} · {step.step_name}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      模式：
                      {step.mode === "all"
                        ? "会签 (All)"
                        : step.mode === "any"
                          ? "或签 (Any)"
                          : "单签 (Single)"}
                      {step.approver_roles.length > 0
                        ? ` · 审批角色：${step.approver_roles.join(", ")}`
                        : ""}
                    </div>
                    {step.comment && (
                      <div className="text-xs text-muted-foreground">
                        意见：{step.comment}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    <Badge
                      variant={
                        step.state === "approved"
                          ? "default"
                          : step.state === "rejected"
                            ? "destructive"
                            : "outline"
                      }
                    >
                      {approvalStatusLabel(step)}
                    </Badge>
                    {step.acted_at && (
                      <span className="text-muted-foreground">
                        {formatDateTime(step.acted_at)}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="facts" className="mt-4">
          <MountFieldHistory
            order={order.id}
            tasks={order.tasks}
            deviceContext={order.device_context}
          />
        </TabsContent>

        <TabsContent value="actions" className="mt-4">
          <MountActionHistory order={order.id} />
        </TabsContent>
      </Tabs>

      {formDialog && (
        <MountActionDialog
          action={formDialog.action}
          taskTitle={formDialog.taskTitle}
          currentExpiry={order.reservation_expires_at}
          count={order.tasks.filter((t) => t.state !== "canceled").length}
          busy={busy}
          errorMessage={dialogError}
          onClose={() => {
            setDialogError("")
            setFormDialog(null)
          }}
          onSubmit={handleDialogSubmit}
        />
      )}

      {execDialog && (
        <MountExecutionDialog
          taskId={execDialog.task.id}
          taskType={execDialog.task.task_type}
          outcomes={nextOutcomesForTask(
            execDialog.task,
            execDialog.targets,
            factsBySubject,
          )}
          targets={execDialog.targets}
          busy={busy}
          errorMessage={dialogError}
          onClose={() => {
            setDialogError("")
            setExecDialog(null)
          }}
          onSubmit={handleExecutionSubmit}
        />
      )}

      <div className="text-xs text-muted-foreground">
        需要参考服务器台账？前往{" "}
        <Link to="/assets/servers" className="text-primary underline-offset-4 hover:underline">
          服务器资产台账
        </Link>
      </div>
    </div>
  )
}

export default MountOrderDetailPage
