import {
  ArrowDown,
  CheckCircle2,
  Clock,
  GitBranch,
  Play,
  ShieldCheck,
  Sparkles,
  UserCheck,
  XCircle,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import {
  workOrderKinds,
  type WorkOrderApprovalStep,
  type WorkflowDefaultTask,
  type WorkflowStepDefinition,
  type WorkOrderTaskType,
} from "@/services/work-orders"
import { taskPluginRegistry } from "./task-registry"

const modeLabelMap: Record<string, string> = {
  single: "单签",
  any: "或签",
  all: "会签",
}

const stepStateLabel: Record<string, string> = {
  pending: "待审批",
  approved: "已通过",
  rejected: "已驳回",
  skipped: "已跳过",
}

export function WorkflowFlowPreview({
  approvalMode,
  steps,
  liveSteps,
  defaultTasks,
  taskTypes,
  acceptorRoles,
  autoExecute,
  autoAccept,
  roleNameMap,
  reservedAt,
}: {
  approvalMode: "none" | "single" | "any" | "all"
  steps: WorkflowStepDefinition[]
  liveSteps?: WorkOrderApprovalStep[]
  defaultTasks?: WorkflowDefaultTask[]
  taskTypes?: WorkOrderTaskType[]
  acceptorRoles?: string[]
  autoExecute: boolean
  autoAccept: boolean
  roleNameMap?: Record<string, string>
  reservedAt?: string | null
}) {
  const effectiveSteps: Array<
    WorkflowStepDefinition & { live?: WorkOrderApprovalStep }
  > =
    liveSteps && liveSteps.length > 0
      ? liveSteps.map((ls) => ({
          step_order: ls.step_order,
          step_name: ls.step_name,
          mode: (ls.mode as "single" | "any" | "all") || "single",
          approver_roles: ls.approver_roles ?? [],
          live: ls,
        }))
      : approvalMode === "none"
        ? []
        : steps

  const waveMap = new Map<number, WorkflowDefaultTask[]>()
  for (const dt of defaultTasks ?? []) {
    const list = waveMap.get(dt.stage_order) ?? []
    list.push(dt)
    waveMap.set(dt.stage_order, list)
  }
  const sortedWaves = [...waveMap.entries()].sort(([a], [b]) => a - b)

  return (
    <div className="space-y-3 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2.5">
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <GitBranch className="size-4 text-primary" />
          流程拓扑预览
        </div>
        {approvalMode === "none" ? (
          <Badge variant="secondary" className="gap-1 text-xs">
            <Sparkles className="size-3" />
            免审批直通
          </Badge>
        ) : (
          <Badge variant="outline" className="text-xs">
            {effectiveSteps.length} 级审批
          </Badge>
        )}
      </div>

      {taskTypes && taskTypes.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-xs text-muted-foreground">允许任务类型白名单</div>
          <div className="flex flex-wrap gap-1.5">
            {taskTypes.map((tt) => (
              <Badge key={tt} variant="outline" className="text-[11px]">
                {workOrderKinds[tt] ?? tt}
              </Badge>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2">
        {/* Submit Node */}
        <div className="rounded-lg border bg-muted/30 p-3">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
            <span>1. 提交工单</span>
            <Badge variant="outline">草稿校验通过</Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {approvalMode === "none"
              ? "免审批模式：提交后校验拓扑并立即锁定资源预占。"
              : "提交后生成审批实例并通知当前节点审批人。"}
          </p>
        </div>

        <div className="flex justify-center text-muted-foreground">
          <ArrowDown className="size-4" />
        </div>

        {/* Approval Pipeline */}
        {approvalMode === "none" ? (
          <div className="rounded-lg border border-dashed border-primary/40 bg-primary/5 p-3 text-xs">
            <div className="font-medium text-foreground">跳过人工审批</div>
            <div className="mt-0.5 text-muted-foreground">
              直接完成资源预占并记录自动批准审计。
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {effectiveSteps.map((step, index) => {
              const live = step.live
              const isApproved = live?.state === "approved"
              const isRejected = live?.state === "rejected"
              const isSkipped = live?.state === "skipped"
              const isFirstStep = index === 0
              const satisfiedRoles = new Set(
                (live?.decisions ?? [])
                  .filter((d) => d.decision === "approved" && d.role_code)
                  .map((d) => d.role_code!),
              )

              return (
                <div key={`${step.step_order}-${index}`} className="space-y-2">
                  <div
                    className={cn(
                      "rounded-lg border p-3 text-xs transition-colors",
                      isApproved && "border-emerald-500/40 bg-emerald-500/5",
                      isRejected && "border-destructive/40 bg-destructive/5",
                      isSkipped && "opacity-60",
                      !live && "bg-background",
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5 font-medium text-foreground">
                        {isApproved ? (
                          <CheckCircle2 className="size-3.5 text-emerald-600" />
                        ) : isRejected ? (
                          <XCircle className="size-3.5 text-destructive" />
                        ) : (
                          <Clock className="size-3.5 text-muted-foreground" />
                        )}
                        <span>
                          节点 {step.step_order} · {step.step_name || "未命名步骤"}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge variant="secondary">
                          {modeLabelMap[step.mode] ?? step.mode}
                        </Badge>
                        {isFirstStep && (
                          <Badge
                            variant={reservedAt ? "default" : "outline"}
                            className="text-[11px]"
                          >
                            {reservedAt ? "已锁预占" : "第1步通过即预占"}
                          </Badge>
                        )}
                        {live && (
                          <Badge
                            variant={
                              isApproved
                                ? "default"
                                : isRejected
                                  ? "destructive"
                                  : "outline"
                            }
                          >
                            {stepStateLabel[live.state] ?? live.state}
                          </Badge>
                        )}
                      </div>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {step.approver_roles.length === 0 ? (
                        <span className="text-muted-foreground">
                          任意具备审批权限（work-orders:approve）的用户
                        </span>
                      ) : (
                        step.approver_roles.map((rc) => {
                          const done = satisfiedRoles.has(rc)
                          return (
                            <Badge
                              key={rc}
                              variant={done ? "default" : "outline"}
                              className="gap-1 font-normal"
                            >
                              <UserCheck className="size-3" />
                              {roleNameMap?.[rc] ? `${roleNameMap[rc]} (${rc})` : rc}
                            </Badge>
                          )
                        })
                      )}
                    </div>

                    {live?.decisions && live.decisions.length > 0 && (
                      <ul className="mt-2 space-y-1 border-t pt-2 text-[11px] text-muted-foreground">
                        {live.decisions.map((dec) => (
                          <li key={dec.id}>
                            {dec.actor_name || dec.actor_id}
                            {dec.role_code ? ` [${dec.role_code}]` : ""} ·{" "}
                            {dec.decision === "approved" ? "同意" : "驳回"}
                            {dec.comment ? `：${dec.comment}` : ""}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  {index < effectiveSteps.length - 1 && (
                    <div className="flex justify-center text-muted-foreground">
                      <ArrowDown className="size-3.5" />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        <div className="flex justify-center text-muted-foreground">
          <ArrowDown className="size-4" />
        </div>

        {/* Execution Node */}
        <div className="rounded-lg border bg-muted/30 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 font-medium text-foreground">
            <span className="flex items-center gap-1.5">
              <Play className="size-3.5 text-primary" />
              现场波次执行
            </span>
            <Badge variant={autoExecute ? "secondary" : "outline"}>
              {autoExecute ? "审批后自动开始" : "需人工点击开始执行"}
            </Badge>
          </div>
          {sortedWaves.length > 0 && (
            <div className="mt-2 space-y-1.5">
              <div className="text-muted-foreground">预置波次蓝图</div>
              {sortedWaves.map(([stage, list]) => (
                <div key={stage} className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline" className="font-mono text-[10px]">
                    Wave {stage}
                  </Badge>
                  {list.map((item, idx) => {
                    const plugin = taskPluginRegistry[item.task_type]
                    const execRoles = item.executor_roles ?? []
                    return (
                      <Badge key={idx} variant="secondary" className="text-[11px]">
                        {item.title || plugin?.label || item.task_type}
                        {execRoles.length > 0
                          ? `（${execRoles.map((r) => roleNameMap?.[r] ?? r).join("/")}）`
                          : ""}
                      </Badge>
                    )
                  })}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex justify-center text-muted-foreground">
          <ArrowDown className="size-4" />
        </div>

        {/* Acceptance Node */}
        <div className="rounded-lg border bg-muted/30 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 font-medium text-foreground">
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="size-3.5 text-primary" />
              验收并归档台账
            </span>
            <Badge variant={autoAccept ? "secondary" : "outline"}>
              {autoAccept ? "提交验收即自动归档" : "需验收员确认归档"}
            </Badge>
          </div>
          {!autoAccept && acceptorRoles && acceptorRoles.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1">
              <span className="text-muted-foreground">限定验收角色：</span>
              {acceptorRoles.map((rc) => (
                <Badge key={rc} variant="outline" className="text-[11px] font-normal">
                  {roleNameMap?.[rc] ? `${roleNameMap[rc]} (${rc})` : rc}
                </Badge>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
