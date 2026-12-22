import { CableWorkEditor } from "./cable-work-editor"
import type { CableWork } from "@/services/work-orders"
import { useEffect, useMemo, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { useStore } from "@tanstack/react-form"
import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Cable,
  CheckCircle2,
  ClipboardList,
  Cpu,
  Info,
  ListPlus,
  Plus,
  Repeat,
  Server,
  Sparkles,
  Trash2,
  X,
} from "lucide-react"
import { z } from "zod"
import { useConfirm } from "@/components/common/confirm-dialog"
import { FormField, useAppForm } from "@/components/form"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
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
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { getErrorMessage, getErrorStatus } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { cn } from "@/lib/utils"
import {
  mountOrderLimit,
  mountRoles,
  mountsService,
  type ConfigurationTaskPayload,
  type ExecutionMode,
  type ManualTaskPayload,
  type MountDeviceOption,
  type MountIssue,
  type MountOrder,
  type MountOrderDetail,
  type MountPlanItem,
  type OffboardTaskPayload,
  type WarrantyTaskPayload,
  type WorkflowTemplate,
  type WorkOrderCommand,
  type WorkOrderTaskInput,
  type WorkOrderTaskType,
} from "@/services/work-orders"
import { AddressPlanDialog, RackPlanDialog } from "./bulk-planning-dialogs"
import { DeviceNameplate, formatDeviceHeadline } from "./device-identity"
import { MountDevicePicker } from "./device-picker"
import { mountUnitRange } from "./mount-planning"
import { mountQueries, useMountCommand } from "./mount-query"
import {
  appendDevicesToTask,
  applyMountPlanItemsToTask,
  collectTaskDeviceIds,
  createBlankTask,
  orderedTaskTypes,
  sanitizeTaskPayloadUUIDs,
  taskCreatorGuides,
  taskPluginRegistry,
  taskToMountPlanItems,
} from "./task-registry"
import { DestinationField, WarrantyTermsEditor, WorkPartDialog } from "./work-plan-fields"

const UNASSIGNED_VALUE = "__unassigned__"

interface WorkOrderDraftFormValues {
  title: string
  workflow_template_id: string
  notes: string
  tasks: WorkOrderTaskInput[]
}

const draftTaskSchema = z.object({
  id: z.string().optional(),
  task_type: z.enum([
    "device.mount",
    "device.relocate",
    "device.management_ip",
    "device.configuration",
    "device.warranty",
    "device.offboard",
    "generic.manual",
    "cabling.change",
  ]),
  stage_order: z.number().int("波次须为整数").min(1, "波次最小为 1").max(20, "波次最大为 20"),
  sequence: z.number().int(),
  title: z.string().trim().min(1, "请填写子任务标题").max(256, "子任务标题不能超过 256 个字符"),
  execution_mode: z.enum(["manual", "auto"]).optional(),
  executor_roles: z.array(z.string()).optional(),
  assignee_id: z.string().nullable().optional(),
  payload: z.record(z.string(), z.unknown()),
})

const workOrderDraftSchema = z
  .object({
    title: z.string().trim().min(1, "请填写工单名称").max(256, "工单名称不能超过 256 个字符"),
    workflow_template_id: z.string(),
    notes: z.string().max(1024, "作业说明不能超过 1024 个字符"),
    tasks: z.array(draftTaskSchema).min(1, "请至少添加一个工单子任务"),
  })
  .superRefine((values, ctx) => {
    values.tasks.forEach((task, idx) => {
      if(task.task_type==="cabling.change"){
        const p=task.payload as CableWork
        if(!p.end_id || ((p.operation==="connect"||p.operation==="move")&&!p.target)||((p.operation==="activate"||p.operation==="release")&&!p.versions?.length)){
          ctx.addIssue({code:"custom",path:["tasks",idx,"title"],message:"请选好插头与目标端面或确认路径版本"})
        }
      }
      if (task.task_type === "generic.manual") {
        const p = task.payload as unknown as ManualTaskPayload
        const items = p?.items ?? []
        if (items.length === 0) {
          ctx.addIssue({
            code: "custom",
            path: ["tasks", idx, "title"],
            message: "人工检查任务至少需要 1 个检查项",
          })
        } else {
          items.forEach((it, itemIdx) => {
            if (!it.item_key?.trim() || !it.label?.trim()) {
              ctx.addIssue({
                code: "custom",
                path: ["tasks", idx, "title"],
                message: `第 ${itemIdx + 1} 条检查项的编码和内容不能为空`,
              })
            }
          })
        }
      }
    })
  })

function toEditableTasks(order?: MountOrderDetail): WorkOrderTaskInput[] {
  if (!order?.tasks?.length) return []
  return order.tasks
    .filter((t) => t.state !== "canceled")
    .map((t) => ({
      id: t.id,
      task_type: t.task_type,
      stage_order: t.stage_order,
      sequence: t.sequence,
      title: t.title,
      execution_mode:
        t.execution_mode ?? taskPluginRegistry[t.task_type].defaultExecutionMode,
      executor_roles: t.executor_roles ?? [],
      assignee_id: t.assignee_id ?? null,
      payload: t.payload,
    }))
}

function buildBlueprintTasks(wf: WorkflowTemplate): WorkOrderTaskInput[] {
  const defaults = wf.default_tasks ?? []
  return defaults.map((dt, idx) => {
    const blank = createBlankTask(dt.task_type, idx + 1, dt.stage_order || 1)
    const nextTitle = dt.title?.trim() ? dt.title.trim() : blank.title
    const executorRoles = dt.executor_roles ?? []
    const executionMode = dt.execution_mode ?? blank.execution_mode
    if (dt.task_type === "generic.manual" && (dt.instructions || dt.items?.length)) {
      const payload = blank.payload as unknown as ManualTaskPayload
      return {
        ...blank,
        title: nextTitle,
        execution_mode: executionMode,
        executor_roles: executorRoles,
        payload: {
          ...payload,
          ...(dt.instructions ? { instructions: dt.instructions } : {}),
          ...(dt.items?.length ? { items: dt.items } : {}),
        },
      }
    }
    return {
      ...blank,
      title: nextTitle,
      execution_mode: executionMode,
      executor_roles: executorRoles,
    }
  })
}

export function extractWorkOrderIssues(error: unknown): MountIssue[] {
  const details = (error as { response?: { data?: { data?: unknown } } })?.response?.data?.data
  return Array.isArray(details) ? (details as MountIssue[]) : []
}

export function MountDraftEditor({
  original,
  initialTasks,
  initialRepairDevice,
  initialDeviceContext,
  canSubmit,
  canChange = true,
  onSaved,
  onReload,
}: {
  original?: MountOrderDetail
  initialTasks?: WorkOrderTaskInput[]
  initialRepairDevice?: string
  initialDeviceContext?: Record<string, MountDeviceOption>
  canSubmit: boolean
  canChange?: boolean
  onSaved: (order: MountOrder, submit: boolean) => void
  onReload?: () => void
}) {
  const confirm = useConfirm()
  const command = useMountCommand()
  const stocktakeLinked = Boolean(original?.stocktake_id)
  const submitModeRef = useRef<"save" | "check" | "submit">("save")

  const workflowsQuery = useQuery({
    queryKey: mountQueries.workflows(),
    queryFn: ({ signal }) => mountsService.workflows(signal),
    staleTime: 60 * 1000,
  })
  const workflows = useMemo(() => workflowsQuery.data?.data ?? [], [workflowsQuery.data])

  const executorsQuery = useQuery({
    queryKey: mountQueries.options("executors", "all"),
    queryFn: ({ signal }) => mountsService.executors({ page: 1, page_size: 200 }, signal),
    staleTime: 60 * 1000,
  })
  const executors = useMemo(
    () => executorsQuery.data?.data.items ?? [],
    [executorsQuery.data],
  )

  const [batchAssigneeId, setBatchAssigneeId] = useState(UNASSIGNED_VALUE)
  const [deviceContext, setDeviceContext] = useState<Record<string, MountDeviceOption>>(() => ({
    ...(original?.device_context ?? {}),
    ...(initialDeviceContext ?? {}),
  }))
  const [rackPaths, setRackPaths] = useState<Record<string, string>>({})
  const [selectionByTask, setSelectionByTask] = useState<Record<number, Set<string>>>({})
  const [issues, setIssues] = useState<MountIssue[]>(() => original?.preview.issues ?? [])
  const [versionConflict, setVersionConflict] = useState(false)
  const [saved, setSaved] = useState<MountOrder | undefined>(original)

  const [pickerTaskIdx, setPickerTaskIdx] = useState<number | null>(null)
  const [rackTaskIdx, setRackTaskIdx] = useState<number | null>(null)
  const [ipTaskIdx, setIpTaskIdx] = useState<number | null>(null)
  const [partEdit, setPartEdit] = useState<{ taskIdx: number; deviceId: string; repair?: boolean } | null>(initialRepairDevice ? {taskIdx:0,deviceId:initialRepairDevice,repair:true}:null)

  const defaultValues = useMemo<WorkOrderDraftFormValues>(
    () => ({
      title: original?.title ?? "",
      workflow_template_id: original?.workflow_template_id ?? "",
      notes: original?.notes ?? "",
      tasks: original ? toEditableTasks(original) : (initialTasks ?? []),
    }),
    [original, initialTasks],
  )

  const { form, formRef, formError, submit } = useAppForm<WorkOrderDraftFormValues>({
    defaultValues,
    schema: workOrderDraftSchema,
    resetKey: original ? `${original.id}-${original.version}` : "new-work-order",
    fallbackErrorMessage: "工单保存失败",
    onSubmit: async (values) => {
      const mode = submitModeRef.current
      setIssues([])
      setVersionConflict(false)

      if (mode === "submit") {
        const confirmed = await confirm({
          title: "保存并提交审批",
          description: `工单「${values.title.trim()}」包含 ${values.tasks.length} 个子任务，提交后草稿将锁定并流转至确认人。`,
          confirmText: "提交审批",
        })
        if (!confirmed) return
      }

      const resolvedWorkflowId = values.workflow_template_id || workflows[0]?.id || undefined
      const body: WorkOrderCommand = {
        expected_version: saved?.version,
        workflow_template_id: resolvedWorkflowId,
        title: values.title.trim(),
        notes: values.notes.trim(),
        tasks: values.tasks.map((t, i) => ({
          ...t,
          sequence: i + 1,
          payload: sanitizeTaskPayloadUUIDs(t.payload) as Record<string, unknown>,
        })),
      }

      try {
        const next = saved
          ? await command.mutateAsync({ id: saved.id, action: "update", input: body })
          : await command.mutateAsync({ action: "create", input: body })
        setSaved(next)
        if (mode === "check") {
          const prevRes = await mountsService.preview(next.id)
          setIssues(prevRes.data.issues)
          if (prevRes.data.ready) notify.success("多任务工单计划校验通过")
          onSaved(next, false)
          return
        }
        if (mode === "submit") {
          const submitted = await command.mutateAsync({
            id: next.id,
            action: "submit",
            input: { expected_version: next.version },
          })
          notify.success("工单已提交审批")
          onSaved(submitted, true)
          return
        }
        notify.success("工单草稿已保存")
        onSaved(next, false)
      } catch (cause) {
        const parsed = extractWorkOrderIssues(cause)
        if (parsed.length) setIssues(parsed)
        setVersionConflict(getErrorStatus(cause) === 409 && !parsed.some((issue) => issue.code === "RENEWAL_IN_PROGRESS"))
        throw cause
      }
    },
  })

  const tasks = useStore(form.store, (s) => s.values.tasks)
  const conflictingDevices = new Set(
    issues.filter((issue) => issue.code === "RENEWAL_IN_PROGRESS").map((issue) => issue.device_id),
  )
  function removeConflictingRenewals() {
    const next = tasks.map((task) => {
      if (task.task_type !== "device.warranty") return task
      const payload = task.payload as unknown as WarrantyTaskPayload
      const items = payload.items.filter((item) => !conflictingDevices.has(item.device_id))
      return { ...task, payload: { ...task.payload, items } }
    })
    form.setFieldValue("tasks", next)
    setIssues([])
  }
  const titleValue = useStore(form.store, (s) => s.values.title)
  const workflowTemplateId = useStore(form.store, (s) => s.values.workflow_template_id)
  const submissionAttempts = useStore(form.store, (s) => s.submissionAttempts)
  const tasksMetaError = useStore(form.store, (s) => s.fieldMeta.tasks?.errors?.[0])

  const busy = command.isPending
  const activeWorkflowId = workflowTemplateId || workflows[0]?.id || ""
  const activeWorkflow = useMemo(
    () => workflows.find((w) => w.id === activeWorkflowId),
    [activeWorkflowId, workflows],
  )
  const autoAppliedRef = useRef(false)

  useEffect(() => {
    if (!workflowTemplateId && workflows[0]?.id) {
      form.setFieldValue("workflow_template_id", workflows[0].id)
    }
  }, [form, workflowTemplateId, workflows])

  useEffect(() => {
    if (autoAppliedRef.current) return
    if (original || (initialTasks && initialTasks.length > 0)) {
      autoAppliedRef.current = true
      return
    }
    if (!activeWorkflow) return
    autoAppliedRef.current = true
    if (tasks.length === 0 && (activeWorkflow.default_tasks?.length ?? 0) > 0) {
      form.setFieldValue("tasks", buildBlueprintTasks(activeWorkflow))
    }
  }, [activeWorkflow, form, initialTasks, original, tasks.length])

  async function applyBlueprint(wf: WorkflowTemplate, confirmReplace: boolean) {
    const defaults = wf.default_tasks ?? []
    if (defaults.length === 0) return
    if (confirmReplace && tasks.length > 0) {
      const ok = await confirm({
        title: "套用流程预设蓝图",
        description: `模板「${wf.name}」包含 ${defaults.length} 个预设子任务，是否替换当前草稿中的任务清单？`,
        confirmText: "套用蓝图",
      })
      if (!ok) return
    }
    form.setFieldValue("tasks", buildBlueprintTasks(wf))
    setIssues([])
  }

  async function handleWorkflowChange(nextId: string) {
    form.setFieldValue("workflow_template_id", nextId)
    autoAppliedRef.current = true
    const nextWf = workflows.find((w) => w.id === nextId)
    if (!stocktakeLinked && nextWf && (nextWf.default_tasks?.length ?? 0) > 0) {
      await applyBlueprint(nextWf, tasks.length > 0)
    }
  }

  function applyBatchAssignee(nextValue: string) {
    setBatchAssigneeId(nextValue)
    const nextAssigneeId = nextValue === UNASSIGNED_VALUE ? "" : nextValue
    if (!nextAssigneeId) {
      form.setFieldValue(
        "tasks",
        tasks.map((t) => ({ ...t, assignee_id: null })),
      )
      return
    }
    const chosen = executors.find((u) => u.id === nextAssigneeId)
    let skipped = 0
    const nextTasks = tasks.map((t) => {
      const reqRoles = t.executor_roles ?? []
      if (
        reqRoles.length > 0 &&
        chosen &&
        !chosen.roles.includes("admin") &&
        !reqRoles.some((r) => chosen.roles.includes(r))
      ) {
        skipped++
        return t
      }
      return { ...t, assignee_id: nextAssigneeId }
    })
    form.setFieldValue("tasks", nextTasks)
    if (skipped > 0) {
      notify.info(`已排除 ${skipped} 个与所选执行人角色不匹配的预设子任务`)
    }
  }

  const orderDevicePool = useMemo(() => {
    const seen = new Set<string>()
    const out: MountDeviceOption[] = []
    for (const task of tasks) {
      for (const did of collectTaskDeviceIds(task)) {
        if (!seen.has(did) && deviceContext[did]) {
          seen.add(did)
          out.push(deviceContext[did])
        }
      }
    }
    return out
  }, [deviceContext, tasks])

  function updateTask(idx: number, next: WorkOrderTaskInput) {
    form.setFieldValue(
      "tasks",
      tasks.map((t, i) => (i === idx ? next : t)),
    )
    setIssues([])
  }

  function addTask(type: WorkOrderTaskType) {
    form.setFieldValue("tasks", [...tasks, createBlankTask(type, tasks.length + 1)])
    setIssues([])
  }

  function moveTask(idx: number, delta: -1 | 1) {
    const target = idx + delta
    if (target < 0 || target >= tasks.length) return
    const next = [...tasks]
    ;[next[idx], next[target]] = [next[target], next[idx]]
    form.setFieldValue(
      "tasks",
      next.map((t, i) => ({ ...t, sequence: i + 1 })),
    )
  }

  async function removeTask(idx: number) {
    const t = tasks[idx]
    if (collectTaskDeviceIds(t).length > 0) {
      const ok = await confirm({
        title: "移除子任务",
        description: `确认移除任务「${t.title}」？`,
        confirmText: "移除",
        tone: "destructive",
      })
      if (!ok) return
    }
    form.setFieldValue(
      "tasks",
      tasks.filter((_, i) => i !== idx).map((item, i) => ({ ...item, sequence: i + 1 })),
    )
    setSelectionByTask({})
  }

  function toggleSelected(taskIdx: number, deviceId: string, checked: boolean) {
    setSelectionByTask((cur) => {
      const prev = new Set(cur[taskIdx] ?? [])
      if (checked) prev.add(deviceId)
      else prev.delete(deviceId)
      return { ...cur, [taskIdx]: prev }
    })
  }

  function toggleSelectAllTask(taskIdx: number, deviceIds: string[], checked: boolean) {
    setSelectionByTask((cur) => ({
      ...cur,
      [taskIdx]: checked ? new Set(deviceIds) : new Set(),
    }))
  }

  function removeAddress(taskIdx: number, deviceId: string, subnetId: string, address: string) {
    const task = tasks[taskIdx]
    const items = taskToMountPlanItems(task, deviceContext, rackPaths).map((item) =>
      item.device_id === deviceId
        ? {
            ...item,
            addresses: item.addresses.filter(
              (ip) => ip.subnet_id !== subnetId || ip.address !== address,
            ),
          }
        : item,
    )
    updateTask(taskIdx, applyMountPlanItemsToTask(task, items))
  }

  function triggerSubmit(mode: "save" | "check" | "submit") {
    submitModeRef.current = mode
    void submit()
  }

  const allowedTaskSet = useMemo(() => {
    if (!activeWorkflow?.task_types?.length) return null
    return new Set(activeWorkflow.task_types)
  }, [activeWorkflow])

  const availablePlugins = orderedTaskTypes.filter((tt) => {
    if (!canChange && taskPluginRegistry[tt].requiresChange) return false
    if (allowedTaskSet && !allowedTaskSet.has(tt)) return false
    return true
  })

  const workflowSelectItems = useMemo(
    () => workflows.map((wf) => ({ value: wf.id, label: wf.name })),
    [workflows],
  )

  const batchExecutorItems = useMemo(
    () => [
      { value: UNASSIGNED_VALUE, label: "待认领池（清空指派）" },
      ...executors.map((u) => ({
        value: u.id,
        label: u.nickname ? `${u.nickname} (${u.username})` : u.username,
      })),
    ],
    [executors],
  )

  const waveCount = useMemo(() => new Set(tasks.map((t) => t.stage_order)).size, [tasks])

  const unplannedRackCount = useMemo(() => {
    let count = 0
    for (const t of tasks) {
      if (t.task_type === "device.mount" || t.task_type === "device.relocate") {
        for (const item of taskToMountPlanItems(t, deviceContext, rackPaths)) {
          if (!item.rack_id || item.start_unit <= 0) count++
        }
      }
    }
    return count
  }, [deviceContext, rackPaths, tasks])

  const tasksErrorText =
    submissionAttempts > 0 && tasksMetaError
      ? typeof tasksMetaError === "string"
        ? tasksMetaError
        : (tasksMetaError as { message?: string }).message ?? ""
      : ""

  return (
    <>
    <form
      ref={formRef}
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        triggerSubmit("save")
      }}
      className="grid grid-cols-12 items-start gap-4 md:gap-6"
    >
      {/* 左侧主画布：添加作业类型 + 逐波次需求编排卡片 */}
      <div className="col-span-12 flex flex-col gap-4 xl:col-span-8">
        <Card size="sm">
          <CardHeader>
            <CardTitle>按任务类型编排作业</CardTitle>
            <CardDescription>
              {stocktakeLinked ? "检查项来自已复核的盘点差异。可调整任务波次并分配执行人。" : "同波次任务并行施工，跨波次按序推进；可先添加设备再批量排 U 位与管理 IP。"}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap items-center gap-2">
              {availablePlugins.map((tt) => {
                const plugin = taskPluginRegistry[tt]
                const Icon = plugin.icon
                return (
                  <Button
                    key={tt}
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy || stocktakeLinked || tasks.length >= mountOrderLimit}
                    onClick={() => addTask(tt)}
                  >
                    <Icon data-icon="inline-start" className="text-primary" />+ {plugin.label}
                  </Button>
                )
              })}
            </div>
            {tasksErrorText && (
              <FieldError className="mt-2 text-xs">{tasksErrorText}</FieldError>
            )}
          </CardContent>
        </Card>

        {tasks.length === 0 && (
          <Card>
            <CardContent>
              <Empty className="border">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <ClipboardList />
                  </EmptyMedia>
                  <EmptyTitle>尚未添加作业任务</EmptyTitle>
                  <EmptyDescription>
                    请点击上方「+ 设备上架」「+ 调整主机位置」等任务类型按钮开始编排本工单。
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </CardContent>
          </Card>
        )}

        {tasks.map((task, idx) => {
          const plugin = taskPluginRegistry[task.task_type]
          const Icon = plugin.icon
          const selected = selectionByTask[idx] ?? new Set<string>()
          const taskIssues = issues.filter((issue) =>
            issue.code === "RENEWAL_IN_PROGRESS"
              ? task.task_type === "device.warranty" && collectTaskDeviceIds(task).some((id) => id === issue.device_id)
              : !issue.task_id || issue.task_id === task.id,
          )
          const devIds = collectTaskDeviceIds(task)
          const reusableForTask = orderDevicePool.filter((d) => !devIds.includes(d.id))
          const planItems: MountPlanItem[] = plugin.supportsDeviceSelection
            ? taskToMountPlanItems(task, deviceContext, rackPaths)
            : []
          const allTaskDevicesSelected =
            planItems.length > 0 && planItems.every((it) => selected.has(it.device_id))

          const eligibleExecutors = executors.filter((u) => {
            const reqRoles = task.executor_roles ?? []
            if (reqRoles.length === 0 || u.roles.includes("admin")) return true
            return reqRoles.some((r) => u.roles.includes(r))
          })
          const taskExecutorItems = [
            { value: UNASSIGNED_VALUE, label: "待认领池（不指定）" },
            ...eligibleExecutors.map((u) => ({
              value: u.id,
              label: u.nickname ? `${u.nickname} (${u.username})` : u.username,
            })),
          ]
          const execMode = task.execution_mode ?? plugin.defaultExecutionMode

          return (
            <Card key={task.id ?? idx}>
              <CardHeader className="border-b max-sm:grid-cols-1!">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Badge variant="secondary">
                    <Icon data-icon="inline-start" />
                    {plugin.label}
                  </Badge>
                  <form.Field name={`tasks[${idx}].title` as const}>
                    {(field) => {
                      const err =
                        (field.state.meta.isTouched || submissionAttempts > 0) &&
                        field.state.meta.errors[0]
                      const errMsg =
                        typeof err === "string"
                          ? err
                          : (err as { message?: string } | undefined)?.message
                      return (
                        <div className="flex min-w-0 flex-1 flex-col gap-1 sm:min-w-48 sm:max-w-72">
                          <Input
                            aria-label={`任务 ${idx + 1} 标题`}
                            aria-invalid={Boolean(errMsg) || undefined}
                            maxLength={256}
                            value={task.title}
                            disabled={busy}
                            onChange={(e) => updateTask(idx, { ...task, title: e.target.value })}
                          />
                          {errMsg && <FieldError className="text-xs">{errMsg}</FieldError>}
                        </div>
                      )
                    }}
                  </form.Field>
                </div>
                <CardAction className="max-sm:col-start-1 max-sm:row-span-1 max-sm:row-start-auto max-sm:mt-1 max-sm:justify-self-end">
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={busy || idx === 0}
                      onClick={() => moveTask(idx, -1)}
                      aria-label={`上移任务 ${idx + 1}`}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={busy || idx === tasks.length - 1}
                      onClick={() => moveTask(idx, 1)}
                      aria-label={`下移任务 ${idx + 1}`}
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="text-destructive"
                      disabled={busy || stocktakeLinked || tasks.length <= 1}
                      onClick={() => void removeTask(idx)}
                    >
                      <Trash2 data-icon="inline-start" />
                      移除任务
                    </Button>
                  </div>
                </CardAction>
              </CardHeader>

              <CardContent className="flex flex-col gap-4">
                {/* 波次、执行方式与执行人配置条 */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-surface px-3 py-2.5">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex items-center gap-1.5">
                      <Label
                        htmlFor={`task-wave-${idx}`}
                        className="text-xs text-muted-foreground"
                      >
                        执行波次
                      </Label>
                      <Input
                        id={`task-wave-${idx}`}
                        type="number"
                        min={1}
                        max={20}
                        className="h-7 w-16 text-center font-mono tabular-nums"
                        aria-label={`任务 ${idx + 1} 波次`}
                        value={task.stage_order}
                        disabled={busy}
                        onChange={(e) =>
                          updateTask(idx, {
                            ...task,
                            stage_order: Math.max(1, Number(e.target.value) || 1),
                          })
                        }
                      />
                    </div>

                    <Separator orientation="vertical" className="hidden h-4 sm:block" />

                    {plugin.supportsAutoExecute ? (
                      <ToggleGroup
                        variant="outline"
                        size="sm"
                        spacing={0}
                        value={[execMode]}
                        aria-label={`任务 ${idx + 1} 执行方式`}
                        onValueChange={(nextVals) => {
                          const nextMode = nextVals[0] as ExecutionMode | undefined
                          if (!nextMode) return
                          updateTask(idx, {
                            ...task,
                            execution_mode: nextMode,
                            ...(nextMode === "auto" ? { assignee_id: null } : {}),
                          })
                        }}
                      >
                        <ToggleGroupItem value="auto" disabled={busy}>
                          系统自动执行
                        </ToggleGroupItem>
                        <ToggleGroupItem value="manual" disabled={busy}>
                          人工现场执行
                        </ToggleGroupItem>
                      </ToggleGroup>
                    ) : (
                      <Badge variant="outline">人工现场执行</Badge>
                    )}

                    {(task.executor_roles ?? []).length > 0 && (
                      <Badge variant="outline">
                        限定角色：{(task.executor_roles ?? []).join(" / ")}
                      </Badge>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {execMode === "auto" ? (
                      <Badge variant="secondary">批准后自动完成</Badge>
                    ) : (
                      executors.length > 0 && (
                        <Select
                          value={task.assignee_id ?? UNASSIGNED_VALUE}
                          items={taskExecutorItems}
                          disabled={busy}
                          onValueChange={(v) => {
                            const val = String(v ?? UNASSIGNED_VALUE)
                            updateTask(idx, {
                              ...task,
                              assignee_id: val === UNASSIGNED_VALUE ? null : val,
                            })
                          }}
                        >
                          <SelectTrigger
                            size="sm"
                            aria-label={`任务 ${idx + 1} 执行人`}
                            className="w-48 bg-background"
                          >
                            <SelectValue placeholder="待认领池（不指定）" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectGroup>
                              {taskExecutorItems.map((opt) => (
                                <SelectItem key={opt.value} value={opt.value}>
                                  {opt.label}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      )
                    )}
                  </div>
                </div>

                {/* 任务类型分步填写提示 */}
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Info className="size-3.5 shrink-0 text-primary" />
                  <span>{taskCreatorGuides[task.task_type]}</span>
                </div>

                {/* 任务级参数配置 */}
                {task.task_type === "device.warranty" && (
                  <div className="rounded-lg border bg-surface/60 p-3">
                    <WarrantyTermsEditor
                      value={(task.payload as unknown as WarrantyTaskPayload).warranty}
                      disabled={busy}
                      onChange={(warranty) =>
                        updateTask(idx, {
                          ...task,
                          payload: {
                            ...(task.payload as unknown as WarrantyTaskPayload),
                            warranty,
                          },
                        })
                      }
                    />
                  </div>
                )}

                {task.task_type === "device.offboard" && (
                  <DestinationField
                    label="下线退网回库库房 / 库位（必填）"
                    value={(task.payload as unknown as OffboardTaskPayload).destination}
                    disabled={busy}
                    onChange={(destination) =>
                      updateTask(idx, {
                        ...task,
                        payload: {
                          ...(task.payload as unknown as OffboardTaskPayload),
                          destination: destination ?? { warehouse_id: "", bin_id: null },
                        },
                      })
                    }
                  />
                )}

                {task.task_type === "device.configuration" &&
                  (task.payload as unknown as ConfigurationTaskPayload).items?.some((it) =>
                    it.parts.some((p) => p.operation === "remove" && p.repair?.disposition !== "vendor"),
                  ) && (
                    <DestinationField
                      label="拆下配件回库库房 / 库位（必填）"
                      value={(task.payload as unknown as ConfigurationTaskPayload).destination}
                      disabled={busy}
                      onChange={(destination) =>
                        updateTask(idx, {
                          ...task,
                          payload: {
                            ...(task.payload as unknown as ConfigurationTaskPayload),
                            destination,
                          },
                        })
                      }
                    />
                  )}

                {/* 设备清单与批量规划工具栏 */}
                {plugin.supportsDeviceSelection ? (
                  <div className="flex flex-col gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-muted-foreground">
                        设备清单 · {planItems.length} 台
                        {selected.size > 0 ? `（已选 ${selected.size} 台）` : ""}
                      </span>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {(task.task_type === "device.mount" ||
                          task.task_type === "device.relocate") && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy || !selected.size}
                            onClick={() => setRackTaskIdx(idx)}
                          >
                            <Server data-icon="inline-start" />
                            排 U 位
                          </Button>
                        )}
                        {(task.task_type === "device.mount" ||
                          task.task_type === "device.management_ip") && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy || !selected.size}
                            onClick={() => setIpTaskIdx(idx)}
                          >
                            <Cable data-icon="inline-start" />
                            分配 IP
                          </Button>
                        )}
                        {planItems.length > 0 && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy || !selected.size}
                            onClick={() => {
                              const remaining = planItems.filter(
                                (i) => !selected.has(i.device_id),
                              )
                              if (
                                task.task_type === "device.warranty" ||
                                task.task_type === "device.offboard"
                              ) {
                                updateTask(idx, {
                                  ...task,
                                  payload: {
                                    ...(task.payload as Record<string, unknown>),
                                    items: remaining.map((r) => ({ device_id: r.device_id })),
                                  },
                                })
                              } else if (task.task_type === "device.configuration") {
                                const cfg = task.payload as unknown as ConfigurationTaskPayload
                                updateTask(idx, {
                                  ...task,
                                  payload: {
                                    ...cfg,
                                    items: cfg.items.filter((i) => !selected.has(i.device_id)),
                                  },
                                })
                              } else {
                                updateTask(idx, applyMountPlanItemsToTask(task, remaining))
                              }
                              setSelectionByTask((cur) => ({ ...cur, [idx]: new Set() }))
                            }}
                          >
                            <Trash2 data-icon="inline-start" />
                            移出清单
                          </Button>
                        )}
                        {reusableForTask.length > 0 && (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={busy}
                            onClick={() =>
                              updateTask(idx, appendDevicesToTask(task, reusableForTask))
                            }
                          >
                            <Repeat data-icon="inline-start" />
                            复用本单设备（{reusableForTask.length}）
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          disabled={busy || planItems.length >= mountOrderLimit}
                          onClick={() => setPickerTaskIdx(idx)}
                        >
                          <ListPlus data-icon="inline-start" />
                          添加设备
                        </Button>
                      </div>
                    </div>

                    {planItems.length > 0 ? (
                      <div className="overflow-x-auto rounded-lg border">
                        <Table className="min-w-[640px] table-fixed">
                          <TableHeader>
                            <TableRow className="bg-muted/40 hover:bg-muted/40">
                              <TableHead className="w-10">
                                <Checkbox
                                  aria-label={`全选任务 ${idx + 1} 设备`}
                                  checked={allTaskDevicesSelected}
                                  onCheckedChange={(v) =>
                                    toggleSelectAllTask(
                                      idx,
                                      planItems.map((it) => it.device_id),
                                      Boolean(v),
                                    )
                                  }
                                />
                              </TableHead>
                              <TableHead className="w-[40%]">目标服务器（型号 / SN / 硬件）</TableHead>
                              <TableHead className="w-[24%]">当前位置</TableHead>
                              <TableHead>本次变更目标</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {planItems.map((item) => {
                              const checked = selected.has(item.device_id)
                              const cfgItem =
                                task.task_type === "device.configuration"
                                  ? (
                                      task.payload as unknown as ConfigurationTaskPayload
                                    ).items.find((c) => c.device_id === item.device_id)
                                  : undefined
                              const hasRackPlan = Boolean(item.rack_id && item.start_unit > 0)
                              const devObj = deviceContext[item.device_id] ?? {
                                id: item.device_id,
                                asset_code: item.asset_code,
                                serial_number: item.serial_number,
                                manufacturer_name: item.manufacturer_name,
                                model_name: item.model_name,
                                configuration_name: item.configuration_name,
                                height_u: item.height_u,
                                hardware: item.hardware,
                                lifecycle_state: "",
                                version: 1,
                              }

                              return (
                                <TableRow
                                  key={item.device_id}
                                  data-state={checked ? "selected" : undefined}
                                >
                                  <TableCell>
                                    <Checkbox
                                      checked={checked}
                                      aria-label={`选择设备 ${item.serial_number || item.asset_code}`}
                                      onCheckedChange={(v) =>
                                        toggleSelected(idx, item.device_id, Boolean(v))
                                      }
                                    />
                                  </TableCell>
                                  <TableCell className="whitespace-normal">
                                    <DeviceNameplate dev={devObj} compact showHardware />
                                  </TableCell>
                                  <TableCell className="text-xs text-muted-foreground whitespace-normal">
                                    {item.source_location || "库房待定位"}
                                  </TableCell>
                                  <TableCell className="whitespace-normal">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      {(task.task_type === "device.mount" ||
                                        task.task_type === "device.relocate") && (
                                        <div className="flex min-w-0 max-w-full flex-col items-start gap-0.5">
                                          <Badge
                                            variant={hasRackPlan ? "secondary" : "outline"}
                                            title={item.rack_path || undefined}
                                            className={cn(
                                              "h-auto max-w-full whitespace-normal break-words py-0.5 text-left font-mono",
                                              !hasRackPlan && "border-warning/50 text-warning",
                                            )}
                                          >
                                            {hasRackPlan ? (
                                              <>
                                                <ArrowRight data-icon="inline-start" />
                                                {(item.rack_path || "已选机柜").split(" / ").at(-1)}{" "}
                                                · {mountUnitRange(item.start_unit, item.height_u)}
                                              </>
                                            ) : (
                                              "待排 U 位"
                                            )}
                                          </Badge>
                                          {hasRackPlan && item.rack_path?.includes(" / ") && (
                                            <span className="max-w-full break-words text-[11px] text-muted-foreground">
                                              {item.rack_path.split(" / ").slice(0, -1).join(" / ")}
                                            </span>
                                          )}
                                        </div>
                                      )}

                                      {(task.task_type === "device.mount" ||
                                        task.task_type === "device.management_ip") && (
                                        <>
                                          {item.addresses.map((ip) => (
                                            <Badge
                                              key={`${ip.subnet_id}-${ip.address}`}
                                              variant="secondary"
                                              className="gap-1 font-mono"
                                            >
                                              {ip.address} ({mountRoles[ip.role] || ip.role})
                                              <button
                                                type="button"
                                                className="ml-0.5 hover:text-destructive"
                                                onClick={() =>
                                                  removeAddress(
                                                    idx,
                                                    item.device_id,
                                                    ip.subnet_id,
                                                    ip.address,
                                                  )
                                                }
                                                aria-label={`移除 IP ${ip.address}`}
                                              >
                                                <X className="size-3" />
                                              </button>
                                            </Badge>
                                          ))}
                                          {task.task_type === "device.management_ip" &&
                                            (item.current_ips ?? []).map((cip) => {
                                              const released = (
                                                item.release_address_ids ?? []
                                              ).includes(cip.address_id)
                                              const relId = `rel-${idx}-${item.device_id}-${cip.address_id}`
                                              return (
                                                <div
                                                  key={cip.address_id}
                                                  className="flex items-center gap-1.5 rounded-md border bg-background px-2 py-0.5 text-xs"
                                                >
                                                  <Checkbox
                                                    id={relId}
                                                    checked={released}
                                                    onCheckedChange={(v) => {
                                                      const nextItems = planItems.map((pi) => {
                                                        if (pi.device_id !== item.device_id)
                                                          return pi
                                                        const prevSet = new Set(
                                                          pi.release_address_ids ?? [],
                                                        )
                                                        if (v) prevSet.add(cip.address_id)
                                                        else prevSet.delete(cip.address_id)
                                                        return {
                                                          ...pi,
                                                          release_address_ids: [...prevSet],
                                                        }
                                                      })
                                                      updateTask(
                                                        idx,
                                                        applyMountPlanItemsToTask(task, nextItems),
                                                      )
                                                    }}
                                                  />
                                                  <Label
                                                    htmlFor={relId}
                                                    className="cursor-pointer font-mono text-xs"
                                                  >
                                                    释放 {cip.address}
                                                  </Label>
                                                </div>
                                              )
                                            })}
                                        </>
                                      )}

                                      {task.task_type === "device.configuration" && (() => {
                                        const parts = cfgItem?.parts ?? []
                                        const repair = parts.find(p => p.repair)?.repair
                                        const addCnt = parts.filter((p) => p.operation === "install").length + (repair?.source === "vendor" ? 1 : 0)
                                        const remCnt = parts.filter((p) => p.operation === "remove").length
                                        return (
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            {addCnt > 0 && (
                                              <Badge className="bg-success text-success-foreground font-mono">
                                                +{addCnt} 加装
                                              </Badge>
                                            )}
                                            {remCnt > 0 && (
                                              <Badge
                                                variant="outline"
                                                className="border-warning/60 text-warning font-mono"
                                              >
                                                -{remCnt} {repair?.disposition === "vendor" ? "交厂商" : repair ? "隔离留存" : "拆除回库"}
                                              </Badge>
                                            )}
                                            <Button
                                              type="button"
                                              size="xs"
                                              variant="outline"
                                              disabled={busy}
                                              onClick={() =>
                                                setPartEdit({
                                                  taskIdx: idx,
                                                  deviceId: item.device_id,
                                                })
                                              }
                                            >
                                              <Cpu data-icon="inline-start" />
                                              {parts.length > 0 ? "调整配件" : "选择配件变更"}
                                            </Button>
                                          </div>
                                        )
                                      })()}

                                      {task.task_type === "device.warranty" && (
                                        <Badge variant="outline" className="text-success">
                                          <CheckCircle2 data-icon="inline-start" />
                                          应用维保方案
                                        </Badge>
                                      )}

                                      {task.task_type === "device.offboard" && (
                                        <span className="text-xs text-muted-foreground">
                                          断电 → 释IP → 拆机 → 回库
                                        </span>
                                      )}
                                    </div>
                                  </TableCell>
                                </TableRow>
                              )
                            })}
                          </TableBody>
                        </Table>
                      </div>
                    ) : (
                      <Empty className="border py-6">
                        <EmptyHeader>
                          <EmptyMedia variant="icon">
                            <Server />
                          </EmptyMedia>
                          <EmptyTitle>尚未添加目标服务器</EmptyTitle>
                          <EmptyDescription>
                            按机柜、库房、安全域或设备型号 / 序列号 (SN) 快速查找并勾选设备。
                          </EmptyDescription>
                        </EmptyHeader>
                        <EmptyContent>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => setPickerTaskIdx(idx)}
                          >
                            <ListPlus data-icon="inline-start" />
                            查找并添加设备
                          </Button>
                        </EmptyContent>
                      </Empty>
                    )}
                  </div>
                ) : task.task_type==="cabling.change" ? (
                  <CableWorkEditor value={task.payload as CableWork} disabled={busy||stocktakeLinked} onChange={payload=>updateTask(idx,{...task,payload})}/>
                ) : (
                  <ManualChecklistEditor
                    payload={task.payload as unknown as ManualTaskPayload}
                    disabled={busy || stocktakeLinked}
                    onChange={(payload) =>
                      updateTask(idx, {
                        ...task,
                        payload: payload as unknown as Record<string, unknown>,
                      })
                    }
                  />
                )}

                {taskIssues.length > 0 && (
                  <Alert variant="destructive">
                    <AlertCircle />
                    <AlertTitle>计划校验提醒</AlertTitle>
                    <AlertDescription>
                      <ul className="list-disc pl-4">
                        {taskIssues.map((issue, i) => (
                          <li key={i}>{issue.message}</li>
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

      {/* 右侧固定栏：工单基础配置表单（TanStack Form + Zod）与提交操作 */}
      <div className="col-span-12 flex flex-col gap-4 xl:sticky xl:top-0 xl:col-span-4 xl:self-start">
        <Card>
          <CardHeader className="border-b">
            <CardTitle>工单基础信息</CardTitle>
            <CardDescription>配置审批策略、作业窗口及默认执行人。</CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <form.Field name="title">
                {(field) => (
                  <FormField field={field} id="mount-title" label="工单名称" required>
                    {(props) => (
                      <Input
                        {...props}
                        autoComplete="off"
                        maxLength={256}
                        value={field.state.value}
                        placeholder="例如：二期机房 R760 批量上架"
                        disabled={busy}
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                      />
                    )}
                  </FormField>
                )}
              </form.Field>

              <form.Field name="workflow_template_id">
                {(field) => (
                  <FormField
                    field={field}
                    id="mount-workflow"
                    label={
                      <span className="flex w-full items-center justify-between gap-2">
                        <span>审批流程模板</span>
                        {!stocktakeLinked && activeWorkflow && (activeWorkflow.default_tasks?.length ?? 0) > 0 && (
                          <Button
                            type="button"
                            variant="link"
                            size="xs"
                            className="h-auto p-0 text-xs"
                            disabled={busy}
                            onClick={() => void applyBlueprint(activeWorkflow, tasks.length > 0)}
                          >
                            <Sparkles data-icon="inline-start" />
                            套用模板蓝图
                          </Button>
                        )}
                      </span>
                    }
                    description={
                      activeWorkflow
                        ? `${
                            activeWorkflow.approval_mode === "none"
                              ? "免审批（提交即通过）"
                              : `多级审批（${activeWorkflow.approval_steps.length || 1} 步确认）`
                          }${
                            activeWorkflow.task_types?.length
                              ? ` · 限定 ${activeWorkflow.task_types.length} 类任务`
                              : ""
                          }`
                        : undefined
                    }
                  >
                    {(props) => (
                      <Select
                        value={activeWorkflowId}
                        items={workflowSelectItems}
                        disabled={busy || workflows.length === 0}
                        onValueChange={(v) => {
                          if (v) void handleWorkflowChange(String(v))
                        }}
                      >
                        <SelectTrigger
                          id={props.id}
                          aria-label="审批流程模板"
                          aria-invalid={props["aria-invalid"]}
                          aria-describedby={props["aria-describedby"]}
                          className="w-full"
                        >
                          <SelectValue placeholder="请选择审批流程模板" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {workflowSelectItems.map((wf) => (
                              <SelectItem key={wf.value} value={wf.value}>
                                {wf.label}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    )}
                  </FormField>
                )}
              </form.Field>

              <form.Field name="notes">
                {(field) => (
                  <FormField field={field} id="mount-notes" label="变更窗口与现场说明（选填）">
                    {(props) => (
                      <Textarea
                        {...props}
                        rows={3}
                        maxLength={1024}
                        value={field.state.value}
                        disabled={busy}
                        placeholder="填写变更时间窗、现场联系人或注意事项"
                        onBlur={field.handleBlur}
                        onChange={(e) => field.handleChange(e.target.value)}
                      />
                    )}
                  </FormField>
                )}
              </form.Field>

              {tasks.length > 0 && executors.length > 0 && (
                <Field>
                  <FieldLabel htmlFor="batch-assignee">整单快捷派给执行人</FieldLabel>
                  <Select
                    value={batchAssigneeId}
                    items={batchExecutorItems}
                    disabled={busy}
                    onValueChange={(v) => applyBatchAssignee(String(v ?? UNASSIGNED_VALUE))}
                  >
                    <SelectTrigger
                      id="batch-assignee"
                      aria-label="整单快捷派给执行人"
                      className="w-full"
                    >
                      <SelectValue placeholder="待认领池（清空指派）" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {batchExecutorItems.map((opt) => (
                          <SelectItem key={opt.value} value={opt.value}>
                            {opt.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
              )}
            </FieldGroup>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="border-b">
            <CardTitle>编排汇总</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <dl className="grid grid-cols-2 gap-3 text-xs">
              <div className="flex flex-col gap-0.5 rounded-lg bg-surface p-2.5">
                <dt className="text-muted-foreground">子任务 / 波次</dt>
                <dd className="font-mono text-base font-semibold text-foreground tabular-nums">
                  {tasks.length} 项 · {waveCount || 0} 波
                </dd>
              </div>
              <div className="flex flex-col gap-0.5 rounded-lg bg-surface p-2.5">
                <dt className="text-muted-foreground">涉及服务器</dt>
                <dd className="font-mono text-base font-semibold text-foreground tabular-nums">
                  {orderDevicePool.length} 台
                </dd>
              </div>
            </dl>

            {unplannedRackCount > 0 && (
              <Alert>
                <Info />
                <AlertDescription className="text-xs">
                  还有 <strong className="font-mono">{unplannedRackCount}</strong>{" "}
                  台设备尚未规划目标机柜 U 位；您仍可先保存草稿。
                </AlertDescription>
              </Alert>
            )}

            {formError && (
              <Alert variant="destructive">
                <AlertCircle />
                <AlertDescription className="flex flex-col gap-2 text-xs">
                  <span>{formError}</span>
                  {conflictingDevices.size > 0 && (
                    <Button type="button" size="xs" variant="outline" onClick={removeConflictingRenewals}>
                      移除已在办理的设备
                    </Button>
                  )}
                  {versionConflict && onReload && (
                    <Button type="button" size="xs" variant="outline" onClick={onReload}>
                      刷新服务器版本
                    </Button>
                  )}
                </AlertDescription>
              </Alert>
            )}
          </CardContent>
          <CardFooter className="flex flex-col gap-2">
            {canSubmit && (
              <Button
                type="button"
                className="w-full"
                disabled={busy}
                onClick={() => triggerSubmit("submit")}
              >
                {busy && submitModeRef.current === "submit" && (
                  <Spinner data-icon="inline-start" />
                )}
                保存并提交审批
              </Button>
            )}
            <div className="grid w-full grid-cols-2 gap-2">
              <Button
                type="submit"
                variant={saved ? "outline" : canSubmit ? "secondary" : "default"}
                disabled={busy}
              >
                {busy && submitModeRef.current === "save" && (
                  <Spinner data-icon="inline-start" />
                )}
                保存草稿
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => triggerSubmit("check")}
              >
                {busy && submitModeRef.current === "check" && (
                  <Spinner data-icon="inline-start" />
                )}
                保存并检查计划
              </Button>
            </div>
            {!titleValue.trim() && (
              <p className="text-center text-xs text-muted-foreground">
                点击保存或提交时将自动校验必填项
              </p>
            )}
          </CardFooter>
        </Card>
      </div>
    </form>

      {pickerTaskIdx !== null && tasks[pickerTaskIdx] && (
        <MountDevicePicker
          taskType={tasks[pickerTaskIdx].task_type}
          included={new Set(collectTaskDeviceIds(tasks[pickerTaskIdx]))}
          capacity={mountOrderLimit - collectTaskDeviceIds(tasks[pickerTaskIdx]).length}
          reusableDevices={orderDevicePool}
          onClose={() => setPickerTaskIdx(null)}
          onAdd={(devices) => {
            setDeviceContext((cur) => {
              const next = { ...cur }
              for (const d of devices) next[d.id] = d
              return next
            })
            updateTask(pickerTaskIdx, appendDevicesToTask(tasks[pickerTaskIdx], devices))
          }}
        />
      )}

      {rackTaskIdx !== null && tasks[rackTaskIdx] && (
        <RackPlanDialog
          selected={selectionByTask[rackTaskIdx] ?? new Set()}
          items={taskToMountPlanItems(tasks[rackTaskIdx], deviceContext, rackPaths)}
          allowSelfOverlap={tasks[rackTaskIdx].task_type === "device.relocate"}
          onApply={(updated) => {
            setRackPaths((cur) => {
              const next = { ...cur }
              for (const item of updated) {
                if (item.rack_id && item.rack_path) next[item.rack_id] = item.rack_path
              }
              return next
            })
            updateTask(rackTaskIdx, applyMountPlanItemsToTask(tasks[rackTaskIdx], updated))
            setRackTaskIdx(null)
          }}
          onClose={() => setRackTaskIdx(null)}
        />
      )}

      {ipTaskIdx !== null && tasks[ipTaskIdx] && (
        <AddressPlanDialog
          managementOnly={tasks[ipTaskIdx].task_type === "device.management_ip"}
          selected={selectionByTask[ipTaskIdx] ?? new Set()}
          items={taskToMountPlanItems(tasks[ipTaskIdx], deviceContext, rackPaths)}
          onApply={(updated) => {
            updateTask(ipTaskIdx, applyMountPlanItemsToTask(tasks[ipTaskIdx], updated))
            setIpTaskIdx(null)
          }}
          onClose={() => setIpTaskIdx(null)}
        />
      )}

      {partEdit && tasks[partEdit.taskIdx] && (
        <WorkPartDialog
          initialRepair={partEdit.repair}
          deviceId={partEdit.deviceId}
          deviceLabel={formatDeviceHeadline(deviceContext[partEdit.deviceId], partEdit.deviceId)}
          initialParts={
            (tasks[partEdit.taskIdx].payload as unknown as ConfigurationTaskPayload).items.find(
              (c) => c.device_id === partEdit.deviceId,
            )?.parts ?? []
          }
          otherParts={
            new Set(
              (tasks[partEdit.taskIdx].payload as unknown as ConfigurationTaskPayload).items
                .filter((c) => c.device_id !== partEdit.deviceId)
                .flatMap((c) => c.parts.map((p) => p.part_id)),
            )
          }
          destination={
            (tasks[partEdit.taskIdx].payload as unknown as ConfigurationTaskPayload).destination
          }
          onApply={(parts, nextDest) => {
            const cfg = tasks[partEdit.taskIdx].payload as unknown as ConfigurationTaskPayload
            const nextItems = cfg.items.map((c) =>
              c.device_id === partEdit.deviceId ? { ...c, parts } : c,
            )
            const stillHasRemove = nextItems.some((it) =>
              it.parts.some((p) => p.operation === "remove" && p.repair?.disposition !== "vendor"),
            )
            updateTask(partEdit.taskIdx, {
              ...tasks[partEdit.taskIdx],
              payload: {
                ...cfg,
                destination: stillHasRemove ? (nextDest ?? cfg.destination) : undefined,
                items: nextItems,
              },
            })
            setPartEdit(null)
          }}
          onClose={() => setPartEdit(null)}
        />
      )}
    </>
  )
}

function ManualChecklistEditor({
  payload,
  disabled,
  onChange,
}: {
  payload: ManualTaskPayload
  disabled: boolean
  onChange: (next: ManualTaskPayload) => void
}) {
  const items = payload.items ?? []
  return (
    <div className="flex flex-col gap-3">
      <Input
        placeholder="现场检查操作说明或风险提示（选填）"
        value={payload.instructions ?? ""}
        disabled={disabled}
        onChange={(e) => onChange({ ...payload, instructions: e.target.value })}
      />
      <div className="flex flex-col gap-2">
        {items.map((item, i) => {
          const reqId = `manual-req-${i}`
          return (
            <div
              key={i}
              className="grid grid-cols-12 items-center gap-2 rounded-lg border bg-surface/50 p-2 text-xs"
            >
              <Input
                className="col-span-12 h-7 bg-background font-mono sm:col-span-3"
                aria-label={`检查项编码 ${i + 1}`}
                placeholder="编码 (如 check_1)"
                value={item.item_key}
                disabled={disabled}
                onChange={(e) =>
                  onChange({
                    ...payload,
                    items: items.map((it, idx) =>
                      idx === i ? { ...it, item_key: e.target.value } : it,
                    ),
                  })
                }
              />
              <Input
                className="col-span-12 h-7 bg-background sm:col-span-6"
                aria-label={`检查项内容 ${i + 1}`}
                placeholder="需要执行人现场确认的具体内容"
                value={item.label}
                disabled={disabled}
                onChange={(e) =>
                  onChange({
                    ...payload,
                    items: items.map((it, idx) =>
                      idx === i ? { ...it, label: e.target.value } : it,
                    ),
                  })
                }
              />
              <div className="col-span-6 flex items-center gap-1.5 sm:col-span-2">
                <Checkbox
                  id={reqId}
                  checked={item.required}
                  disabled={disabled}
                  onCheckedChange={(v) =>
                    onChange({
                      ...payload,
                      items: items.map((it, idx) =>
                        idx === i ? { ...it, required: Boolean(v) } : it,
                      ),
                    })
                  }
                />
                <Label htmlFor={reqId} className="cursor-pointer text-xs">
                  必检项
                </Label>
              </div>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="col-span-6 sm:col-span-1"
                disabled={disabled || items.length <= 1}
                onClick={() =>
                  onChange({ ...payload, items: items.filter((_, idx) => idx !== i) })
                }
              >
                删除
              </Button>
            </div>
          )
        })}
        <div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled || items.length >= 64}
            onClick={() =>
              onChange({
                ...payload,
                items: [
                  ...items,
                  { item_key: `check_${items.length + 1}`, label: "", required: true },
                ],
              })
            }
          >
            <Plus data-icon="inline-start" />
            添加检查项
          </Button>
        </div>
      </div>
    </div>
  )
}
