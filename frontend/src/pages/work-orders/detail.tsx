import { CableSnapshots } from "./cable-work-editor"
import { useMemo, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Layers,
  Play,
  Printer,
  RotateCcw,
  ShieldAlert,
  Trash2,
  UserPlus,
  XCircle,
} from "lucide-react"
import { useConfirm } from "@/components/common/confirm-dialog"
import { PageHeader } from "@/components/common/page-header"
import { QueryErrorState } from "@/components/common/query-error-state"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { getErrorMessage } from "@/lib/api-error"
import { formatDateTime } from "@/lib/format"
import { notify } from "@/lib/notify"
import {
  mountsService,
  mountStates,
  type MountFact,
  type MountIssue,
  type MountOrder,
  type MountOrderDetail,
  type MountState,
  type WorkOrderApprovalStep,
  type WorkOrderCommand,
  type WorkOrderTask,
  type WorkOrderTaskPreview,
} from "@/services/work-orders"
import { useAuth } from "@/stores/auth-context"
import { MountActionHistory, MountFieldHistory } from "./detail-history"
import { MountDraftEditor, extractWorkOrderIssues } from "./draft-editor"
import { mountQueries, useMountCommand } from "./mount-query"
import { nextOutcomesForTask } from "./task-registry"
import { WorkOrderProgressStepper } from "./task-target-details"
import {
  ApproverReviewView,
  CreatorAcceptanceOverview,
  ExecutorRunbookView,
  PerspectiveSwitcher,
  resolveDefaultPerspective,
  type WorkOrderPerspective,
} from "./work-order-perspectives"
import { WorkOrderPrintDialog } from "./work-order-print-sheet"
import {
  MountActionDialog,
  MountExecutionDialog,
  TaskAssignDialog,
  type ExecutionTargetItem,
  type MountFormAction,
} from "./workflow-dialogs"
import { WorkflowFlowPreview } from "./workflow-flow-preview"

function orderStateVariant(
  state: MountState,
): "default" | "secondary" | "destructive" | "outline" {
  if (state === "completed") return "default"
  if (state === "rejected" || state === "canceled") return "destructive"
  if (state === "draft") return "outline"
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
  const { can, user } = useAuth()
  const command = useMountCommand()

  const [tab, setTab] = useState("tasks")
  const [perspectiveOverride, setPerspectiveOverride] = useState<{
    forState: MountState
    view: WorkOrderPerspective
  } | null>(null)
  const [formDialog, setFormDialog] = useState<{
    action: MountFormAction
    taskId?: string
    taskTitle?: string
  } | null>(null)
  const [execDialog, setExecDialog] = useState<{
    task: WorkOrderTask
    targets: ExecutionTargetItem[]
  } | null>(null)
  const [assignDialog, setAssignDialog] = useState<{
    mode: "batch" | "task"
    task?: WorkOrderTask
  } | null>(null)
  const [printOpen, setPrintOpen] = useState(false)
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
    if (order?.tasks.some((task) => task.task_type === "cabling.change")) {
      await queryClient.invalidateQueries({ queryKey: ["cabling"] })
    }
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
      const errMsg = getErrorMessage(cause, "登记执行结果失败")
      setDialogError(errMsg)
      if (!execDialog) setBannerError(errMsg)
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

  async function handleClaimTask(task: WorkOrderTask) {
    if (!order) return
    setBannerError("")
    setBannerIssues([])
    try {
      await command.mutateAsync({
        id: order.id,
        action: "claim-task",
        taskId: task.id,
        input: { expected_version: order.version },
      })
      notify.success(`已认领子任务「${task.title}」`)
      await refreshAll()
    } catch (cause) {
      setBannerError(getErrorMessage(cause, "认领任务失败"))
    }
  }

  async function handleAssignSubmit(input: WorkOrderCommand): Promise<boolean> {
    if (!order) return false
    setDialogError("")
    setBannerError("")
    try {
      await command.mutateAsync({
        id: order.id,
        action: "assign",
        input: { expected_version: order.version, ...input },
      })
      notify.success("执行人指派已更新")
      await refreshAll()
      return true
    } catch (cause) {
      setDialogError(getErrorMessage(cause, "指派执行人失败"))
      return false
    }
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
  const canDispatchOrder =
    (order.state === "submitted" ||
      order.state === "approved" ||
      order.state === "executing") &&
    (canPlan || canApprove || Boolean(user?.is_admin))
  const totalWaves = waveGroups.length
  const userRoleCodes = new Set((user?.roles ?? []).map((r) => r.code))
  const userRoleNameMap: Record<string, string> = {}
  for (const r of user?.roles ?? []) {
    userRoleNameMap[r.code] = r.name
  }
  const executedBySelf = Boolean(
    user?.id &&
      (order.acceptance_submitted_by === user.id ||
        order.latest_facts.some((f) => f.recorded_by === user.id)),
  )
  const acceptorRoles = order.workflow_snapshot?.acceptor_roles ?? []
  const acceptorRoleMatched =
    acceptorRoles.length === 0 ||
    Boolean(user?.is_admin) ||
    acceptorRoles.some((r) => userRoleCodes.has(r))
  const isReservedInSubmitted =
    order.state === "submitted" && Boolean(order.reserved_at)
  const activeApprovalStep = order.approval_steps.find((s) => s.state === "pending")

  let canActCurrentStep = canApprove && order.state === "submitted"
  let approvalBlockReason = ""
  let approveRoleOptions: { code: string; label?: string }[] | undefined

  if (order.state === "submitted" && canApprove) {
    const isSelfSubmitter = Boolean(
      user?.id && order.submitted_by && user.id === order.submitted_by,
    )
    const alreadyActed = Boolean(
      user?.id && activeApprovalStep?.decisions?.some((d) => d.actor_id === user.id),
    )
    const stepRoles = activeApprovalStep?.approver_roles ?? []
    const satisfiedRoles = new Set(
      (activeApprovalStep?.decisions ?? [])
        .filter((d) => d.decision === "approved" && d.role_code)
        .map((d) => d.role_code!),
    )
    const unsatisfiedRoles = stepRoles.filter((r) => !satisfiedRoles.has(r))
    const candidateRoles =
      stepRoles.length === 0
        ? []
        : activeApprovalStep?.mode === "all"
          ? user?.is_admin
            ? unsatisfiedRoles
            : unsatisfiedRoles.filter((r) => userRoleCodes.has(r))
          : user?.is_admin
            ? stepRoles
            : stepRoles.filter((r) => userRoleCodes.has(r))
    const roleEligible =
      stepRoles.length === 0 ||
      (activeApprovalStep?.mode === "all"
        ? candidateRoles.length > 0
        : Boolean(user?.is_admin) || candidateRoles.length > 0)

    if (isSelfSubmitter) {
      canActCurrentStep = false
      approvalBlockReason = "提交人不可自审"
    } else if (alreadyActed) {
      canActCurrentStep = false
      approvalBlockReason = "您已在本节点签核"
    } else if (!roleEligible) {
      canActCurrentStep = false
      const waitingRoles =
        activeApprovalStep?.mode === "all" ? unsatisfiedRoles : stepRoles
      approvalBlockReason =
        waitingRoles.length > 0
          ? `待角色签核：${waitingRoles.join(" / ")}`
          : "当前无权限签核"
    } else if (
      candidateRoles.length > 0 &&
      (activeApprovalStep?.mode === "all" || candidateRoles.length > 1)
    ) {
      approveRoleOptions = candidateRoles.map((code) => ({
        code,
        label: userRoleNameMap[code],
      }))
    }
  }

  const recommendedPerspective = resolveDefaultPerspective(order.state)
  const activePerspective: WorkOrderPerspective =
    perspectiveOverride && perspectiveOverride.forState === order.state
      ? perspectiveOverride.view
      : recommendedPerspective

  const openApproveDialog = () => {
    setDialogError("")
    setFormDialog({ action: "approve" })
  }
  const openRejectDialog = () => {
    setDialogError("")
    setFormDialog({ action: "reject" })
  }
  const openReturnDialog = () => {
    setDialogError("")
    setFormDialog({ action: "return" })
  }
  const triggerStartOrder = () => {
    void runDirectAction("start", "已开始现场执行", {
      title: "开始现场执行",
      description: "确认工单进入现场执行阶段，随后可逐条登记任务施工结果。",
      confirmText: "开始执行",
    })
  }
  const triggerSubmitAcceptance = () => {
    void runDirectAction("submit-acceptance", "已提交验收", {
      title: "提交最终验收",
      description: "提交后工单进入待验收状态，请确认所有有效波次已核验完成。",
      confirmText: "提交验收",
    })
  }
  const triggerAcceptOrder = () => {
    void runDirectAction("accept", "工单已验收并归档", {
      title: "验收并归档工单",
      description: "确认所有任务与资产事实无误，归档后工单将变为已完成。",
      confirmText: "验收归档",
    })
  }

  const headerActions = (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => navigate("/work-orders")}
      >
        <ArrowLeft data-icon="inline-start" />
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
          <RotateCcw data-icon="inline-start" />
          撤回审批
        </Button>
      )}

      {order.state === "submitted" && canApprove && canActCurrentStep && (
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={openRejectDialog}
          >
            <XCircle data-icon="inline-start" />
            驳回
          </Button>
          <Button type="button" size="sm" disabled={busy} onClick={openApproveDialog}>
            <CheckCircle2 data-icon="inline-start" />
            {order.reserved_at ? "批准通过" : "批准并进入执行"}
          </Button>
        </>
      )}

      {order.state === "submitted" &&
        canApprove &&
        !canActCurrentStep &&
        approvalBlockReason && (
          <Badge variant="outline">{approvalBlockReason}</Badge>
        )}

      {(order.state === "approved" ||
        isReservedInSubmitted ||
        (order.state === "executing" && order.latest_facts.length === 0)) &&
        order.reservation_expires_at &&
        canApprove && (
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
            <Clock data-icon="inline-start" />
            延长预占
          </Button>
        )}

      {canDispatchOrder && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => {
            setDialogError("")
            setAssignDialog({ mode: "batch" })
          }}
        >
          <UserPlus data-icon="inline-start" />
          快捷派单
        </Button>
      )}

      {order.state === "approved" && canExecute && (
        <Button type="button" size="sm" disabled={busy} onClick={triggerStartOrder}>
          <Play data-icon="inline-start" />
          开始执行
        </Button>
      )}

      {order.state === "executing" && canExecute && (
        <Button type="button" size="sm" disabled={busy} onClick={triggerSubmitAcceptance}>
          <CheckCircle2 data-icon="inline-start" />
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
            onClick={openReturnDialog}
          >
            <RotateCcw data-icon="inline-start" />
            退回执行
          </Button>
          {!executedBySelf && acceptorRoleMatched ? (
            <Button type="button" size="sm" disabled={busy} onClick={triggerAcceptOrder}>
              <CheckCircle2 data-icon="inline-start" />
              验收并归档
            </Button>
          ) : (
            <Badge variant="outline">
              {executedBySelf
                ? "执行人不可自验"
                : `待角色验收：${acceptorRoles.join(" / ")}`}
            </Badge>
          )}
        </>
      )}

      <Button type="button" variant="outline" size="sm" onClick={() => setPrintOpen(true)}>
        <Printer data-icon="inline-start" />
        打印施工单
      </Button>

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
          <Trash2 data-icon="inline-start" />
          撤销工单
        </Button>
      )}
    </div>
  )

  const sharedPerspectiveProps = {
    order,
    waveGroups,
    previewByTask,
    factsBySubject,
    userId: user?.id,
    isAdmin: Boolean(user?.is_admin),
    userRoleCodes,
    userRoleNameMap,
    canPlan,
    canApprove,
    canExecute,
    canAccept,
    canCancel,
    canActCurrentStep,
    approvalBlockReason,
    activeApprovalStep,
    executedBySelf,
    acceptorRoleMatched,
    acceptorRoles,
    busy,
    onStartOrder: triggerStartOrder,
    onSubmitAcceptance: triggerSubmitAcceptance,
    onAcceptOrder: triggerAcceptOrder,
    onOpenApprove: openApproveDialog,
    onOpenReject: openRejectDialog,
    onOpenReturn: openReturnDialog,
    onClaimTask: (task: WorkOrderTask) => void handleClaimTask(task),
    onOpenAssignTask: (task: WorkOrderTask) => {
      setDialogError("")
      setAssignDialog({ mode: "task", task })
    },
    onOpenExecDialog: (task: WorkOrderTask, targets: ExecutionTargetItem[]) => {
      setDialogError("")
      setExecDialog({ task, targets })
    },
    onInlineRecord: handleExecutionSubmit,
    onCancelTask: (task: WorkOrderTask) => void startTaskCancel(task),
    onOpenPrint: () => setPrintOpen(true),
  }

  return (
    <div className="flex flex-col gap-5">
      {order.stocktake_id && can("assets:components:read") && <Button variant="link" onClick={()=>navigate("/assets/stocktakes/"+order.stocktake_id)}>查看盘点差异</Button>}
      <PageHeader
        title={`${order.number} · ${order.title}`}
        icon={Layers}
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={orderStateVariant(order.state)}>
              {mountStates[order.state] ?? order.state}
            </Badge>
            {isReservedInSubmitted && (
              <Badge variant="secondary">第 1 步已预占资源</Badge>
            )}
            <Badge variant="outline">
              {order.tasks.length} 个任务 · {totalWaves} 波次
            </Badge>
          </div>
        }
        description={
          order.notes
            ? `${order.notes} · 流程：${order.workflow_snapshot?.name || "标准审批流"} · v${order.version}`
            : `流程：${order.workflow_snapshot?.name || "标准审批流"} · 版本 v${order.version}${order.reservation_expires_at ? ` · 预占有效至 ${formatDateTime(order.reservation_expires_at)}` : ""}`
        }
        actions={headerActions}
      />

      <WorkOrderProgressStepper order={order} />

      {(order.rejected_reason || order.returned_reason || order.cancel_reason) && (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertTitle>工单退回 / 终止说明</AlertTitle>
          <AlertDescription className="flex flex-col gap-0.5 text-xs">
            {order.rejected_reason && <span>驳回原因：{order.rejected_reason}</span>}
            {order.returned_reason && <span>退回重检原因：{order.returned_reason}</span>}
            {order.cancel_reason && <span>撤销原因：{order.cancel_reason}</span>}
          </AlertDescription>
        </Alert>
      )}

      {!editable &&
        order.state !== "completed" &&
        order.state !== "canceled" &&
        order.preview &&
        order.preview.issues.length > 0 && (
          <Alert className="border-warning/40 bg-warning/5">
          <ShieldAlert className="text-warning" />
          <AlertTitle>工单检查提醒（{order.preview.issues.length} 项）</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4 text-xs">
              {order.preview.issues.map((issue, idx) => (
                <li key={idx}>{issue.message}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {(bannerError || bannerIssues.length > 0) && (
        <Alert variant="destructive">
          <AlertCircle />
          {bannerError && <AlertTitle>{bannerError}</AlertTitle>}
          {bannerIssues.length > 0 && (
            <AlertDescription>
              <ul className="list-disc pl-4 text-xs">
                {bannerIssues.map((issue, idx) => (
                  <li key={idx}>{issue.message}</li>
                ))}
              </ul>
            </AlertDescription>
          )}
        </Alert>
      )}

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
        <div className="flex flex-col gap-4">
          <PerspectiveSwitcher
            value={activePerspective}
            recommended={recommendedPerspective}
            onChange={(view) => {
              setPerspectiveOverride({ forState: order.state, view })
              setTab("tasks")
            }}
          />

          <CableSnapshots order={order} />
          <Tabs value={tab} onValueChange={setTab} className="gap-4">
            <TabsList className="h-auto! w-full flex-wrap justify-start sm:h-8! sm:w-fit sm:flex-nowrap">
              <TabsTrigger value="tasks" className="flex-none px-2 py-1 text-xs sm:flex-1 sm:py-0.5 sm:text-sm">
                {activePerspective === "executor"
                  ? `现场施工单 (${order.tasks.length})`
                  : activePerspective === "approver"
                    ? `变更评估单 (${order.tasks.length})`
                    : `任务波次总览 (${order.tasks.length})`}
              </TabsTrigger>
              <TabsTrigger value="approvals" className="flex-none px-2 py-1 text-xs sm:flex-1 sm:py-0.5 sm:text-sm">
                审批步骤 ({order.approval_steps.length})
              </TabsTrigger>
              <TabsTrigger value="facts" className="flex-none px-2 py-1 text-xs sm:flex-1 sm:py-0.5 sm:text-sm">
                现场记录
              </TabsTrigger>
              <TabsTrigger value="actions" className="flex-none px-2 py-1 text-xs sm:flex-1 sm:py-0.5 sm:text-sm">
                操作审计
              </TabsTrigger>
            </TabsList>

            <TabsContent value="tasks">
              {activePerspective === "executor" && (
                <ExecutorRunbookView {...sharedPerspectiveProps} />
              )}
              {activePerspective === "approver" && (
                <ApproverReviewView {...sharedPerspectiveProps} />
              )}
              {activePerspective === "overview" && (
                <CreatorAcceptanceOverview {...sharedPerspectiveProps} />
              )}
            </TabsContent>

            <TabsContent value="approvals">
              <div className="grid grid-cols-12 gap-4 md:gap-6">
                {order.workflow_snapshot && (
                  <div className="col-span-12 lg:col-span-5">
                    <WorkflowFlowPreview
                      approvalMode={order.workflow_snapshot.approval_mode}
                      steps={order.workflow_snapshot.approval_steps}
                      liveSteps={order.approval_steps}
                      defaultTasks={order.workflow_snapshot.default_tasks}
                      taskTypes={order.workflow_snapshot.task_types}
                      acceptorRoles={order.workflow_snapshot.acceptor_roles}
                      autoExecute={order.workflow_snapshot.auto_execute}
                      autoAccept={order.workflow_snapshot.auto_accept}
                      roleNameMap={userRoleNameMap}
                      reservedAt={order.reserved_at}
                    />
                  </div>
                )}
                <div
                  className={
                    order.workflow_snapshot ? "col-span-12 lg:col-span-7" : "col-span-12"
                  }
                >
                  {order.approval_steps.length === 0 ? (
                    <Card>
                      <CardContent>
                        <Empty className="border">
                          <EmptyHeader>
                            <EmptyTitle>暂无审批步骤</EmptyTitle>
                            <EmptyDescription>
                              {order.workflow_snapshot?.approval_mode === "none"
                                ? "当前工单使用免审批直通流程，无需人工审批节点。"
                                : "暂无审批节点记录（通常在提交审批后生成）。"}
                            </EmptyDescription>
                          </EmptyHeader>
                        </Empty>
                      </CardContent>
                    </Card>
                  ) : (
                    <Card>
                      <CardContent className="flex flex-col divide-y px-0">
                        {order.approval_steps.map((step) => {
                          const decisions = step.decisions ?? []
                          const approvedRoles = new Set(
                            decisions
                              .filter((d) => d.decision === "approved" && d.role_code)
                              .map((d) => d.role_code!),
                          )
                          return (
                            <div
                              key={step.id}
                              className="flex flex-col gap-2.5 px-4 py-3.5 text-sm"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-col gap-0.5">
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
                                    {step.mode === "all" && step.approver_roles.length > 0
                                      ? ` · 已签 ${approvedRoles.size}/${step.approver_roles.length}`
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
                                    <span className="text-muted-foreground tabular-nums">
                                      {formatDateTime(step.acted_at)}
                                    </span>
                                  )}
                                </div>
                              </div>

                              {decisions.length > 0 && (
                                <div className="flex flex-col gap-1.5 rounded-lg border bg-surface/60 p-2.5 text-xs">
                                  {decisions.map((d) => (
                                    <div
                                      key={d.id}
                                      className="flex flex-wrap items-center justify-between gap-2"
                                    >
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <Badge
                                          variant={
                                            d.decision === "approved"
                                              ? "secondary"
                                              : "destructive"
                                          }
                                        >
                                          {d.decision === "approved" ? "同意" : "驳回"}
                                        </Badge>
                                        <span className="font-medium text-foreground">
                                          {d.actor_name || d.actor_id}
                                        </span>
                                        {d.role_code && (
                                          <Badge variant="outline">
                                            {userRoleNameMap[d.role_code] || d.role_code}
                                          </Badge>
                                        )}
                                        {d.comment && (
                                          <span className="text-muted-foreground">
                                            · {d.comment}
                                          </span>
                                        )}
                                      </div>
                                      <span className="text-muted-foreground tabular-nums">
                                        {formatDateTime(d.created_at)}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </CardContent>
                    </Card>
                  )}
                </div>
              </div>
            </TabsContent>

            <TabsContent value="facts">
              <MountFieldHistory
                order={order.id}
                tasks={order.tasks}
                deviceContext={order.device_context}
              />
            </TabsContent>

            <TabsContent value="actions">
              <MountActionHistory order={order.id} />
            </TabsContent>
          </Tabs>
        </div>
      )}

      {formDialog && (
        <MountActionDialog
          action={formDialog.action}
          taskTitle={formDialog.taskTitle}
          currentExpiry={order.reservation_expires_at}
          count={order.tasks.filter((t) => t.state !== "canceled").length}
          roleOptions={formDialog.action === "approve" ? approveRoleOptions : undefined}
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

      {assignDialog && (
        <TaskAssignDialog
          mode={assignDialog.mode}
          task={assignDialog.task}
          busy={busy}
          errorMessage={dialogError}
          onClose={() => {
            setDialogError("")
            setAssignDialog(null)
          }}
          onSubmit={handleAssignSubmit}
        />
      )}

      <WorkOrderPrintDialog
        open={printOpen}
        order={order}
        waveGroups={waveGroups}
        factsBySubject={factsBySubject}
        onClose={() => setPrintOpen(false)}
      />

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
