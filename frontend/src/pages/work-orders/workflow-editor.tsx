import { useEffect, useMemo, useState, type FormEvent } from "react"
import { useNavigate, useParams, useSearchParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Copy,
  Plus,
  Save,
  Trash2,
} from "lucide-react"
import { BuiltinBadge } from "@/components/common/badges"
import { PageHeader } from "@/components/common/page-header"
import { QueryErrorState } from "@/components/common/query-error-state"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { getErrorMessage } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import { optionsService } from "@/services/options"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import {
  mountsService,
  workOrderKinds,
  type ExecutionMode,
  type ManualChecklistItem,
  type WorkflowDefaultTask,
  type WorkflowStepDefinition,
  type WorkflowTemplate,
  type WorkflowTemplateCommand,
  type WorkOrderTaskType,
} from "@/services/work-orders"
import { useAuth } from "@/stores/auth-context"
import { mountQueries } from "./mount-query"
import { orderedTaskTypes, taskPluginRegistry } from "./task-registry"
import { WorkflowFlowPreview } from "./workflow-flow-preview"

interface WorkflowFormState {
  code: string
  name: string
  description: string
  taskTypes: WorkOrderTaskType[]
  approvalMode: "none" | "single" | "any" | "all"
  approvalSteps: WorkflowStepDefinition[]
  defaultTasks: WorkflowDefaultTask[]
  acceptorRoles: string[]
  autoExecute: boolean
  autoAccept: boolean
  isEnabled: boolean
}

function emptyWorkflowState(): WorkflowFormState {
  return {
    code: "",
    name: "",
    description: "",
    taskTypes: [...orderedTaskTypes],
    approvalMode: "single",
    approvalSteps: [
      {
        step_order: 1,
        step_name: "工单资源审批",
        mode: "single",
        approver_roles: [],
      },
    ],
    defaultTasks: [],
    acceptorRoles: [],
    autoExecute: true,
    autoAccept: false,
    isEnabled: true,
  }
}

function fromTemplate(wf: WorkflowTemplate, isClone: boolean): WorkflowFormState {
  return {
    code: isClone ? `${wf.code}-copy` : wf.code,
    name: isClone ? `${wf.name}（副本）` : wf.name,
    description: wf.description ?? "",
    taskTypes: wf.task_types?.length ? [...wf.task_types] : [...orderedTaskTypes],
    approvalMode: (wf.approval_mode as WorkflowFormState["approvalMode"]) || "single",
    approvalSteps: (wf.approval_steps ?? []).map((s, idx) => ({
      step_order: idx + 1,
      step_name: s.step_name,
      mode: s.mode || "single",
      approver_roles: [...(s.approver_roles ?? [])],
    })),
    defaultTasks: (wf.default_tasks ?? []).map((dt) => ({
      task_type: dt.task_type,
      stage_order: dt.stage_order || 1,
      title: dt.title ?? "",
      instructions: dt.instructions ?? "",
      items: (dt.items ?? []).map((it) => ({ ...it })),
      executor_roles: [...(dt.executor_roles ?? [])],
      execution_mode:
        dt.execution_mode ?? taskPluginRegistry[dt.task_type]?.defaultExecutionMode ?? "manual",
    })),
    acceptorRoles: [...(wf.acceptor_roles ?? [])],
    autoExecute: Boolean(wf.auto_execute),
    autoAccept: Boolean(wf.auto_accept),
    isEnabled: isClone ? true : Boolean(wf.is_enabled),
  }
}

export function WorkflowEditorPage() {
  const { id } = useParams<{ id?: string }>()
  const [searchParams] = useSearchParams()
  const cloneId = !id ? searchParams.get("clone") : null
  const sourceId = id ?? cloneId ?? ""
  const isEdit = Boolean(id)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = useAuth()
  const canManage = can("work-orders:workflow:manage")

  const templateQuery = useQuery({
    queryKey: mountQueries.workflowTemplate(sourceId),
    queryFn: ({ signal }) => mountsService.workflowTemplates.get(sourceId, signal),
    enabled: Boolean(sourceId),
  })

  const rolesQuery = useQuery({
    queryKey: queryKeys.roleOptions,
    queryFn: ({ signal }) => optionsService.roles(signal),
    staleTime: 60 * 1000,
  })

  const sourceTemplate = templateQuery.data?.data
  const roles = useMemo(
    () => (rolesQuery.data?.data ?? []).filter((r) => r.status === undefined || r.status === 1),
    [rolesQuery.data?.data],
  )
  const roleNameMap = useMemo(() => {
    const out: Record<string, string> = {}
    for (const r of roles) out[r.code] = r.name
    return out
  }, [roles])

  const [form, setForm] = useState<WorkflowFormState>(() => emptyWorkflowState())
  const [hydratedId, setHydratedId] = useState<string>("")
  const [error, setError] = useState("")

  useEffect(() => {
    if (!sourceTemplate) return
    const tag = `${sourceTemplate.id}:${cloneId ? "clone" : "edit"}`
    if (hydratedId === tag) return
    setForm(fromTemplate(sourceTemplate, Boolean(cloneId)))
    setHydratedId(tag)
  }, [sourceTemplate, cloneId, hydratedId])

  const readOnly = Boolean((isEdit && sourceTemplate?.is_builtin) || !canManage)

  const saveMut = useMutation({
    mutationFn: async (cmd: WorkflowTemplateCommand) => {
      const key = createIdempotencyKey()
      if (isEdit && id) {
        return (await mountsService.workflowTemplates.update(id, cmd, key)).data
      }
      return (await mountsService.workflowTemplates.create(cmd, key)).data
    },
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: mountQueries.all })
      notify.success(isEdit ? "流程模板已更新" : "流程模板已创建")
      navigate(`/work-orders/workflows/${saved.id}`, { replace: true })
    },
    onError: (cause) => setError(getErrorMessage(cause, "保存流程模板失败")),
  })

  if (sourceId && templateQuery.isPending) {
    return (
      <div className="flex min-h-64 items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner className="size-4 text-primary" />
        正在加载流程模板…
      </div>
    )
  }

  if (sourceId && templateQuery.isError) {
    return (
      <QueryErrorState
        error={templateQuery.error}
        label="加载流程模板失败"
        onRetry={() => void templateQuery.refetch()}
      />
    )
  }

  function toggleTaskType(tt: WorkOrderTaskType, checked: boolean) {
    setForm((cur) => {
      const nextTypes = checked
        ? [...new Set([...cur.taskTypes, tt])]
        : cur.taskTypes.filter((t) => t !== tt)
      return {
        ...cur,
        taskTypes: nextTypes,
        defaultTasks: cur.defaultTasks.filter((dt) => nextTypes.includes(dt.task_type)),
      }
    })
  }

  function addStep() {
    setForm((cur) => ({
      ...cur,
      approvalSteps: [
        ...cur.approvalSteps,
        {
          step_order: cur.approvalSteps.length + 1,
          step_name: `第 ${cur.approvalSteps.length + 1} 级审批`,
          mode: cur.approvalMode === "none" ? "single" : cur.approvalMode,
          approver_roles: [],
        },
      ],
    }))
  }

  function updateStep(index: number, patch: Partial<WorkflowStepDefinition>) {
    setForm((cur) => ({
      ...cur,
      approvalSteps: cur.approvalSteps.map((st, idx) =>
        idx === index ? { ...st, ...patch } : st,
      ),
    }))
  }

  function moveStep(index: number, delta: -1 | 1) {
    setForm((cur) => {
      const target = index + delta
      if (target < 0 || target >= cur.approvalSteps.length) return cur
      const next = [...cur.approvalSteps]
      ;[next[index], next[target]] = [next[target], next[index]]
      return {
        ...cur,
        approvalSteps: next.map((st, i) => ({ ...st, step_order: i + 1 })),
      }
    })
  }

  function removeStep(index: number) {
    setForm((cur) => ({
      ...cur,
      approvalSteps: cur.approvalSteps
        .filter((_, idx) => idx !== index)
        .map((st, i) => ({ ...st, step_order: i + 1 })),
    }))
  }

  function toggleStepRole(stepIdx: number, roleCode: string, checked: boolean) {
    const step = form.approvalSteps[stepIdx]
    const next = checked
      ? [...new Set([...step.approver_roles, roleCode])]
      : step.approver_roles.filter((r) => r !== roleCode)
    updateStep(stepIdx, { approver_roles: next })
  }

  function addDefaultTask() {
    const firstType = form.taskTypes[0] ?? "generic.manual"
    setForm((cur) => ({
      ...cur,
      defaultTasks: [
        ...cur.defaultTasks,
        {
          task_type: firstType,
          stage_order: cur.defaultTasks.length + 1,
          title: workOrderKinds[firstType] ?? firstType,
          instructions: "",
          items:
            firstType === "generic.manual"
              ? [{ item_key: "check_1", label: "确认前置作业无异常", required: true }]
              : [],
          executor_roles: [],
          execution_mode: taskPluginRegistry[firstType]?.defaultExecutionMode ?? "manual",
        },
      ],
    }))
  }

  function updateDefaultTask(index: number, patch: Partial<WorkflowDefaultTask>) {
    setForm((cur) => ({
      ...cur,
      defaultTasks: cur.defaultTasks.map((dt, idx) => {
        if (idx !== index) return dt
        const next = { ...dt, ...patch }
        if (patch.task_type && !patch.execution_mode) {
          next.execution_mode = taskPluginRegistry[patch.task_type]?.defaultExecutionMode ?? "manual"
        }
        if (
          patch.task_type === "generic.manual" &&
          (!next.items || next.items.length === 0)
        ) {
          next.items = [{ item_key: "check_1", label: "确认现场检查项", required: true }]
        }
        return next
      }),
    }))
  }

  function updateManualCheck(
    taskIdx: number,
    checkIdx: number,
    patch: Partial<ManualChecklistItem>,
  ) {
    const dt = form.defaultTasks[taskIdx]
    const items = (dt.items ?? []).map((it, idx) =>
      idx === checkIdx ? { ...it, ...patch } : it,
    )
    updateDefaultTask(taskIdx, { items })
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (readOnly) return
    setError("")
    const payload: WorkflowTemplateCommand = {
      expected_version: isEdit ? sourceTemplate?.version : undefined,
      code: isEdit ? undefined : form.code.trim(),
      name: form.name.trim(),
      description: form.description.trim(),
      task_types: form.taskTypes,
      approval_mode: form.approvalMode,
      approval_steps:
        form.approvalMode === "none"
          ? []
          : form.approvalSteps.map((s, i) => ({
              ...s,
              step_order: i + 1,
            })),
      default_tasks: form.defaultTasks,
      acceptor_roles: form.acceptorRoles,
      auto_execute: form.autoExecute,
      auto_accept: form.autoAccept,
      is_enabled: form.isEnabled,
    }
    await saveMut.mutateAsync(payload)
  }

  return (
    <div className="space-y-3">
      <PageHeader
        variant="card"
        title={
          isEdit
            ? sourceTemplate?.name || "流程模板详情"
            : cloneId
              ? "复制新建流程模板"
              : "新建工单流程模板"
        }
        badge={sourceTemplate?.is_builtin ? <BuiltinBadge /> : undefined}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => navigate("/work-orders/workflows")}
            >
              <ArrowLeft className="size-3.5" />
              返回模板列表
            </Button>
            {isEdit && sourceTemplate && canManage && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => navigate(`/work-orders/workflows/new?clone=${sourceTemplate.id}`)}
              >
                <Copy className="size-3.5" />
                复制新建
              </Button>
            )}
          </div>
        }
      />

      {isEdit && sourceTemplate?.is_builtin && (
        <Alert>
          <AlertDescription>
            内置标准流程模板受保护不可编辑或停用；如需定制多级审批或预置蓝图，请点击右上角「复制新建」。
          </AlertDescription>
        </Alert>
      )}

      <form onSubmit={(e) => void handleSubmit(e)} className="grid grid-cols-12 gap-6">
        <div className="col-span-12 space-y-6 xl:col-span-7">
          {/* Basic info */}
          <section className="space-y-4 rounded-lg border bg-card p-4">
            <h2 className="text-sm font-semibold text-foreground">基本信息与自动化策略</h2>
            <div className="grid grid-cols-12 gap-4">
              <div className="col-span-12 space-y-1.5 sm:col-span-6">
                <Label htmlFor="wf-code">模板编码</Label>
                <Input
                  id="wf-code"
                  required={!isEdit}
                  disabled={readOnly || isEdit}
                  placeholder="例如：cross-zone-two-stage"
                  value={form.code}
                  onChange={(e) => setForm((c) => ({ ...c, code: e.target.value }))}
                />
              </div>
              <div className="col-span-12 space-y-1.5 sm:col-span-6">
                <Label htmlFor="wf-name">模板名称</Label>
                <Input
                  id="wf-name"
                  required
                  disabled={readOnly}
                  placeholder="例如：跨区迁改双级会签流程"
                  value={form.name}
                  onChange={(e) => setForm((c) => ({ ...c, name: e.target.value }))}
                />
              </div>
              <div className="col-span-12 space-y-1.5">
                <Label htmlFor="wf-desc">流程说明</Label>
                <Textarea
                  id="wf-desc"
                  rows={2}
                  disabled={readOnly}
                  placeholder="说明适用变更场景、审批职责与SLA约定"
                  value={form.description}
                  onChange={(e) => setForm((c) => ({ ...c, description: e.target.value }))}
                />
              </div>
            </div>

            <div className="grid grid-cols-12 gap-4 border-t pt-3 text-xs">
              <div className="col-span-12 space-y-1.5 sm:col-span-4">
                <Label htmlFor="wf-mode">流程审批模式</Label>
                <Select
                  disabled={readOnly}
                  value={form.approvalMode}
                  items={{
                    none: "免审批（提交即预占）",
                    single: "单人签核 (Single)",
                    any: "多角色或签 (Any)",
                    all: "多角色会签 (All)",
                  }}
                  onValueChange={(next) => {
                    if (!next) return
                    const nextMode = next as WorkflowFormState["approvalMode"]
                    setForm((cur) => ({
                      ...cur,
                      approvalMode: nextMode,
                      approvalSteps:
                        nextMode === "none"
                          ? []
                          : cur.approvalSteps.length > 0
                            ? cur.approvalSteps
                            : [
                                {
                                  step_order: 1,
                                  step_name: "第 1 级审批",
                                  mode: nextMode,
                                  approver_roles: [],
                                },
                              ],
                    }))
                  }}
                >
                  <SelectTrigger id="wf-mode" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">免审批（提交即预占）</SelectItem>
                    <SelectItem value="single">单人签核 (Single)</SelectItem>
                    <SelectItem value="any">多角色或签 (Any)</SelectItem>
                    <SelectItem value="all">多角色会签 (All)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="col-span-6 flex items-center justify-between gap-2 rounded-md border px-3 py-2 sm:col-span-4">
                <Label htmlFor="wf-auto-execute" className="text-xs font-normal">
                  审批后自动开始执行
                </Label>
                <Switch
                  id="wf-auto-execute"
                  checked={form.autoExecute}
                  disabled={readOnly}
                  onCheckedChange={(v) => setForm((c) => ({ ...c, autoExecute: Boolean(v) }))}
                />
              </div>
              <div className="col-span-6 flex items-center justify-between gap-2 rounded-md border px-3 py-2 sm:col-span-4">
                <Label htmlFor="wf-auto-accept" className="text-xs font-normal">
                  提交验收即自动归档
                </Label>
                <Switch
                  id="wf-auto-accept"
                  checked={form.autoAccept}
                  disabled={readOnly}
                  onCheckedChange={(v) => setForm((c) => ({ ...c, autoAccept: Boolean(v) }))}
                />
              </div>
              {!form.autoAccept && roles.length > 0 && (
                <div className="col-span-12 space-y-1.5 border-t pt-2">
                  <div className="text-muted-foreground">
                    验收角色限制（选填，留空则任意验收权限成员可验收）
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {roles.map((role) => {
                      const checkId = `wf-acceptor-role-${role.code}`
                      return (
                        <div
                          key={role.id}
                          className="flex items-center gap-1.5 rounded border px-2 py-1"
                        >
                          <Checkbox
                            id={checkId}
                            checked={form.acceptorRoles.includes(role.code)}
                            disabled={readOnly}
                            aria-label={`验收角色 ${role.name}`}
                            onCheckedChange={(v) =>
                              setForm((cur) => ({
                                ...cur,
                                acceptorRoles: v
                                  ? [...new Set([...cur.acceptorRoles, role.code])]
                                  : cur.acceptorRoles.filter((c) => c !== role.code),
                              }))
                            }
                          />
                          <Label htmlFor={checkId} className="text-xs font-normal">
                            {role.name} ({role.code})
                          </Label>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Task types whitelist */}
          <section className="space-y-3 rounded-lg border bg-card p-4">
            <h2 className="text-sm font-semibold text-foreground">允许使用的任务类型白名单</h2>
            <div className="flex flex-wrap gap-2">
              {orderedTaskTypes.map((tt) => {
                const checked = form.taskTypes.includes(tt)
                const checkId = `wf-task-type-${tt}`
                return (
                  <div
                    key={tt}
                    className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs"
                  >
                    <Checkbox
                      id={checkId}
                      checked={checked}
                      disabled={readOnly}
                      onCheckedChange={(v) => toggleTaskType(tt, Boolean(v))}
                    />
                    <Label htmlFor={checkId} className="text-xs font-normal">
                      {workOrderKinds[tt]}
                    </Label>
                  </div>
                )
              })}
            </div>
          </section>

          {/* Approval pipeline steps */}
          {form.approvalMode !== "none" && (
            <section className="space-y-3 rounded-lg border bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-foreground">
                    审批步骤管道（第 1 步通过即预占资源）
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    支持 1 至 10 级串行步骤；每步可独立设置单签 / 或签 / 角色会签。
                  </p>
                </div>
                {!readOnly && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={form.approvalSteps.length >= 10}
                    onClick={addStep}
                  >
                    <Plus className="size-3.5" />
                    添加审批节点
                  </Button>
                )}
              </div>

              <div className="space-y-3">
                {form.approvalSteps.map((step, idx) => (
                  <div key={idx} className="space-y-2.5 rounded-md border p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline">第 {idx + 1} 级</Badge>
                        <Input
                          className="h-7 w-48"
                          aria-label={`审批步骤 ${idx + 1} 名称`}
                          disabled={readOnly}
                          value={step.step_name}
                          onChange={(e) => updateStep(idx, { step_name: e.target.value })}
                        />
                        <Select
                          disabled={readOnly}
                          value={step.mode}
                          items={{
                            single: "单签",
                            any: "或签",
                            all: "会签",
                          }}
                          onValueChange={(next) => {
                            if (!next) return
                            updateStep(idx, {
                              mode: next as WorkflowStepDefinition["mode"],
                            })
                          }}
                        >
                          <SelectTrigger
                            aria-label={`审批步骤 ${idx + 1} 模式`}
                            className="h-7 min-w-20"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="single">单签</SelectItem>
                            <SelectItem value="any">或签</SelectItem>
                            <SelectItem value="all">会签</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      {!readOnly && (
                        <div className="flex items-center gap-1">
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={idx === 0}
                            onClick={() => moveStep(idx, -1)}
                          >
                            <ArrowUp className="size-3.5" />
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={idx === form.approvalSteps.length - 1}
                            onClick={() => moveStep(idx, 1)}
                          >
                            <ArrowDown className="size-3.5" />
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            className="text-destructive"
                            disabled={form.approvalSteps.length <= 1}
                            onClick={() => removeStep(idx)}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <div className="text-muted-foreground">
                        指定审批角色{step.mode === "single" ? "（留空表示不限角色）" : "（必填）"}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {roles.map((role) => {
                          const roleCheckId = `wf-step-${idx}-role-${role.code}`
                          return (
                            <div
                              key={role.id}
                              className="flex items-center gap-1.5 rounded border px-2 py-1"
                            >
                              <Checkbox
                                id={roleCheckId}
                                checked={step.approver_roles.includes(role.code)}
                                disabled={readOnly}
                                aria-label={`步骤 ${idx + 1} 角色 ${role.name}`}
                                onCheckedChange={(v) =>
                                  toggleStepRole(idx, role.code, Boolean(v))
                                }
                              />
                              <Label htmlFor={roleCheckId} className="text-xs font-normal">
                                {role.name} ({role.code})
                              </Label>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Default preset task blueprint */}
          <section className="space-y-3 rounded-lg border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-foreground">
                  预置任务蓝图（选填）
                </h2>
                <p className="text-xs text-muted-foreground">
                  新建工单选中此模板时，将自动按预设波次与标题生成任务框架。
                </p>
              </div>
              {!readOnly && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={form.defaultTasks.length >= 20 || form.taskTypes.length === 0}
                  onClick={addDefaultTask}
                >
                  <Plus className="size-3.5" />
                  添加预置任务
                </Button>
              )}
            </div>

            {form.defaultTasks.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                未设置预置任务（用户在新建工单时自由选择白名单内的插件）。
              </p>
            ) : (
              <div className="space-y-3">
                {form.defaultTasks.map((dt, idx) => (
                  <div key={idx} className="space-y-2 rounded-md border p-3 text-xs">
                    <div className="grid grid-cols-12 items-center gap-2">
                      <Select
                        disabled={readOnly}
                        value={dt.task_type}
                        items={form.taskTypes.map((tt) => ({
                          value: tt,
                          label: workOrderKinds[tt],
                        }))}
                        onValueChange={(next) => {
                          if (!next) return
                          updateDefaultTask(idx, {
                            task_type: next as WorkOrderTaskType,
                          })
                        }}
                      >
                        <SelectTrigger
                          aria-label={`蓝图任务 ${idx + 1} 类型`}
                          className="col-span-12 w-full sm:col-span-4"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {form.taskTypes.map((tt) => (
                            <SelectItem key={tt} value={tt}>
                              {workOrderKinds[tt]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Input
                        type="number"
                        min={1}
                        max={20}
                        aria-label={`蓝图任务 ${idx + 1} 波次`}
                        className="col-span-4 sm:col-span-2"
                        disabled={readOnly}
                        value={dt.stage_order}
                        onChange={(e) =>
                          updateDefaultTask(idx, {
                            stage_order: Math.max(1, Number(e.target.value) || 1),
                          })
                        }
                      />
                      <Input
                        aria-label={`蓝图任务 ${idx + 1} 标题`}
                        className="col-span-8 sm:col-span-5"
                        placeholder="预设任务标题"
                        disabled={readOnly}
                        value={dt.title}
                        onChange={(e) => updateDefaultTask(idx, { title: e.target.value })}
                      />
                      {!readOnly && (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          className="col-span-12 text-destructive sm:col-span-1"
                          onClick={() =>
                            setForm((cur) => ({
                              ...cur,
                              defaultTasks: cur.defaultTasks.filter((_, i) => i !== idx),
                            }))
                          }
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      )}
                    </div>

                    {taskPluginRegistry[dt.task_type]?.supportsAutoExecute && (
                      <div className="flex items-center gap-2">
                        <span className="text-muted-foreground">默认执行方式</span>
                        <Select
                          disabled={readOnly}
                          value={
                            dt.execution_mode ??
                            taskPluginRegistry[dt.task_type]?.defaultExecutionMode ??
                            "auto"
                          }
                          items={{
                            auto: "系统自动执行",
                            manual: "人工现场执行",
                          }}
                          onValueChange={(next) => {
                            if (!next) return
                            updateDefaultTask(idx, {
                              execution_mode: next as ExecutionMode,
                            })
                          }}
                        >
                          <SelectTrigger
                            aria-label={`蓝图任务 ${idx + 1} 执行方式`}
                            className="h-7 w-36"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="auto">系统自动执行</SelectItem>
                            <SelectItem value="manual">人工现场执行</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                    {roles.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-muted-foreground">
                          默认执行角色池（选填，留空则具备执行权限均可认领/派单）
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {roles.map((role) => {
                            const execId = `wf-dt-${idx}-exec-${role.code}`
                            const selected = (dt.executor_roles ?? []).includes(role.code)
                            return (
                              <div
                                key={role.id}
                                className="flex items-center gap-1.5 rounded border px-2 py-0.5"
                              >
                                <Checkbox
                                  id={execId}
                                  checked={selected}
                                  disabled={readOnly}
                                  aria-label={`蓝图任务 ${idx + 1} 执行角色 ${role.name}`}
                                  onCheckedChange={(v) => {
                                    const current = dt.executor_roles ?? []
                                    const next = v
                                      ? [...new Set([...current, role.code])]
                                      : current.filter((c) => c !== role.code)
                                    updateDefaultTask(idx, { executor_roles: next })
                                  }}
                                />
                                <Label htmlFor={execId} className="text-xs font-normal">
                                  {role.name} ({role.code})
                                </Label>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    )}

                    {dt.task_type === "generic.manual" && (
                      <div className="space-y-2 rounded bg-muted/30 p-2">
                        <Input
                          placeholder="预设人工核验说明（选填）"
                          disabled={readOnly}
                          value={dt.instructions ?? ""}
                          onChange={(e) =>
                            updateDefaultTask(idx, { instructions: e.target.value })
                          }
                        />
                        {(dt.items ?? []).map((chk, chkIdx) => (
                          <div key={chkIdx} className="grid grid-cols-12 items-center gap-2">
                            <Input
                              className="col-span-12 h-7 sm:col-span-4"
                              placeholder="编码"
                              disabled={readOnly}
                              value={chk.item_key}
                              onChange={(e) =>
                                updateManualCheck(idx, chkIdx, { item_key: e.target.value })
                              }
                            />
                            <Input
                              className="col-span-12 h-7 sm:col-span-6"
                              placeholder="检查项描述"
                              disabled={readOnly}
                              value={chk.label}
                              onChange={(e) =>
                                updateManualCheck(idx, chkIdx, { label: e.target.value })
                              }
                            />
                            <div className="col-span-12 flex items-center gap-1 sm:col-span-2">
                              <Checkbox
                                id={`wf-dt-${idx}-chk-${chkIdx}`}
                                checked={chk.required}
                                disabled={readOnly}
                                onCheckedChange={(v) =>
                                  updateManualCheck(idx, chkIdx, { required: Boolean(v) })
                                }
                              />
                              <Label
                                htmlFor={`wf-dt-${idx}-chk-${chkIdx}`}
                                className="text-xs font-normal"
                              >
                                必检
                              </Label>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          {!readOnly && (
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={saveMut.isPending}>
                <Save className="size-4" />
                {isEdit ? "保存模板配置" : "创建流程模板"}
              </Button>
            </div>
          )}
        </div>

        <div className="col-span-12 xl:col-span-5">
          <div className="xl:sticky xl:top-4">
            <WorkflowFlowPreview
              approvalMode={form.approvalMode}
              steps={form.approvalSteps}
              defaultTasks={form.defaultTasks}
              taskTypes={form.taskTypes}
              acceptorRoles={form.acceptorRoles}
              autoExecute={form.autoExecute}
              autoAccept={form.autoAccept}
              roleNameMap={roleNameMap}
            />
          </div>
        </div>
      </form>
    </div>
  )
}

export default WorkflowEditorPage
