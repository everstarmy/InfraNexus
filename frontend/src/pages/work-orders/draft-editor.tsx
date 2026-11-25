import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  ArrowDown,
  ArrowUp,
  Cable,
  Cpu,
  ListPlus,
  Plus,
  Repeat,
  Server,
  Trash2,
  X,
} from "lucide-react"
import { useConfirm } from "@/components/common/confirm-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Textarea } from "@/components/ui/textarea"
import { getErrorMessage, getErrorStatus } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import {
  mountOrderLimit,
  mountsService,
  type ConfigurationTaskPayload,
  type ManagementIPTaskPayload,
  type ManualTaskPayload,
  type MountDeviceOption,
  type MountIssue,
  type MountOrder,
  type MountOrderDetail,
  type MountPlanItem,
  type OffboardTaskPayload,
  type WarrantyTaskPayload,
  type WorkOrderCommand,
  type WorkOrderTaskInput,
  type WorkOrderTaskType,
} from "@/services/work-orders"
import { AddressPlanDialog, RackPlanDialog } from "./bulk-planning-dialogs"
import { MountDevicePicker } from "./device-picker"
import { mountUnitRange } from "./mount-planning"
import { mountQueries, useMountCommand } from "./mount-query"
import {
  appendDevicesToTask,
  applyMountPlanItemsToTask,
  collectTaskDeviceIds,
  createBlankTask,
  orderedTaskTypes,
  taskPluginRegistry,
  taskToMountPlanItems,
} from "./task-registry"
import { DestinationField, WarrantyTermsEditor, WorkPartDialog } from "./work-plan-fields"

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
      payload: t.payload,
    }))
}

export function extractWorkOrderIssues(error: unknown): MountIssue[] {
  const details = (error as { response?: { data?: { data?: unknown } } })?.response?.data?.data
  return Array.isArray(details) ? (details as MountIssue[]) : []
}

export function MountDraftEditor({
  original,
  initialTasks,
  initialDeviceContext,
  canSubmit,
  canChange = true,
  onSaved,
  onReload,
}: {
  original?: MountOrderDetail
  initialTasks?: WorkOrderTaskInput[]
  initialDeviceContext?: Record<string, MountDeviceOption>
  canSubmit: boolean
  canChange?: boolean
  onSaved: (order: MountOrder, submit: boolean) => void
  onReload?: () => void
}) {
  const confirm = useConfirm()
  const command = useMountCommand()
  const workflowsQuery = useQuery({
    queryKey: mountQueries.workflows(),
    queryFn: ({ signal }) => mountsService.workflows(signal),
    staleTime: 60 * 1000,
  })
  const workflows = workflowsQuery.data?.data ?? []

  const [title, setTitle] = useState(original?.title ?? "")
  const [notes, setNotes] = useState(original?.notes ?? "")
  const [workflowTemplateId, setWorkflowTemplateId] = useState(
    original?.workflow_template_id ?? "",
  )
  const [tasks, setTasks] = useState<WorkOrderTaskInput[]>(() =>
    original ? toEditableTasks(original) : (initialTasks ?? []),
  )
  const [deviceContext, setDeviceContext] = useState<Record<string, MountDeviceOption>>(() => ({
    ...(original?.device_context ?? {}),
    ...(initialDeviceContext ?? {}),
  }))
  const [rackPaths, setRackPaths] = useState<Record<string, string>>({})
  const [selectionByTask, setSelectionByTask] = useState<Record<number, Set<string>>>({})
  const [issues, setIssues] = useState<MountIssue[]>(() => original?.preview.issues ?? [])
  const [error, setError] = useState("")
  const [versionConflict, setVersionConflict] = useState(false)
  const [saved, setSaved] = useState<MountOrder | undefined>(original)

  const [pickerTaskIdx, setPickerTaskIdx] = useState<number | null>(null)
  const [rackTaskIdx, setRackTaskIdx] = useState<number | null>(null)
  const [ipTaskIdx, setIpTaskIdx] = useState<number | null>(null)
  const [partEdit, setPartEdit] = useState<{ taskIdx: number; deviceId: string } | null>(null)

  const busy = command.isPending
  const activeWorkflowId = workflowTemplateId || workflows[0]?.id || undefined

  const orderOrderDevicePool = useMemo(() => {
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
    setTasks((cur) => cur.map((t, i) => (i === idx ? next : t)))
    setIssues([])
    setError("")
  }

  function addTask(type: WorkOrderTaskType) {
    setTasks((cur) => [...cur, createBlankTask(type, cur.length + 1)])
    setIssues([])
    setError("")
  }

  function moveTask(idx: number, delta: -1 | 1) {
    const target = idx + delta
    if (target < 0 || target >= tasks.length) return
    setTasks((cur) => {
      const next = [...cur]
      ;[next[idx], next[target]] = [next[target], next[idx]]
      return next.map((t, i) => ({ ...t, sequence: i + 1 }))
    })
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
    setTasks((cur) => cur.filter((_, i) => i !== idx))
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

  async function save(mode: "save" | "check" | "submit") {
    setError("")
    setIssues([])
    setVersionConflict(false)
    if (mode === "submit") {
      const confirmed = await confirm({
        title: "保存并提交审批",
        description: `工单「${title.trim()}」包含 ${tasks.length} 个子任务，提交后草稿内容将锁定并等待审批。`,
        confirmText: "提交审批",
      })
      if (!confirmed) return
    }
    const body: WorkOrderCommand = {
      expected_version: saved?.version,
      workflow_template_id: activeWorkflowId,
      title: title.trim(),
      notes: notes.trim(),
      tasks: tasks.map((t, i) => ({
        ...t,
        sequence: i + 1,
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
      setVersionConflict(getErrorStatus(cause) === 409)
      setError(getErrorMessage(cause, "工单保存失败"))
    }
  }

  const availablePlugins = orderedTaskTypes.filter(
    (tt) => canChange || !taskPluginRegistry[tt].requiresChange,
  )

  return (
    <section className="space-y-4">
      <div className="grid grid-cols-12 gap-4 rounded-lg border bg-card p-4">
        <div className="col-span-12 space-y-1.5 md:col-span-4">
          <Label htmlFor="mount-title">工单名称</Label>
          <Input
            id="mount-title"
            autoComplete="off"
            maxLength={256}
            value={title}
            placeholder="例如：核心区机柜迁移与管理网段切换"
            disabled={busy}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className="col-span-12 space-y-1.5 md:col-span-3">
          <Label htmlFor="mount-workflow">审批流程模板</Label>
          <NativeSelect
            id="mount-workflow"
            className="w-full"
            value={activeWorkflowId ?? ""}
            disabled={busy || workflows.length === 0}
            onChange={(e) => setWorkflowTemplateId(e.target.value)}
          >
            {workflows.map((wf) => (
              <NativeSelectOption key={wf.id} value={wf.id}>
                {wf.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="col-span-12 space-y-1.5 md:col-span-5">
          <Label htmlFor="mount-notes">作业说明（选填）</Label>
          <Textarea
            id="mount-notes"
            rows={2}
            maxLength={1024}
            value={notes}
            disabled={busy}
            placeholder="填写变更窗口、现场联系人或前置说明"
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/20 p-3">
        <span className="text-xs font-medium text-muted-foreground">添加工单子任务：</span>
        {availablePlugins.map((tt) => {
          const plugin = taskPluginRegistry[tt]
          const Icon = plugin.icon
          return (
            <Button
              key={tt}
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || tasks.length >= mountOrderLimit}
              onClick={() => addTask(tt)}
            >
              <Icon className="size-3.5" />+ {plugin.label}
            </Button>
          )
        })}
      </div>

      {tasks.length === 0 && (
        <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          请点击上方按钮添加至少一个工作任务（支持跨波次自由组合）。
        </div>
      )}

      <div className="space-y-4">
        {tasks.map((task, idx) => {
          const plugin = taskPluginRegistry[task.task_type]
          const Icon = plugin.icon
          const selected = selectionByTask[idx] ?? new Set<string>()
          const taskIssues = issues.filter((i) => !i.task_id || i.task_id === task.id)
          const devIds = collectTaskDeviceIds(task)
          const reusableForTask = orderOrderDevicePool.filter((d) => !devIds.includes(d.id))
          const planItems: MountPlanItem[] = plugin.supportsDeviceSelection
            ? taskToMountPlanItems(task, deviceContext, rackPaths)
            : []

          return (
            <div key={task.id ?? idx} className="space-y-3 rounded-lg border bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary" className="gap-1">
                    <Icon className="size-3.5" />
                    {plugin.label}
                  </Badge>
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    波次
                    <Input
                      type="number"
                      min={1}
                      max={20}
                      className="h-7 w-16"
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
                  </label>
                  <Input
                    className="h-8 w-56"
                    aria-label={`任务 ${idx + 1} 标题`}
                    maxLength={256}
                    value={task.title}
                    disabled={busy}
                    onChange={(e) => updateTask(idx, { ...task, title: e.target.value })}
                  />
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busy || idx === 0}
                    onClick={() => moveTask(idx, -1)}
                    aria-label={`上移任务 ${idx + 1}`}
                  >
                    <ArrowUp className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={busy || idx === tasks.length - 1}
                    onClick={() => moveTask(idx, 1)}
                    aria-label={`下移任务 ${idx + 1}`}
                  >
                    <ArrowDown className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="text-destructive"
                    disabled={busy || tasks.length <= 1}
                    onClick={() => void removeTask(idx)}
                  >
                    <Trash2 className="size-3.5" />
                    移除任务
                  </Button>
                </div>
              </div>

              {task.task_type === "device.warranty" && (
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
              )}

              {task.task_type === "device.offboard" && (
                <DestinationField
                  label="下线回库位置（必填）"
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
                  it.parts.some((p) => p.operation === "remove"),
                ) && (
                  <DestinationField
                    label="拆下配件回库位置（必填）"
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

              {plugin.supportsDeviceSelection ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      设备清单 · {planItems.length} 台
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {(task.task_type === "device.mount" ||
                        task.task_type === "device.relocate") && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy || !selected.size}
                          onClick={() => setRackTaskIdx(idx)}
                        >
                          <Server className="size-3.5" />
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
                          <Cable className="size-3.5" />
                          分配 IP
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy || !selected.size}
                        onClick={() => {
                          const remaining = planItems.filter((i) => !selected.has(i.device_id))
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
                        <Trash2 className="size-3.5" />
                        移出清单
                      </Button>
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
                          <Repeat className="size-3.5" />
                          复用本单设备（{reusableForTask.length}）
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy || planItems.length >= mountOrderLimit}
                        onClick={() => setPickerTaskIdx(idx)}
                      >
                        <ListPlus className="size-3.5" />
                        添加设备
                      </Button>
                    </div>
                  </div>

                  {planItems.length > 0 ? (
                    <div className="divide-y rounded-md border">
                      {planItems.map((item) => {
                        const checked = selected.has(item.device_id)
                        const cfgItem =
                          task.task_type === "device.configuration"
                            ? (task.payload as unknown as ConfigurationTaskPayload).items.find(
                                (c) => c.device_id === item.device_id,
                              )
                            : undefined
                        return (
                          <div
                            key={item.device_id}
                            className="grid grid-cols-12 items-center gap-2 p-2.5 text-xs"
                          >
                            <div className="col-span-12 flex items-center gap-2 sm:col-span-4">
                              <Checkbox
                                checked={checked}
                                aria-label={`选择设备 ${item.asset_code}`}
                                onCheckedChange={(v) =>
                                  toggleSelected(idx, item.device_id, Boolean(v))
                                }
                              />
                              <div className="min-w-0">
                                <div className="font-medium break-all">{item.asset_code}</div>
                                <div className="text-muted-foreground break-all">
                                  {item.serial_number} · {item.model_name}
                                </div>
                              </div>
                            </div>
                            <div className="col-span-12 text-muted-foreground sm:col-span-3">
                              {item.source_location || "—"}
                            </div>
                            <div className="col-span-12 flex flex-wrap items-center gap-1.5 sm:col-span-5">
                              {(task.task_type === "device.mount" ||
                                task.task_type === "device.relocate") && (
                                <Badge variant="outline">
                                  {item.rack_id && item.start_unit > 0
                                    ? `${item.rack_path || item.rack_id} · ${mountUnitRange(item.start_unit, item.height_u)}`
                                    : "未排 U 位"}
                                </Badge>
                              )}
                              {(task.task_type === "device.mount" ||
                                task.task_type === "device.management_ip") && (
                                <>
                                  {item.addresses.map((ip) => (
                                    <Badge
                                      key={`${ip.subnet_id}-${ip.address}`}
                                      variant="secondary"
                                      className="gap-1"
                                    >
                                      {ip.address} ({ip.role})
                                      <button
                                        type="button"
                                        className="ml-0.5 hover:text-destructive"
                                        onClick={() =>
                                          removeAddress(idx, item.device_id, ip.subnet_id, ip.address)
                                        }
                                        aria-label={`移除 IP ${ip.address}`}
                                      >
                                        <X className="size-3" />
                                      </button>
                                    </Badge>
                                  ))}
                                  {task.task_type === "device.management_ip" &&
                                    (item.current_ips ?? []).map((cip) => {
                                      const released = (item.release_address_ids ?? []).includes(
                                        cip.address_id,
                                      )
                                      return (
                                        <label
                                          key={cip.address_id}
                                          className="flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px]"
                                        >
                                          <Checkbox
                                            checked={released}
                                            onCheckedChange={(v) => {
                                              const nextItems = planItems.map((pi) => {
                                                if (pi.device_id !== item.device_id) return pi
                                                const prevSet = new Set(pi.release_address_ids ?? [])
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
                                          释放 {cip.address}
                                        </label>
                                      )
                                    })}
                                </>
                              )}
                              {task.task_type === "device.configuration" && (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() =>
                                    setPartEdit({ taskIdx: idx, deviceId: item.device_id })
                                  }
                                >
                                  <Cpu className="size-3" />
                                  组件 ({cfgItem?.parts.length ?? 0})
                                </Button>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">尚未添加目标服务器。</p>
                  )}
                </div>
              ) : (
                <ManualChecklistEditor
                  payload={task.payload as unknown as ManualTaskPayload}
                  disabled={busy}
                  onChange={(payload) =>
                    updateTask(idx, {
                      ...task,
                      payload: payload as unknown as Record<string, unknown>,
                    })
                  }
                />
              )}

              {taskIssues.length > 0 && (
                <ul className="space-y-1 rounded-md border border-destructive/40 bg-destructive/5 p-2.5 text-xs text-destructive">
                  {taskIssues.map((issue, i) => (
                    <li key={i}>{issue.message}</li>
                  ))}
                </ul>
              )}
            </div>
          )
        })}
      </div>

      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          {error}
          {versionConflict && onReload && (
            <Button size="sm" variant="outline" onClick={onReload}>
              刷新服务器版本
            </Button>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant={saved ? "outline" : "default"}
          disabled={busy || !title.trim() || tasks.length === 0}
          onClick={() => void save("save")}
        >
          保存草稿
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy || !title.trim() || tasks.length === 0}
          onClick={() => void save("check")}
        >
          保存并检查计划
        </Button>
        {canSubmit && (
          <Button
            type="button"
            disabled={busy || !title.trim() || tasks.length === 0}
            onClick={() => void save("submit")}
          >
            保存并提交审批
          </Button>
        )}
      </div>

      {pickerTaskIdx !== null && tasks[pickerTaskIdx] && (
        <MountDevicePicker
          taskType={tasks[pickerTaskIdx].task_type}
          included={new Set(collectTaskDeviceIds(tasks[pickerTaskIdx]))}
          capacity={mountOrderLimit - collectTaskDeviceIds(tasks[pickerTaskIdx]).length}
          reusableDevices={orderOrderDevicePool}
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
          deviceId={partEdit.deviceId}
          assetCode={deviceContext[partEdit.deviceId]?.asset_code ?? partEdit.deviceId}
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
          onApply={(parts) => {
            const cfg = tasks[partEdit.taskIdx].payload as unknown as ConfigurationTaskPayload
            updateTask(partEdit.taskIdx, {
              ...tasks[partEdit.taskIdx],
              payload: {
                ...cfg,
                items: cfg.items.map((c) =>
                  c.device_id === partEdit.deviceId ? { ...c, parts } : c,
                ),
              },
            })
            setPartEdit(null)
          }}
          onClose={() => setPartEdit(null)}
        />
      )}
    </section>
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
    <div className="space-y-3">
      <Input
        placeholder="作业指引或检查说明（选填）"
        value={payload.instructions ?? ""}
        disabled={disabled}
        onChange={(e) => onChange({ ...payload, instructions: e.target.value })}
      />
      <div className="space-y-2">
        {items.map((item, i) => (
          <div key={i} className="grid grid-cols-12 items-center gap-2 rounded-md border p-2 text-xs">
            <Input
              className="col-span-12 h-7 sm:col-span-3"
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
              className="col-span-12 h-7 sm:col-span-6"
              aria-label={`检查项内容 ${i + 1}`}
              placeholder="检查项内容描述"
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
            <label className="col-span-6 flex items-center gap-1.5 sm:col-span-2">
              <Checkbox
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
              必检
            </label>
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
        ))}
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
          <Plus className="size-3" />
          添加检查项
        </Button>
      </div>
    </div>
  )
}
