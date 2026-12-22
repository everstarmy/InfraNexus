import { useId, useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { useStore } from "@tanstack/react-form"
import { AlertCircle } from "lucide-react"
import { z } from "zod"
import { FormField, useAppForm } from "@/components/form"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldContent, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { formatDateTime } from "@/lib/format"
import {
  mountsService,
  mountOutcomes,
  type MountOutcome,
  type WorkOrderCommand,
  type WorkOrderTask,
  type WorkOrderTaskType,
} from "@/services/work-orders"
import { mountLocalDateInput, mountUnitRange } from "./mount-planning"
import { mountQueries } from "./mount-query"

const UNASSIGNED_VALUE = "__unassigned__"

export type MountFormAction =
  | "approve"
  | "renew"
  | "reject"
  | "return"
  | "cancel"
  | "cancel-task"

const formLabels: Record<MountFormAction, string> = {
  approve: "批准并预占",
  renew: "延长预占有效期",
  reject: "驳回审批",
  return: "退回现场执行",
  cancel: "撤销工单",
  "cancel-task": "撤销子任务",
}

interface ActionFormValues {
  roleCode: string
  reason: string
}

export function MountActionDialog({
  action,
  taskTitle,
  currentExpiry,
  count,
  roleOptions,
  busy,
  errorMessage,
  onClose,
  onSubmit,
}: {
  action: MountFormAction
  taskTitle?: string
  currentExpiry?: string | null
  count: number
  roleOptions?: { code: string; label?: string }[]
  busy: boolean
  errorMessage: string
  onClose: () => void
  onSubmit: (input: WorkOrderCommand) => Promise<boolean>
}) {
  const inputId = useId()
  const roleSelectId = useId()
  const showRoleSelect = action === "approve" && Boolean(roleOptions && roleOptions.length > 0)
  const requireReason = action !== "approve" && action !== "renew"

  const schema = useMemo(
    () =>
      z.object({
        roleCode: z.string(),
        reason: requireReason
          ? z.string().trim().min(1, "请填写原因说明").max(1024, "原因说明不能超过 1024 个字符")
          : z.string().max(1024, "说明不能超过 1024 个字符"),
      }),
    [requireReason],
  )

  const defaultValues = useMemo<ActionFormValues>(
    () => ({
      roleCode: roleOptions?.[0]?.code ?? "",
      reason: "",
    }),
    [roleOptions],
  )

  const { form, formRef, submit } = useAppForm<ActionFormValues>({
    defaultValues,
    schema,
    resetKey: `${action}-${taskTitle ?? ""}`,
    onSubmit: async (values) => {
      const payload: WorkOrderCommand = {}
      if (values.reason.trim()) payload.reason = values.reason.trim()
      const effectiveRoleCode = values.roleCode || roleOptions?.[0]?.code || ""
      if (showRoleSelect && effectiveRoleCode) payload.role_code = effectiveRoleCode
      if (await onSubmit(payload)) {
        onClose()
      }
    },
  })

  const roleItems = useMemo(
    () =>
      (roleOptions ?? []).map((opt) => ({
        value: opt.code,
        label: opt.label ? `${opt.label} (${opt.code})` : opt.code,
      })),
    [roleOptions],
  )

  const description =
    action === "approve"
      ? `批准后将按工单中的 ${count} 个任务申请资源预占（默认保留 24 小时）。`
      : action === "renew"
        ? `当前预占有效期至 ${formatDateTime(currentExpiry)}，确认后将延长 24 小时。`
        : action === "cancel-task"
          ? `确认撤销任务「${taskTitle ?? ""}」？同设备下游波次任务将联动撤销，并释放该任务名下资源预占。`
          : action === "cancel"
            ? "若任务已触碰设备现场操作，需先登记 restored 恢复后再撤销。"
            : "请说明原因，系统将同步通知工单关联人员。"

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{formLabels[action]}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          ref={formRef}
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
          className="flex flex-col gap-4"
        >
          <FieldGroup>
            {showRoleSelect && roleItems.length > 0 && (
              <form.Field name="roleCode">
                {(field) => (
                  <FormField field={field} id={roleSelectId} label="代表审批角色" required>
                    {(props) => (
                      <Select
                        value={field.state.value || roleItems[0]?.value || ""}
                        items={roleItems}
                        disabled={busy}
                        onValueChange={(v) => field.handleChange(String(v ?? ""))}
                      >
                        <SelectTrigger
                          id={props.id}
                          aria-label="代表审批角色"
                          className="w-full"
                        >
                          <SelectValue placeholder="请选择审批角色" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {roleItems.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value}>
                                {opt.label}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    )}
                  </FormField>
                )}
              </form.Field>
            )}

            <form.Field name="reason">
              {(field) => (
                <FormField
                  field={field}
                  id={inputId}
                  label={requireReason ? "原因说明" : "审批说明（选填）"}
                  required={requireReason}
                >
                  {(props) => (
                    <Textarea
                      {...props}
                      rows={3}
                      maxLength={1024}
                      value={field.state.value}
                      disabled={busy}
                      placeholder={
                        requireReason ? "请填写具体原因" : "可补充审批意见或现场注意事项"
                      }
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                    />
                  )}
                </FormField>
              )}
            </form.Field>

            {errorMessage && (
              <Alert variant="destructive">
                <AlertCircle />
                <AlertDescription>{errorMessage}</AlertDescription>
              </Alert>
            )}
          </FieldGroup>

          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              variant={
                action === "cancel" || action === "cancel-task" || action === "reject"
                  ? "destructive"
                  : "default"
              }
              disabled={busy}
            >
              {busy && <Spinner data-icon="inline-start" />}
              {formLabels[action]}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export interface ExecutionTargetItem {
  correctionMode?: "return" | "return_or_transfer"
  subjectKey: string
  deviceId?: string | null
  title: string
  subtitle?: string
  rackPath?: string
  startUnit?: number | null
  heightU?: number
  needsNetwork?: boolean
  required?: boolean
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

interface ExecutionFormValues {
  outcome: MountOutcome
  at: string
  evidence: string
  verified: boolean
  network: boolean
}

export function MountExecutionDialog({
  taskId,
  taskType,
  outcomes,
  targets,
  busy,
  errorMessage,
  onClose,
  onSubmit,
}: {
  taskId: string
  taskType: WorkOrderTaskType
  outcomes: readonly MountOutcome[]
  targets: ExecutionTargetItem[]
  busy: boolean
  errorMessage: string
  onClose: () => void
  onSubmit: (input: WorkOrderCommand) => Promise<boolean>
}) {
  const groupId = useId()
  const [corrections, setCorrections] = useState<
    Record<string, { decision: string; rescan: string }>
  >({})
  function updateCorrection(key: string, field: "decision" | "rescan", value: string) {
    setCorrections((prev) => ({
      ...prev,
      [key]: { ...(prev[key] ?? { decision: "", rescan: "" }), [field]: value },
    }))
  }

  const missingCorrection = targets.some(target => target.correctionMode &&
    (!corrections[target.subjectKey]?.decision || !corrections[target.subjectKey]?.rescan.trim()))

  const defaultValues = useMemo<ExecutionFormValues>(
    () => ({
      outcome: outcomes[0],
      at: mountLocalDateInput(new Date()),
      evidence: "",
      verified: false,
      network: false,
    }),
    [outcomes],
  )

  const schema = useMemo(
    () =>
      z
        .object({
          outcome: mountOutcomeSchema,
          at: z
            .string()
            .refine((v) => Number.isFinite(new Date(v).getTime()), "请填写有效的现场时间"),
          evidence: z
            .string()
            .trim()
            .min(1, "请填写现场核验说明")
            .max(1024, "核验说明不能超过 1024 个字符"),
          verified: z.boolean().refine((v) => v, "请先勾选确认现场核对结果真实有效"),
          network: z.boolean(),
        })
        .superRefine((values, ctx) => {
          const hasAnyNet =
            targets.some((t) => t.needsNetwork) || values.outcome === "ips_released"
          const needsNetCheck =
            hasAnyNet &&
            values.outcome !== "restored" &&
            values.outcome !== "skipped" &&
            (taskType === "device.mount" ||
              taskType === "device.management_ip" ||
              values.outcome === "ips_released")
          if (needsNetCheck && !values.network) {
            ctx.addIssue({
              code: "custom",
              path: ["network"],
              message:
                values.outcome === "ips_released"
                  ? "请勾选确认已清理管理地址并可安全回收"
                  : "请勾选确认已完成规划 IP 网络连通性测试",
            })
          }
        }),
    [targets, taskType],
  )

  const { form, formRef, submit } = useAppForm<ExecutionFormValues>({
    defaultValues,
    schema,
    resetKey: `${taskId}-${targets.map((t) => t.subjectKey).join(",")}`,
    onSubmit: async (values) => {
      if (values.outcome === "completed" && missingCorrection) return
      const effective_at = new Date(values.at).toISOString()
      const ok = await onSubmit({
        facts: targets.map((target) => ({
          task_id: taskId,
          device_id: target.deviceId ?? null,
          subject_key: target.subjectKey,
          payload:
            target.correctionMode && values.outcome === "completed"
              ? corrections[target.subjectKey]
              : undefined,
          outcome: values.outcome,
          effective_at,
          evidence: values.evidence.trim(),
          network_verified: Boolean(
            target.needsNetwork && values.network && values.outcome !== "restored",
          ),
        })),
      })
      if (ok) onClose()
    },
  })

  const outcome = useStore(form.store, (s) => s.values.outcome)
  const hasAnyNetwork = targets.some((t) => t.needsNetwork) || outcome === "ips_released"
  const outcomeItems = useMemo(
    () => outcomes.map((opt) => ({ value: opt, label: mountOutcomes[opt] ?? opt })),
    [outcomes],
  )

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>登记现场执行结果</DialogTitle>
          <DialogDescription>
            {taskType === "cabling.change" ? "请核对现场标签。完成后立即登记实际插拔，失败可以重试，业务占用与释放在验收后生效。" : <>本次操作将覆盖所选 {targets.length} 项记录结果，未实施可登记为已恢复原状。</>}
          </DialogDescription>
        </DialogHeader>

        <details
          className="flex flex-col gap-2 rounded-lg border bg-surface/60 p-3 text-xs"
          open={targets.length === 1}
        >
          <summary className="cursor-pointer font-medium text-foreground">
            本次核验对象 · {targets.length} 项
          </summary>
          <ul className="mt-2 flex max-h-36 flex-col gap-1 overflow-y-auto">
            {targets.map((target) => (
              <li
                key={target.subjectKey}
                className="flex flex-wrap justify-between gap-x-2 break-words"
              >
                <span className="font-medium text-foreground">{target.title}</span>
                <span className="text-muted-foreground">
                  {target.rackPath && target.startUnit && target.heightU
                    ? `${target.rackPath} ${mountUnitRange(target.startUnit, target.heightU)}`
                    : target.subtitle ?? ""}
                </span>
              </li>
            ))}
          </ul>
        </details>

        <form
          ref={formRef}
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
          className="flex flex-col gap-4"
        >
          <FieldGroup>
            <form.Field name="outcome">
              {(field) => (
                <FormField field={field} id={`${groupId}-outcome`} label="执行结果" required>
                  {(props) => (
                    <Select
                      value={field.state.value}
                      items={outcomeItems}
                      disabled={busy}
                      onValueChange={(v) => {
                        if (v) field.handleChange(v as MountOutcome)
                      }}
                    >
                      <SelectTrigger id={props.id} aria-label="执行结果" className="w-full">
                        <SelectValue placeholder="请选择执行结果" />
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
                </FormField>
              )}
            </form.Field>

            <form.Field name="at">
              {(field) => (
                <FormField field={field} id={`${groupId}-at`} label="现场时间" required>
                  {(props) => (
                    <Input
                      {...props}
                      type="datetime-local"
                      step={1}
                      value={field.state.value}
                      disabled={busy}
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                    />
                  )}
                </FormField>
              )}
            </form.Field>

            {outcome === "completed" &&
              targets
                .filter((t) => t.correctionMode)
                .map((target) => (
                  <fieldset key={target.subjectKey} disabled={busy} className="grid gap-2 rounded-md border p-3">
                    <legend>{target.title}</legend>
                    <p className="text-sm text-muted-foreground">{target.subtitle}</p>
                    {[
                      ["return", "实物归还账面库位"],
                      ...(target.correctionMode === "return_or_transfer"
                        ? [["transfer", "按实盘库位调拨入账"]]
                        : []),
                    ].map(([value, label]) => (
                      <label key={value} className="flex items-center gap-2">
                        <input
                          type="radio"
                          name={target.subjectKey}
                          checked={corrections[target.subjectKey]?.decision === value}
                          onChange={() => updateCorrection(target.subjectKey, "decision", value)}
                        />
                        {label}
                      </label>
                    ))}
                    <label>
                      复扫硬盘序列号或内部编码
                      <Input
                        value={corrections[target.subjectKey]?.rescan ?? ""}
                        onChange={(e) =>
                          updateCorrection(target.subjectKey, "rescan", e.target.value)
                        }
                      />
                    </label>
                  </fieldset>
                ))}
            <form.Field name="evidence">
              {(field) => (
                <FormField field={field} id={`${groupId}-evidence`} label="现场核验说明" required>
                  {(props) => (
                    <Textarea
                      {...props}
                      rows={3}
                      maxLength={1024}
                      value={field.state.value}
                      disabled={busy}
                      placeholder="填写核对内容、网口与线缆情况、或跳过/恢复原因"
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                    />
                  )}
                </FormField>
              )}
            </form.Field>

            <form.Field name="verified">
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
                      id={`${groupId}-verified`}
                      checked={field.state.value}
                      aria-invalid={Boolean(errMsg) || undefined}
                      onCheckedChange={(v) => field.handleChange(Boolean(v))}
                    />
                    <FieldContent>
                      <FieldLabel
                        htmlFor={`${groupId}-verified`}
                        className="cursor-pointer text-xs font-normal"
                      >
                        {outcome === "restored"
                          ? "已确认相关设备/现场恢复至变更前状态或尚未动手实施。"
                          : "已逐项在现场完成核对并确认结果真实有效。"}
                      </FieldLabel>
                      {errMsg && <FieldError className="text-xs">{errMsg}</FieldError>}
                    </FieldContent>
                  </Field>
                )
              }}
            </form.Field>

            {hasAnyNetwork && (
              <form.Field name="network">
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
                        id={`${groupId}-network`}
                        checked={field.state.value}
                        aria-invalid={Boolean(errMsg) || undefined}
                        onCheckedChange={(v) => field.handleChange(Boolean(v))}
                      />
                      <FieldContent>
                        <FieldLabel
                          htmlFor={`${groupId}-network`}
                          className="cursor-pointer text-xs font-normal"
                        >
                          {outcome === "ips_released"
                            ? "已撤销现场管理地址配置并确认地址池可安全回收。"
                            : "已逐台测试规划 IP 网络连通性与端口可达性。"}
                        </FieldLabel>
                        {errMsg && <FieldError className="text-xs">{errMsg}</FieldError>}
                      </FieldContent>
                    </Field>
                  )
                }}
              </form.Field>
            )}

            {errorMessage && (
              <Alert variant="destructive">
                <AlertCircle />
                <AlertDescription>{errorMessage}</AlertDescription>
              </Alert>
            )}
          </FieldGroup>

          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              disabled={busy || (outcome === "completed" && missingCorrection)}
            >
              {busy && <Spinner data-icon="inline-start" />}
              保存现场结果
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

interface AssignFormValues {
  assigneeId: string
  reason: string
}

const assignFormSchema = z.object({
  assigneeId: z.string(),
  reason: z.string().max(1024, "派单备注不能超过 1024 个字符"),
})

export function TaskAssignDialog({
  mode,
  task,
  busy,
  errorMessage,
  onClose,
  onSubmit,
}: {
  mode: "batch" | "task"
  task?: WorkOrderTask
  busy: boolean
  errorMessage: string
  onClose: () => void
  onSubmit: (input: WorkOrderCommand) => Promise<boolean>
}) {
  const selectId = useId()
  const reasonId = useId()
  const roleFilter = task?.executor_roles?.length ? task.executor_roles.join(",") : undefined

  const executorsQuery = useQuery({
    queryKey: mountQueries.options("executors", roleFilter ?? "all"),
    queryFn: ({ signal }) =>
      mountsService.executors({ page: 1, page_size: 200, roles: roleFilter }, signal),
    staleTime: 60 * 1000,
  })
  const executors = useMemo(
    () => executorsQuery.data?.data.items ?? [],
    [executorsQuery.data],
  )

  const executorItems = useMemo(
    () => [
      { value: UNASSIGNED_VALUE, label: "释放回待认领池（不指定具体人）" },
      ...executors.map((u) => ({
        value: u.id,
        label: u.nickname ? `${u.nickname} (${u.username})` : u.username,
      })),
    ],
    [executors],
  )

  const defaultValues = useMemo<AssignFormValues>(
    () => ({
      assigneeId: task?.assignee_id ?? UNASSIGNED_VALUE,
      reason: "",
    }),
    [task?.assignee_id],
  )

  const { form, formRef, submit } = useAppForm<AssignFormValues>({
    defaultValues,
    schema: assignFormSchema,
    resetKey: `${mode}-${task?.id ?? "batch"}`,
    onSubmit: async (values) => {
      const trimmedReason = values.reason.trim()
      const payload: WorkOrderCommand = trimmedReason ? { reason: trimmedReason } : {}
      const resolvedId = values.assigneeId === UNASSIGNED_VALUE ? "" : values.assigneeId
      if (mode === "task" && task) {
        payload.assignments = [{ task_id: task.id, assignee_id: resolvedId || null }]
      } else if (resolvedId) {
        payload.assignee_id = resolvedId
      } else {
        payload.clear_assignee = true
      }
      if (await onSubmit(payload)) {
        onClose()
      }
    },
  })

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {mode === "batch" ? "整单快捷派单" : `指派 / 转派任务：${task?.title ?? ""}`}
          </DialogTitle>
          <DialogDescription>
            {mode === "batch"
              ? "将当前工单全部活跃子任务批量指派给同一位执行人，或统一清空回待认领池。"
              : "指定具体执行人后将锁定该任务仅由本人（或管理员）登记执行；清空后退回角色待认领池。"}
          </DialogDescription>
        </DialogHeader>
        <form
          ref={formRef}
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
          className="flex flex-col gap-4"
        >
          <FieldGroup>
            {task?.executor_roles && task.executor_roles.length > 0 && (
              <p className="text-xs text-muted-foreground">
                当前任务限定执行角色：{task.executor_roles.join(" / ")}
              </p>
            )}

            <form.Field name="assigneeId">
              {(field) => (
                <FormField field={field} id={selectId} label="执行人">
                  {(props) => (
                    <Select
                      value={field.state.value}
                      items={executorItems}
                      disabled={busy}
                      onValueChange={(v) => field.handleChange(String(v ?? UNASSIGNED_VALUE))}
                    >
                      <SelectTrigger id={props.id} aria-label="执行人" className="w-full">
                        <SelectValue placeholder="请选择执行人" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {executorItems.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>
                              {opt.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  )}
                </FormField>
              )}
            </form.Field>

            <form.Field name="reason">
              {(field) => (
                <FormField field={field} id={reasonId} label="派单备注（选填）">
                  {(props) => (
                    <Textarea
                      {...props}
                      rows={2}
                      maxLength={1024}
                      value={field.state.value}
                      disabled={busy}
                      placeholder="例如：由夜间现场班次负责实施"
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                    />
                  )}
                </FormField>
              )}
            </form.Field>

            {errorMessage && (
              <Alert variant="destructive">
                <AlertCircle />
                <AlertDescription>{errorMessage}</AlertDescription>
              </Alert>
            )}
          </FieldGroup>

          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Spinner data-icon="inline-start" />}
              确认派单
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
