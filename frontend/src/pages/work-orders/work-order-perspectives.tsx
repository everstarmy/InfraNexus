import { useMemo, useState } from "react"
import { useStore } from "@tanstack/react-form"
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Cpu,
  Eye,
  HardHat,
  Layers,
  Network,
  Play,
  Printer,
  RotateCcw,
  Server,
  ShieldCheck,
  Sparkles,
  UserCheck,
  XCircle,
} from "lucide-react"
import { z } from "zod"
import { StatCard, StatGrid } from "@/components/common/stat-card"
import { FormField, useAppForm } from "@/components/form"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Field, FieldContent, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { formatDateTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import {
  mountOutcomes,
  taskStates,
  type MountFact,
  type MountOrderDetail,
  type MountOutcome,
  type MountState,
  type TaskState,
  type WorkOrderApprovalStep,
  type WorkOrderCommand,
  type WorkOrderTask,
  type WorkOrderTaskPreview,
  type WorkOrderTaskType,
} from "@/services/work-orders"
import { DeviceNameplate, formatDeviceModel } from "./device-identity"
import {
  buildExecutionTargets,
  collectTaskDeviceIds,
  nextOutcomesForTask,
  taskPluginRegistry,
} from "./task-registry"
import { summarizeTargetChange, TaskTargetDetails } from "./task-target-details"
import type { ExecutionTargetItem } from "./workflow-dialogs"

export type WorkOrderPerspective = "executor" | "approver" | "overview"

export function resolveDefaultPerspective(state: MountState): WorkOrderPerspective {
  switch (state) {
    case "submitted":
      return "approver"
    case "approved":
    case "executing":
      return "executor"
    default:
      return "overview"
  }
}

function taskStateVariant(
  state: TaskState,
): "default" | "secondary" | "destructive" | "outline" {
  if (state === "completed") return "default"
  if (state === "canceled") return "destructive"
  if (state === "pending") return "outline"
  return "secondary"
}

function isTargetDone(task: WorkOrderTask, latest?: MountFact): boolean {
  if (task.state === "completed") return true
  if (!latest || latest.outcome === "failed" || latest.outcome === "restored") return false
  if (task.task_type === "device.offboard") {
    return latest.outcome === "stored"
  }
  return true
}

function TaskHeading({
  task,
  asCardTitle = true,
}: {
  task: WorkOrderTask
  asCardTitle?: boolean
}) {
  const plugin = taskPluginRegistry[task.task_type]
  const Icon = plugin?.icon ?? Layers
  const typeLabel = plugin?.label ?? task.task_type
  const titleText = task.title?.trim() || typeLabel

  if (titleText === typeLabel) {
    return (
      <div className="flex items-center gap-2">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
          <Icon className="size-3.5" />
        </span>
        {asCardTitle ? (
          <CardTitle className="text-sm">{titleText}</CardTitle>
        ) : (
          <span className="text-sm font-semibold text-foreground">{titleText}</span>
        )}
      </div>
    )
  }

  return (
    <>
      <Badge variant="secondary">
        <Icon data-icon="inline-start" />
        {typeLabel}
      </Badge>
      {asCardTitle ? (
        <CardTitle className="text-sm">{titleText}</CardTitle>
      ) : (
        <span className="text-sm font-semibold text-foreground">{titleText}</span>
      )}
    </>
  )
}

export function PerspectiveSwitcher({
  value,
  recommended,
  onChange,
}: {
  value: WorkOrderPerspective
  recommended: WorkOrderPerspective
  onChange: (next: WorkOrderPerspective) => void
}) {
  const options: {
    key: WorkOrderPerspective
    label: string
    hint: string
    icon: typeof HardHat
  }[] = [
    {
      key: "executor",
      label: "执行人视角",
      hint: "看型号与 SN · 逐条干活报工",
      icon: HardHat,
    },
    {
      key: "approver",
      label: "审核人视角",
      hint: "看影响面 · 前后对照与风控",
      icon: ShieldCheck,
    },
    {
      key: "overview",
      label: "创建 / 验收总览",
      hint: "看全流程 · 现场核验归档",
      icon: Eye,
    },
  ]

  return (
    <ToggleGroup
      aria-label="工单角色视角切换"
      variant="outline"
      spacing={0}
      value={[value]}
      onValueChange={(vals) => {
        const next = vals[0] as WorkOrderPerspective | undefined
        if (next) onChange(next)
      }}
      className="grid w-full grid-cols-12 rounded-xl bg-surface p-1"
    >
      {options.map((opt) => {
        const Icon = opt.icon
        const active = value === opt.key
        const isRec = recommended === opt.key
        return (
          <ToggleGroupItem
            key={opt.key}
            value={opt.key}
            className={cn(
              "col-span-12 h-auto justify-start rounded-lg! border-0! px-3 py-2.5 text-left sm:col-span-4",
              active
                ? "bg-card! text-foreground shadow-2xs ring-1 ring-primary/25"
                : "bg-transparent text-muted-foreground hover:bg-card/60 hover:text-foreground",
            )}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-md",
                  active
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground",
                )}
              >
                <Icon className="size-4" />
              </span>
              <div className="flex min-w-0 flex-col">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <span>{opt.label}</span>
                  {isRec && <Badge variant="secondary">推荐</Badge>}
                </div>
                <span className="truncate text-xs font-normal text-muted-foreground">
                  {opt.hint}
                </span>
              </div>
            </div>
          </ToggleGroupItem>
        )
      })}
    </ToggleGroup>
  )
}

const mountOutcomeSchema = z.enum([
  "failed",
  "installed",
  "relocated",
  "verified",
  "powered_off",
  "ips_released",
  "dismounted",
  "stored",
  "completed",
  "skipped",
  "restored",
])

interface InlineRecordFormValues {
  outcome: MountOutcome
  evidence: string
  networkVerified: boolean
}

function InlineQuickRecordBar({
  taskId,
  taskType,
  target,
  outcomes,
  presets,
  busy,
  onCancel,
  onSubmit,
}: {
  taskId: string
  taskType: WorkOrderTaskType
  target: ExecutionTargetItem
  outcomes: readonly MountOutcome[]
  presets: string[]
  busy: boolean
  onCancel: () => void
  onSubmit: (input: WorkOrderCommand) => Promise<boolean>
}) {
  const actionableOutcomes = outcomes.filter((o) => o !== "restored")
  const selectableOutcomes = actionableOutcomes.length > 0 ? actionableOutcomes : outcomes
  const outcomeItems = useMemo(
    () => selectableOutcomes.map((opt) => ({ value: opt, label: mountOutcomes[opt] ?? opt })),
    [selectableOutcomes],
  )

  const defaultValues = useMemo<InlineRecordFormValues>(
    () => ({
      outcome: selectableOutcomes[0],
      evidence: presets[0] ?? "已现场核对设备型号与SN，按要求执行完成",
      networkVerified: false,
    }),
    [presets, selectableOutcomes],
  )

  const schema = useMemo(
    () =>
      z
        .object({
          outcome: mountOutcomeSchema,
          evidence: z
            .string()
            .trim()
            .min(1, "请填写简短现场核验说明")
            .max(1024, "说明不能超过 1024 个字符"),
          networkVerified: z.boolean(),
        })
        .superRefine((values, ctx) => {
          const needsNet =
            (Boolean(target.needsNetwork) || values.outcome === "ips_released") &&
            values.outcome !== "restored" &&
            values.outcome !== "skipped" &&
            (taskType === "device.mount" ||
              taskType === "device.management_ip" ||
              values.outcome === "ips_released")
          if (needsNet && !values.networkVerified) {
            ctx.addIssue({
              code: "custom",
              path: ["networkVerified"],
              message:
                values.outcome === "ips_released"
                  ? "请先勾选确认现场管理地址清理完毕"
                  : "请先勾选确认规划管理 IP 网络连通正常",
            })
          }
        }),
    [target.needsNetwork, taskType],
  )

  const { form, formRef, submit } = useAppForm<InlineRecordFormValues>({
    defaultValues,
    schema,
    resetKey: `${taskId}-${target.subjectKey}-${selectableOutcomes[0]}`,
    onSubmit: async (values) => {
      const ok = await onSubmit({
        facts: [
          {
            task_id: taskId,
            device_id: target.deviceId ?? null,
            subject_key: target.subjectKey,
            outcome: values.outcome,
            effective_at: new Date().toISOString(),
            evidence: values.evidence.trim(),
            network_verified: Boolean(target.needsNetwork && values.networkVerified),
          },
        ],
      })
      if (ok) onCancel()
    },
  })

  const currentOutcome = useStore(form.store, (s) => s.values.outcome)
  const currentEvidence = useStore(form.store, (s) => s.values.evidence)
  const needsNetCheck =
    (Boolean(target.needsNetwork) || currentOutcome === "ips_released") &&
    currentOutcome !== "restored" &&
    currentOutcome !== "skipped" &&
    (taskType === "device.mount" ||
      taskType === "device.management_ip" ||
      currentOutcome === "ips_released")

  const netCheckId = `inline-net-${taskId}-${target.subjectKey}`

  return (
    <>
      <Separator className="my-3" />
      <form
        ref={formRef}
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
        className="flex flex-col gap-3 rounded-lg bg-surface p-3 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-foreground">
            快速完成报工 · {mountOutcomes[currentOutcome] ?? currentOutcome}
          </span>
          {outcomeItems.length > 1 && (
            <form.Field name="outcome">
              {(field) => (
                <Select
                  value={field.state.value}
                  items={outcomeItems}
                  disabled={busy}
                  onValueChange={(v) => {
                    if (v) field.handleChange(v as MountOutcome)
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label="选择本次完成状态"
                    className="w-44 bg-background"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {outcomeItems.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              )}
            </form.Field>
          )}
        </div>

        {presets.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground">快捷核验说明：</span>
            {presets.map((preset, i) => (
              <Button
                key={i}
                type="button"
                size="xs"
                variant={currentEvidence === preset ? "secondary" : "outline"}
                className="h-auto max-w-full whitespace-normal py-1 text-left leading-snug"
                onClick={() => form.setFieldValue("evidence", preset)}
              >
                {preset}
              </Button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-start gap-2">
          <form.Field name="evidence">
            {(field) => (
              <FormField field={field} className="w-full min-w-0 sm:min-w-56 sm:flex-1">
                {(props) => (
                  <Input
                    {...props}
                    aria-label="行内现场核验说明"
                    className="bg-background text-xs"
                    maxLength={1024}
                    value={field.state.value}
                    disabled={busy}
                    placeholder="输入现场核验说明（例如：已核对型号与SN，上架通电正常）"
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                  />
                )}
              </FormField>
            )}
          </form.Field>
          <div className="flex items-center gap-1.5">
            <Button type="submit" size="sm" disabled={busy}>
              {busy ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <Check data-icon="inline-start" />
              )}
              确认提交此项
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
              收起
            </Button>
          </div>
        </div>

        {needsNetCheck && (
          <form.Field name="networkVerified">
            {(field) => {
              const err =
                (field.state.meta.isTouched || field.form.state.submissionAttempts > 0) &&
                field.state.meta.errors[0]
              const errMsg =
                typeof err === "string"
                  ? err
                  : (err as { message?: string } | undefined)?.message
              return (
                <Field orientation="horizontal" data-invalid={Boolean(errMsg) || undefined}>
                  <Checkbox
                    id={netCheckId}
                    checked={field.state.value}
                    aria-invalid={Boolean(errMsg) || undefined}
                    onCheckedChange={(v) => field.handleChange(Boolean(v))}
                  />
                  <FieldContent>
                    <FieldLabel
                      htmlFor={netCheckId}
                      className="cursor-pointer text-xs font-normal"
                    >
                      {currentOutcome === "ips_released"
                        ? "已确认现场管理地址配置清理完毕、可安全回收"
                        : "已测试规划管理 IP 网络连通性与端口可达"}
                    </FieldLabel>
                    {errMsg && <FieldError className="text-xs">{errMsg}</FieldError>}
                  </FieldContent>
                </Field>
              )
            }}
          </form.Field>
        )}
      </form>
    </>
  )
}

export interface SharedPerspectiveProps {
  order: MountOrderDetail
  waveGroups: Array<{ stage: number; tasks: WorkOrderTask[] }>
  previewByTask: Map<string, WorkOrderTaskPreview>
  factsBySubject: Map<string, MountFact>
  userId?: string
  isAdmin: boolean
  userRoleCodes: Set<string>
  userRoleNameMap: Record<string, string>
  canPlan: boolean
  canApprove: boolean
  canExecute: boolean
  canAccept: boolean
  canCancel: boolean
  canActCurrentStep: boolean
  approvalBlockReason: string
  activeApprovalStep?: WorkOrderApprovalStep
  executedBySelf: boolean
  acceptorRoleMatched: boolean
  acceptorRoles: string[]
  busy: boolean
  onStartOrder: () => void
  onSubmitAcceptance: () => void
  onAcceptOrder: () => void
  onOpenApprove: () => void
  onOpenReject: () => void
  onOpenReturn: () => void
  onClaimTask: (task: WorkOrderTask) => void
  onOpenAssignTask: (task: WorkOrderTask) => void
  onOpenExecDialog: (task: WorkOrderTask, targets: ExecutionTargetItem[]) => void
  onInlineRecord: (input: WorkOrderCommand) => Promise<boolean>
  onCancelTask: (task: WorkOrderTask) => void
  onOpenPrint?: () => void
}

export function ExecutorRunbookView(props: SharedPerspectiveProps) {
  const {
    order,
    waveGroups,
    previewByTask,
    factsBySubject,
    userId,
    isAdmin,
    userRoleCodes,
    userRoleNameMap,
    canPlan,
    canApprove,
    canExecute,
    canCancel,
    busy,
    onStartOrder,
    onSubmitAcceptance,
    onClaimTask,
    onOpenAssignTask,
    onOpenExecDialog,
    onInlineRecord,
    onCancelTask,
    onOpenPrint,
  } = props

  const [itemFilter, setItemFilter] = useState<"all" | "todo" | "done">("all")
  const [inlineOpenKey, setInlineOpenKey] = useState<string | null>(null)

  let totalManualItems = 0
  let completedManualItems = 0
  let autoCompletedTasks = 0
  for (const g of waveGroups) {
    for (const task of g.tasks) {
      if (task.state === "canceled") continue
      if (task.execution_mode === "auto" && task.auto_exec_status === "succeeded") {
        autoCompletedTasks++
        continue
      }
      const targets = buildExecutionTargets(task, order.device_context)
      for (const target of targets) {
        totalManualItems++
        const latest = factsBySubject.get(`${task.id}:${target.subjectKey}`)
        if (isTargetDone(task, latest)) {
          completedManualItems++
        }
      }
    }
  }
  const pendingManualItems = Math.max(0, totalManualItems - completedManualItems)
  const progressPct =
    totalManualItems > 0 ? Math.round((completedManualItems / totalManualItems) * 100) : 100
  const allActiveTasksCompleted =
    order.tasks.filter((t) => t.state !== "canceled").length > 0 &&
    order.tasks.filter((t) => t.state !== "canceled").every((t) => t.state === "completed")

  let runningIndex = 0

  return (
    <div className="flex flex-col gap-5">
      {order.state === "approved" && (
        <Alert className="border-primary/35 bg-primary/5 max-sm:pr-2.5! sm:pr-32!">
          <Play className="text-primary" />
          <AlertTitle>工单已获允许执行确认，资源已锁定预占</AlertTitle>
          <AlertDescription>
            进入机房施工前，请点击「开始执行」激活逐条现场报工面板。
          </AlertDescription>
          {canExecute && (
            <AlertAction className="max-sm:static max-sm:col-start-2 max-sm:mt-2">
              <Button type="button" size="sm" disabled={busy} onClick={onStartOrder}>
                <Play data-icon="inline-start" />
                开始执行
              </Button>
            </AlertAction>
          )}
        </Alert>
      )}

      {order.state === "executing" && allActiveTasksCompleted && (
        <Alert className="border-success/40 bg-success/5 max-sm:pr-2.5! sm:pr-32!">
          <CheckCircle2 className="text-success" />
          <AlertTitle>全部现场施工条目已核验完成</AlertTitle>
          <AlertDescription>
            请确认线缆标签与现场环境整理完毕，点击「提交验收」交由验收人核验归档。
          </AlertDescription>
          {canExecute && (
            <AlertAction className="max-sm:static max-sm:col-start-2 max-sm:mt-2">
              <Button type="button" size="sm" disabled={busy} onClick={onSubmitAcceptance}>
                <CheckCircle2 data-icon="inline-start" />
                提交验收
              </Button>
            </AlertAction>
          )}
        </Alert>
      )}

      {/* 进度与条目筛选控制卡 */}
      <Card size="sm">
        <CardContent className="flex flex-wrap items-center justify-between gap-4">
          <Progress value={progressPct} className="w-full min-w-0 sm:min-w-60 sm:flex-1">
            <ProgressLabel className="text-xs">
              现场施工进度 · 已完成{" "}
              <span className="font-mono font-semibold text-primary tabular-nums">
                {completedManualItems}
              </span>
              /
              <span className="font-mono font-semibold tabular-nums">{totalManualItems}</span>{" "}
              项人工条目
              {autoCompletedTasks > 0 ? `（另有 ${autoCompletedTasks} 项系统自动完成）` : ""}
            </ProgressLabel>
            <ProgressValue className="text-xs font-medium" />
          </Progress>

          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <ToggleGroup
              variant="outline"
              size="sm"
              spacing={0}
              value={[itemFilter]}
              aria-label="筛选施工条目状态"
              onValueChange={(vals) => {
                const next = vals[0] as "all" | "todo" | "done" | undefined
                if (next) setItemFilter(next)
              }}
            >
              <ToggleGroupItem value="all">全部 ({totalManualItems})</ToggleGroupItem>
              <ToggleGroupItem value="todo">待执行 ({pendingManualItems})</ToggleGroupItem>
              <ToggleGroupItem value="done">已完成 ({completedManualItems})</ToggleGroupItem>
            </ToggleGroup>

            {onOpenPrint && (
              <Button type="button" size="sm" variant="outline" onClick={onOpenPrint}>
                <Printer data-icon="inline-start" />
                打印施工单
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* 按波次渲染现场施工指令单 */}
      <div className="flex flex-col gap-6">
        {waveGroups.map((group) => (
          <section key={group.stage} className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <Badge variant="outline" className="font-mono">
                第 {group.stage} 波次
              </Badge>
              <span className="text-xs text-muted-foreground">
                共 {group.tasks.length} 个施工任务
              </span>
              <Separator className="flex-1" />
            </div>

            <div className="flex flex-col gap-4">
              {group.tasks.map((task) => {
                const taskPreview = previewByTask.get(task.id)
                const targets = buildExecutionTargets(task, order.device_context)
                const isCanceled = task.state === "canceled"
                const isCompleted = task.state === "completed"
                const isLocked = Boolean(taskPreview?.wave_locked)
                const taskExecRoles = task.executor_roles ?? []
                const isAssignedToOther = Boolean(
                  task.assignee_id && task.assignee_id !== userId && !isAdmin,
                )
                const roleMismatch =
                  !task.assignee_id &&
                  taskExecRoles.length > 0 &&
                  !isAdmin &&
                  !taskExecRoles.some((r) => userRoleCodes.has(r))
                const canActorExecuteTask = !isAssignedToOther && !roleMismatch
                const canRecordTask =
                  order.state === "executing" &&
                  !isCanceled &&
                  !isLocked &&
                  canExecute &&
                  targets.length > 0 &&
                  canActorExecuteTask &&
                  !(task.execution_mode === "auto" && task.auto_exec_status === "succeeded")
                const canClaimThisTask =
                  (order.state === "approved" || order.state === "executing") &&
                  !isCanceled &&
                  !isCompleted &&
                  !task.assignee_id &&
                  task.execution_mode !== "auto" &&
                  canExecute &&
                  (taskExecRoles.length === 0 ||
                    isAdmin ||
                    taskExecRoles.some((r) => userRoleCodes.has(r)))
                const canAssignThisTask =
                  (order.state === "submitted" ||
                    order.state === "approved" ||
                    order.state === "executing") &&
                  !isCanceled &&
                  !isCompleted &&
                  task.execution_mode !== "auto" &&
                  (canPlan ||
                    canApprove ||
                    isAdmin ||
                    Boolean(task.assignee_id && task.assignee_id === userId))
                const canCancelThisTask =
                  (order.state === "approved" || order.state === "executing") &&
                  !isCanceled &&
                  taskPreview?.can_cancel !== false &&
                  canCancel

                const visibleTargets = targets.filter((target) => {
                  if (itemFilter === "all") return true
                  const latest = factsBySubject.get(`${task.id}:${target.subjectKey}`)
                  const done = isTargetDone(task, latest)
                  return itemFilter === "done" ? done : !done
                })

                return (
                  <Card
                    key={task.id}
                    className={cn(
                      isCanceled && "opacity-65",
                      isLocked && !isCanceled && "bg-surface/40",
                    )}
                  >
                    <CardHeader className="border-b max-sm:grid-cols-1!">
                      <div className="flex min-w-0 flex-col gap-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <TaskHeading task={task} />
                          <Badge variant={taskStateVariant(task.state)}>
                            {taskStates[task.state] ?? task.state}
                          </Badge>
                          <Badge variant="outline">
                            {task.execution_mode === "auto" ? "系统自动执行" : "人工执行"}
                          </Badge>
                          {task.execution_mode === "auto" &&
                            task.auto_exec_status === "succeeded" && (
                              <Badge className="bg-success text-success-foreground">
                                自动执行完成
                              </Badge>
                            )}
                          {task.execution_mode === "auto" &&
                            task.auto_exec_status === "failed" && (
                              <Badge variant="destructive">自动执行失败（可人工接管）</Badge>
                            )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          {task.assignee_id ? (
                            <span className="inline-flex items-center gap-1 font-medium text-foreground">
                              <UserCheck className="size-3.5 text-primary" />
                              执行人：{task.assignee_name || task.assignee_id}
                            </span>
                          ) : (
                            !isCanceled &&
                            !isCompleted &&
                            task.execution_mode !== "auto" && <span>待认领</span>
                          )}
                          {taskExecRoles.length > 0 && (
                            <span>
                              · 角色：
                              {taskExecRoles
                                .map((r) => userRoleNameMap[r] || r)
                                .join(" / ")}
                            </span>
                          )}
                          {taskPreview?.cross_zone_moved && (
                            <Badge variant="outline" className="border-warning/50 text-warning">
                              <AlertTriangle data-icon="inline-start" />
                              跨区迁移
                            </Badge>
                          )}
                          {isLocked && !isCanceled && (
                            <Badge variant="outline">
                              <Clock data-icon="inline-start" />
                              等待前置波次
                            </Badge>
                          )}
                          {order.state === "executing" &&
                            !isCanceled &&
                            !isLocked &&
                            canExecute &&
                            !canActorExecuteTask && (
                              <Badge variant="outline">
                                {isAssignedToOther
                                  ? `已指派给 ${task.assignee_name || "其他执行人"}`
                                  : `需角色执行：${taskExecRoles.join(" / ")}`}
                              </Badge>
                            )}
                          {!isCanceled && taskPreview?.can_cancel === false && (
                            <span>· 不可局部撤销</span>
                          )}
                        </div>

                        {task.cancel_reason && (
                          <p className="text-xs text-destructive">
                            任务撤销原因：{task.cancel_reason}
                          </p>
                        )}
                        {task.auto_exec_status === "failed" && task.auto_exec_error && (
                          <p className="text-xs text-destructive">
                            自动执行异常：{task.auto_exec_error}
                          </p>
                        )}
                      </div>

                      <CardAction className="max-sm:col-start-1 max-sm:row-span-1 max-sm:row-start-auto max-sm:mt-1 max-sm:justify-self-start">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {canClaimThisTask && (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={busy}
                              onClick={() => onClaimTask(task)}
                            >
                              认领任务
                            </Button>
                          )}
                          {canAssignThisTask && (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={busy}
                              onClick={() => onOpenAssignTask(task)}
                            >
                              {task.assignee_id ? "转派" : "指派"}
                            </Button>
                          )}
                          {canRecordTask && targets.length > 1 && (
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={busy}
                              onClick={() => onOpenExecDialog(task, targets)}
                            >
                              批量登记 ({targets.length})
                            </Button>
                          )}
                          {canCancelThisTask && (
                            <Button
                              type="button"
                              size="xs"
                              variant="destructive"
                              disabled={busy}
                              onClick={() => onCancelTask(task)}
                            >
                              撤销此任务
                            </Button>
                          )}
                        </div>
                      </CardAction>
                    </CardHeader>

                    <CardContent className="flex flex-col gap-3">
                      {visibleTargets.length > 0 ? (
                        visibleTargets.map((target) => {
                          runningIndex++
                          const seqLabel = String(runningIndex).padStart(2, "0")
                          const subjectKeyId = `${task.id}:${target.subjectKey}`
                          const latest = factsBySubject.get(subjectKeyId)
                          const done = isTargetDone(task, latest)
                          const inlineOpen = inlineOpenKey === subjectKeyId
                          const changeInfo = summarizeTargetChange({
                            task,
                            target,
                            latestFact: latest,
                            deviceContext: order.device_context,
                            rackContext: order.rack_context,
                            subnetContext: order.subnet_context,
                            partContext: order.part_context,
                            warehouseContext: order.warehouse_context,
                            binContext: order.bin_context,
                          })
                          const itemOutcomes = nextOutcomesForTask(
                            task,
                            [target],
                            factsBySubject,
                          )

                          return (
                            <div
                              key={target.subjectKey}
                              className={cn(
                                "rounded-xl border p-3.5 transition-colors",
                                done
                                  ? "border-success/35 bg-success/[0.03]"
                                  : "border-border bg-card hover:border-primary/30",
                              )}
                            >
                              <TaskTargetDetails
                                task={task}
                                target={target}
                                latestFact={latest}
                                deviceContext={order.device_context}
                                rackContext={order.rack_context}
                                subnetContext={order.subnet_context}
                                partContext={order.part_context}
                                addressContext={order.address_context}
                                warehouseContext={order.warehouse_context}
                                binContext={order.bin_context}
                                leading={
                                  <div
                                    className={cn(
                                      "flex size-7 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-bold tabular-nums sm:size-8",
                                      done
                                        ? "bg-success text-success-foreground"
                                        : "bg-surface text-foreground ring-1 ring-border",
                                    )}
                                  >
                                    {done ? <Check className="size-4" /> : `#${seqLabel}`}
                                  </div>
                                }
                                trailing={
                                  <>
                                    {latest ? (
                                      <Badge
                                        variant={
                                          latest.outcome === "restored"
                                            ? "outline"
                                            : done
                                              ? "default"
                                              : "secondary"
                                        }
                                        className={cn(
                                          "h-auto max-w-full shrink whitespace-normal break-words py-0.5 text-left",
                                          done && "bg-success text-success-foreground",
                                        )}
                                      >
                                        {mountOutcomes[latest.outcome] ?? latest.outcome} ·{" "}
                                        {formatDateTime(latest.effective_at)}
                                      </Badge>
                                    ) : task.execution_mode === "auto" &&
                                      task.auto_exec_status === "succeeded" ? (
                                      <Badge variant="secondary">系统已自动变更</Badge>
                                    ) : (
                                      <Badge variant="outline">待执行确认</Badge>
                                    )}

                                    {latest?.evidence && (
                                      <span className="max-w-full break-words text-xs text-muted-foreground md:max-w-64 md:text-right">
                                        记录：
                                        {latest.payload?.decision &&
                                          (latest.payload.decision === "return"
                                            ? "实物归位 · "
                                            : "库位调拨 · ")}
                                        {latest.evidence}
                                      </span>
                                    )}

                                    {canRecordTask && (
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        {!done && !target.correctionMode && (
                                          <Button
                                            type="button"
                                            size="xs"
                                            variant={inlineOpen ? "secondary" : "default"}
                                            disabled={busy}
                                            onClick={() =>
                                              setInlineOpenKey(inlineOpen ? null : subjectKeyId)
                                            }
                                          >
                                            <Sparkles data-icon="inline-start" />
                                            {task.task_type === "device.offboard" && latest
                                              ? "推进下一步"
                                              : "完成此项"}
                                          </Button>
                                        )}
                                        <Button
                                          type="button"
                                          size="xs"
                                          variant="outline"
                                          disabled={busy}
                                          onClick={() => onOpenExecDialog(task, [target])}
                                        >
                                          登记结果
                                        </Button>
                                      </div>
                                    )}
                                  </>
                                }
                              />

                              {inlineOpen && canRecordTask && (
                                <InlineQuickRecordBar
                                  taskId={task.id}
                                  taskType={task.task_type}
                                  target={target}
                                  outcomes={itemOutcomes}
                                  presets={changeInfo.quickPresets}
                                  busy={busy}
                                  onCancel={() => setInlineOpenKey(null)}
                                  onSubmit={onInlineRecord}
                                />
                              )}
                            </div>
                          )
                        })
                      ) : (
                        <Empty className="py-5">
                          <EmptyHeader>
                            <EmptyMedia variant="icon">
                              <ClipboardCheck />
                            </EmptyMedia>
                            <EmptyTitle>
                              {targets.length > 0 ? "当前筛选下无匹配条目" : "此任务暂无目标条目"}
                            </EmptyTitle>
                            <EmptyDescription>
                              {targets.length > 0
                                ? "可切换上方「全部 / 待执行 / 已完成」查看其他施工条目。"
                                : "请返回编辑草稿补充目标服务器或检查项。"}
                            </EmptyDescription>
                          </EmptyHeader>
                        </Empty>
                      )}

                      {taskPreview?.issues && taskPreview.issues.length > 0 && (
                        <Alert variant="destructive">
                          <AlertTriangle />
                          <AlertDescription>
                            <ul className="list-disc pl-4 text-xs">
                              {taskPreview.issues.map((issue, idx) => (
                                <li key={idx}>{issue.message}</li>
                              ))}
                            </ul>
                          </AlertDescription>
                        </Alert>
                      )}
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

export function ApproverReviewView(props: SharedPerspectiveProps) {
  const {
    order,
    waveGroups,
    previewByTask,
    factsBySubject,
    canApprove,
    canActCurrentStep,
    approvalBlockReason,
    activeApprovalStep,
    busy,
    onOpenApprove,
    onOpenReject,
  } = props

  const activeTasks = order.tasks.filter((t) => t.state !== "canceled")
  const uniqueDeviceIds = new Set<string>()
  let rackMoveCount = 0
  let ipChangeCount = 0
  let configOrWarrantyCount = 0
  let crossZoneCount = 0

  for (const t of activeTasks) {
    for (const did of collectTaskDeviceIds(t)) uniqueDeviceIds.add(did)
    const tp = previewByTask.get(t.id)
    if (tp?.cross_zone_moved) crossZoneCount++
    if (
      t.task_type === "device.mount" ||
      t.task_type === "device.relocate" ||
      t.task_type === "device.offboard"
    ) {
      rackMoveCount += collectTaskDeviceIds(t).length
    }
    if (t.task_type === "device.mount") {
      const payload = t.payload as { items?: Array<{ addresses?: unknown[] }> }
      ipChangeCount += (payload.items ?? []).filter((it) => (it.addresses?.length ?? 0) > 0).length
    } else if (t.task_type === "device.management_ip") {
      const payload = t.payload as {
        items?: Array<{ addresses?: unknown[]; release_address_ids?: unknown[] }>
      }
      ipChangeCount += (payload.items ?? []).filter(
        (it) => (it.addresses?.length ?? 0) > 0 || (it.release_address_ids?.length ?? 0) > 0,
      ).length
    }
    if (t.task_type === "device.configuration" || t.task_type === "device.warranty") {
      configOrWarrantyCount += collectTaskDeviceIds(t).length
    }
  }

  const modelCounts = new Map<string, number>()
  for (const did of uniqueDeviceIds) {
    const dev = order.device_context?.[did]
    const label = formatDeviceModel(dev)
    modelCounts.set(label, (modelCounts.get(label) ?? 0) + 1)
  }
  const modelSummary =
    [...modelCounts.entries()].map(([m, c]) => `${m} × ${c}`).join(" · ") ||
    "仅含人工检查项"

  const isTerminalOrder = order.state === "completed" || order.state === "canceled"
  const issueCount = isTerminalOrder ? 0 : (order.preview?.issues?.length ?? 0)

  return (
    <div className="flex flex-col gap-5">
      {/* 审核人置顶决策横幅 */}
      {order.state === "submitted" && (
        <Card className="border-primary/30 bg-primary/[0.04]">
          <CardHeader className="max-sm:grid-cols-1!">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-sm">
                待允许执行确认
                {activeApprovalStep ? ` · 当前节点：${activeApprovalStep.step_name}` : ""}
              </CardTitle>
              {order.reserved_at && (
                <Badge variant="secondary">第 1 步已锁定资源预占</Badge>
              )}
            </div>
            <CardDescription className="text-xs break-words">
              发起人：{order.creator_name || "—"} · 提交时间：
              {formatDateTime(order.submitted_at || order.created_at)}
              {order.notes ? ` · 作业说明：${order.notes}` : ""}
            </CardDescription>
            <CardAction className="max-sm:col-start-1 max-sm:row-span-1 max-sm:row-start-auto max-sm:mt-1 max-sm:justify-self-start">
              <div className="flex flex-wrap items-center gap-2">
                {canApprove && canActCurrentStep ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={onOpenReject}
                    >
                      <XCircle data-icon="inline-start" />
                      驳回修改
                    </Button>
                    <Button type="button" size="sm" disabled={busy} onClick={onOpenApprove}>
                      <CheckCircle2 data-icon="inline-start" />
                      {order.reserved_at ? "批准通过" : "批准并进入执行"}
                    </Button>
                  </>
                ) : (
                  approvalBlockReason && (
                    <Badge variant="outline">{approvalBlockReason}</Badge>
                  )
                )}
              </div>
            </CardAction>
          </CardHeader>
        </Card>
      )}

      {/* 4 宫格变更影响概览（复用 StatGrid + StatCard） */}
      <StatGrid>
        <StatCard
          className="col-span-12 sm:col-span-6 xl:col-span-3"
          label="涉及目标设备"
          value={`${uniqueDeviceIds.size} 台`}
          icon={Server}
          tone="primary"
          hint={modelSummary}
        />
        <StatCard
          className="col-span-12 sm:col-span-6 xl:col-span-3"
          label="机柜物理位置变动"
          value={`${rackMoveCount} 台次`}
          icon={Cpu}
          tone="info"
          hint="涵盖上架 · 迁柜 · 退网下线"
        />
        <StatCard
          className="col-span-12 sm:col-span-6 xl:col-span-3"
          label="网络与配置变更"
          value={`${ipChangeCount + configOrWarrantyCount} 台次`}
          icon={Network}
          tone="violet"
          hint={`IP 变更 ${ipChangeCount} · 配件维保 ${configOrWarrantyCount}`}
        />
        <StatCard
          className="col-span-12 sm:col-span-6 xl:col-span-3"
          label="冲突与风险预检"
          value={
            order.state === "completed"
              ? "已验收归档"
              : order.state === "canceled"
                ? "已撤销"
                : issueCount > 0
                  ? `${issueCount} 项冲突`
                  : crossZoneCount > 0
                    ? `${crossZoneCount} 项跨区`
                    : "预检通过"
          }
          icon={ShieldCheck}
          tone={
            isTerminalOrder
              ? order.state === "completed"
                ? "success"
                : "default"
              : issueCount > 0
                ? "danger"
                : crossZoneCount > 0
                  ? "warning"
                  : "success"
          }
          hint={`${activeTasks.length} 个子任务 · ${waveGroups.length} 个波次`}
        />
      </StatGrid>

      {/* 逐波次 Before -> After 变更对照单（shadcn Table） */}
      <div className="flex flex-col gap-4">
        {waveGroups.map((group) => (
          <Card key={group.stage}>
            <CardHeader className="border-b">
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="font-mono">
                  第 {group.stage} 波次
                </Badge>
                <CardTitle className="text-sm">变更前后明细对照</CardTitle>
              </div>
              <CardDescription className="text-xs">
                共 {group.tasks.length} 个子任务，审核确认后将按波次推进执行。
              </CardDescription>
            </CardHeader>

            <CardContent className="flex flex-col gap-5">
              {group.tasks.map((task) => {
                const taskPreview = previewByTask.get(task.id)
                const targets = buildExecutionTargets(task, order.device_context)

                return (
                  <div key={task.id} className="flex flex-col gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <TaskHeading task={task} asCardTitle={false} />
                        <Badge variant="outline">
                          {task.execution_mode === "auto"
                            ? "批准后系统自动执行"
                            : task.assignee_name
                              ? `执行人：${task.assignee_name}`
                              : "人工现场执行（待认领）"}
                        </Badge>
                        {taskPreview?.cross_zone_moved && (
                          <Badge variant="outline" className="border-warning/50 text-warning">
                            <AlertTriangle data-icon="inline-start" />
                            跨区迁移
                          </Badge>
                        )}
                      </div>
                      <Badge variant={taskStateVariant(task.state)}>
                        {taskStates[task.state] ?? task.state}
                      </Badge>
                    </div>

                    {targets.length > 0 && (
                      <>
                        {/* 小屏卡片对照视图，避免固定三列表格挤压 */}
                        <div className="flex flex-col divide-y rounded-lg border md:hidden">
                          {targets.map((target) => {
                            const dev = target.deviceId
                              ? order.device_context?.[target.deviceId]
                              : undefined
                            const latest = factsBySubject.get(
                              `${task.id}:${target.subjectKey}`,
                            )
                            const diff = summarizeTargetChange({
                              task,
                              target,
                              latestFact: latest,
                              deviceContext: order.device_context,
                              rackContext: order.rack_context,
                              subnetContext: order.subnet_context,
                              partContext: order.part_context,
                              warehouseContext: order.warehouse_context,
                              binContext: order.bin_context,
                            })
                            return (
                              <div
                                key={target.subjectKey}
                                className="flex min-w-0 flex-col gap-2.5 p-3 text-xs"
                              >
                                <DeviceNameplate
                                  dev={dev}
                                  fallbackTitle={target.title}
                                  copyableSn
                                  showHardware
                                />
                                <div className="grid grid-cols-1 gap-2 rounded-lg bg-surface/70 p-2.5">
                                  <div className="min-w-0">
                                    <div className="text-[11px] font-medium text-muted-foreground">
                                      变更前现状
                                    </div>
                                    <div className="mt-0.5 break-words text-muted-foreground">
                                      {diff.beforeText}
                                    </div>
                                  </div>
                                  <div className="min-w-0 border-t border-border/60 pt-2">
                                    <div className="text-[11px] font-medium text-primary">
                                      变更后目标
                                    </div>
                                    <div className="mt-0.5 flex flex-wrap items-start gap-1.5 font-medium text-foreground">
                                      <ArrowRight className="mt-0.5 size-3.5 shrink-0 text-primary" />
                                      <span className="min-w-0 flex-1 break-words">
                                        {diff.afterText}
                                      </span>
                                      {diff.crossZoneName && (
                                        <Badge
                                          variant="outline"
                                          className="h-auto max-w-full shrink whitespace-normal border-warning/50 py-0.5 text-warning"
                                        >
                                          跨区至 {diff.crossZoneName}
                                        </Badge>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </div>
                            )
                          })}
                        </div>

                        {/* 中大屏三列对照表格 */}
                        <div className="hidden overflow-hidden rounded-lg border md:block">
                          <Table className="table-fixed">
                            <TableHeader>
                              <TableRow className="bg-muted/40 hover:bg-muted/40">
                                <TableHead className="w-[44%]">
                                  目标设备（型号 / 序列号 / 硬件配置）
                                </TableHead>
                                <TableHead className="w-[24%]">变更前现状</TableHead>
                                <TableHead className="w-[32%]">变更后目标</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {targets.map((target) => {
                                const dev = target.deviceId
                                  ? order.device_context?.[target.deviceId]
                                  : undefined
                                const latest = factsBySubject.get(
                                  `${task.id}:${target.subjectKey}`,
                                )
                                const diff = summarizeTargetChange({
                                  task,
                                  target,
                                  latestFact: latest,
                                  deviceContext: order.device_context,
                                  rackContext: order.rack_context,
                                  subnetContext: order.subnet_context,
                                  partContext: order.part_context,
                                  warehouseContext: order.warehouse_context,
                                  binContext: order.bin_context,
                                })
                                return (
                                  <TableRow key={target.subjectKey}>
                                    <TableCell className="whitespace-normal">
                                      <DeviceNameplate
                                        dev={dev}
                                        fallbackTitle={target.title}
                                        copyableSn
                                        showHardware
                                      />
                                    </TableCell>
                                    <TableCell className="text-xs text-muted-foreground whitespace-normal break-words">
                                      {diff.beforeText}
                                    </TableCell>
                                    <TableCell className="text-xs font-medium text-foreground whitespace-normal break-words">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <ArrowRight className="size-3.5 shrink-0 text-primary" />
                                        <span className="break-words">{diff.afterText}</span>
                                        {diff.crossZoneName && (
                                          <Badge
                                            variant="outline"
                                            className="h-auto max-w-full shrink whitespace-normal border-warning/50 py-0.5 text-warning"
                                          >
                                            跨区至 {diff.crossZoneName}
                                          </Badge>
                                        )}
                                      </div>
                                    </TableCell>
                                  </TableRow>
                                )
                              })}
                            </TableBody>
                          </Table>
                        </div>
                      </>
                    )}
                  </div>
                )
              })}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  )
}

export function CreatorAcceptanceOverview(props: SharedPerspectiveProps) {
  const {
    order,
    waveGroups,
    previewByTask,
    factsBySubject,
    canAccept,
    executedBySelf,
    acceptorRoleMatched,
    acceptorRoles,
    busy,
    onAcceptOrder,
    onOpenReturn,
  } = props

  return (
    <div className="flex flex-col gap-5">
      {order.state === "acceptance_pending" && (
        <Card className="border-primary/30 bg-primary/[0.04]">
          <CardHeader className="max-sm:grid-cols-1!">
            <CardTitle className="flex items-center gap-2 text-sm">
              <ClipboardCheck className="size-4 shrink-0 text-primary" />
              现场施工已完成，等待验收人核验归档
            </CardTitle>
            <CardDescription className="text-xs break-words">
              提请验收人：{order.acceptance_submitted_by_name || "现场执行人"} · 提交时间：
              {formatDateTime(order.acceptance_submitted_at)}
            </CardDescription>
            {canAccept && (
              <CardAction className="max-sm:col-start-1 max-sm:row-span-1 max-sm:row-start-auto max-sm:mt-1 max-sm:justify-self-start">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={onOpenReturn}
                  >
                    <RotateCcw data-icon="inline-start" />
                    退回执行
                  </Button>
                  {!executedBySelf && acceptorRoleMatched ? (
                    <Button type="button" size="sm" disabled={busy} onClick={onAcceptOrder}>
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
                </div>
              </CardAction>
            )}
          </CardHeader>
        </Card>
      )}

      <div className="flex flex-col gap-5">
        {waveGroups.map((group) => (
          <section key={group.stage} className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <Badge variant="outline" className="font-mono">
                第 {group.stage} 波次
              </Badge>
              <span className="text-xs text-muted-foreground">
                共 {group.tasks.length} 个子任务
              </span>
              <Separator className="flex-1" />
            </div>

            <div className="flex flex-col gap-3">
              {group.tasks.map((task) => {
                const taskPreview = previewByTask.get(task.id)
                const targets = buildExecutionTargets(task, order.device_context)

                return (
                  <Card key={task.id}>
                    <CardHeader className="border-b max-sm:grid-cols-1!">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <TaskHeading task={task} />
                        <Badge variant={taskStateVariant(task.state)}>
                          {taskStates[task.state] ?? task.state}
                        </Badge>
                        <Badge variant="outline">
                          {task.execution_mode === "auto"
                            ? "系统自动执行"
                            : task.assignee_name
                              ? `执行人：${task.assignee_name}`
                              : "人工执行"}
                        </Badge>
                        {task.execution_mode === "auto" &&
                          task.auto_exec_status === "succeeded" && (
                            <Badge className="bg-success text-success-foreground">
                              自动执行完成
                            </Badge>
                          )}
                      </div>
                      {task.completed_at && (
                        <CardAction className="max-sm:col-start-1 max-sm:row-span-1 max-sm:row-start-auto max-sm:mt-0.5 max-sm:justify-self-start">
                          <span className="text-xs text-muted-foreground tabular-nums">
                            完成于 {formatDateTime(task.completed_at)}
                          </span>
                        </CardAction>
                      )}
                    </CardHeader>

                    <CardContent className="flex flex-col gap-3">
                      {taskPreview?.summary_lines && taskPreview.summary_lines.length > 0 && (
                        <ul className="flex flex-col gap-1 rounded-lg bg-surface px-3 py-2 text-xs text-muted-foreground">
                          {taskPreview.summary_lines.map((line, i) => (
                            <li key={i} className="break-words">
                              {line}
                            </li>
                          ))}
                        </ul>
                      )}

                      {targets.length > 0 && (
                        <div className="flex flex-col divide-y rounded-lg border">
                          {targets.map((target) => {
                            const latest = factsBySubject.get(
                              `${task.id}:${target.subjectKey}`,
                            )
                            return (
                              <div key={target.subjectKey} className="p-3">
                                <TaskTargetDetails
                                  task={task}
                                  target={target}
                                  latestFact={latest}
                                  deviceContext={order.device_context}
                                  rackContext={order.rack_context}
                                  subnetContext={order.subnet_context}
                                  partContext={order.part_context}
                                  addressContext={order.address_context}
                                  warehouseContext={order.warehouse_context}
                                  binContext={order.bin_context}
                                  trailing={
                                    latest ? (
                                      <>
                                        <Badge
                                          variant={
                                            latest.outcome === "restored"
                                              ? "outline"
                                              : "secondary"
                                          }
                                          className="h-auto max-w-full shrink whitespace-normal break-words py-0.5 text-left"
                                        >
                                          {mountOutcomes[latest.outcome] ?? latest.outcome} ·{" "}
                                          {formatDateTime(latest.effective_at)}
                                        </Badge>
                                        {latest.evidence && (
                                          <span className="max-w-full break-words text-left text-xs text-muted-foreground md:max-w-72 md:text-right">
                                            现场记录：
                                            {latest.payload?.decision &&
                                              (latest.payload.decision === "return"
                                                ? "实物归位 · "
                                                : "库位调拨 · ")}
                                            {latest.evidence}
                                          </span>
                                        )}
                                      </>
                                    ) : task.execution_mode === "auto" &&
                                      task.auto_exec_status === "succeeded" ? (
                                      <Badge variant="secondary">系统已自动提交台账</Badge>
                                    ) : (
                                      <span className="text-muted-foreground">无现场记录</span>
                                    )
                                  }
                                />
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
