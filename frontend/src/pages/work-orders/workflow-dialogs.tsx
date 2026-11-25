import { useId, useState, type FormEvent } from "react"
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
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Textarea } from "@/components/ui/textarea"
import { formatDateTime } from "@/lib/format"
import {
  mountOutcomes,
  type MountOutcome,
  type WorkOrderCommand,
  type WorkOrderTaskType,
} from "@/services/work-orders"
import { mountLocalDateInput, mountUnitRange } from "./mount-planning"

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

export function MountActionDialog({
  action,
  taskTitle,
  currentExpiry,
  count,
  busy,
  errorMessage,
  onClose,
  onSubmit,
}: {
  action: MountFormAction
  taskTitle?: string
  currentExpiry?: string | null
  count: number
  busy: boolean
  errorMessage: string
  onClose: () => void
  onSubmit: (input: WorkOrderCommand) => Promise<boolean>
}) {
  const inputId = useId()
  const [reason, setReason] = useState("")
  const requireReason = action !== "approve" && action !== "renew"
  const description =
    action === "approve"
      ? `批准后将按工单中的 ${count} 个任务申请资源预占（默认保留 24 小时）。`
      : action === "renew"
        ? `当前预占有效期至 ${formatDateTime(currentExpiry)}，确认后将延长 24 小时。`
        : action === "cancel-task"
          ? `确认撤销任务「${taskTitle ?? ""}」？同设备下游波次任务将联动撤销，并释放该任务名下资源预占。`
          : action === "cancel"
            ? "若任务已触碰设备现场操作，需先登记 restored 恢复后再撤销。"
            : "请说明原因，将通知工单关联人员。"

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (requireReason && !reason.trim()) return
    if (await onSubmit(reason.trim() ? { reason: reason.trim() } : {})) {
      onClose()
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{formLabels[action]}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void submit(event)} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor={inputId}>{requireReason ? "原因（必填）" : "审批说明（选填）"}</Label>
            <Textarea
              id={inputId}
              rows={3}
              required={requireReason}
              maxLength={1024}
              value={reason}
              disabled={busy}
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          {errorMessage && (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              variant={action === "cancel" || action === "cancel-task" || action === "reject" ? "destructive" : "default"}
              disabled={busy || (requireReason && !reason.trim())}
            >
              {formLabels[action]}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export interface ExecutionTargetItem {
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
  const [outcome, setOutcome] = useState<MountOutcome>(outcomes[0])
  const [at, setAt] = useState(() => mountLocalDateInput(new Date()))
  const [evidence, setEvidence] = useState("")
  const [verified, setVerified] = useState(false)
  const [network, setNetwork] = useState(false)
  const [error, setError] = useState("")

  const hasAnyNetwork = targets.some((t) => t.needsNetwork) || outcome === "ips_released"
  const requiresNetworkCheck =
    hasAnyNetwork &&
    outcome !== "restored" &&
    outcome !== "skipped" &&
    (taskType === "device.mount" ||
      taskType === "device.management_ip" ||
      outcome === "ips_released")

  const ready =
    Boolean(evidence.trim()) &&
    verified &&
    (!requiresNetworkCheck || network)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!ready) return
    const time = new Date(at)
    if (!Number.isFinite(time.getTime())) {
      setError("请填写有效的现场时间")
      return
    }
    const effective_at = time.toISOString()
    const ok = await onSubmit({
      facts: targets.map((target) => ({
        task_id: taskId,
        device_id: target.deviceId ?? null,
        subject_key: target.subjectKey,
        outcome,
        effective_at,
        evidence: evidence.trim(),
        network_verified: Boolean(target.needsNetwork && network && outcome !== "restored"),
      })),
    })
    if (ok) onClose()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>登记现场执行结果</DialogTitle>
          <DialogDescription>
            本次操作将覆盖所选 {targets.length} 项记录结果。如尚未完成或需撤回可登记 restored。
          </DialogDescription>
        </DialogHeader>
        <details className="space-y-2 rounded-lg border bg-muted/30 p-3" open={targets.length === 1}>
          <summary className="cursor-pointer font-medium">
            本次核验对象 · {targets.length} 项
          </summary>
          <ul className="max-h-36 space-y-1 overflow-y-auto text-xs">
            {targets.map((target) => (
              <li
                key={target.subjectKey}
                className="flex flex-wrap justify-between gap-x-2 break-words"
              >
                <span className="font-medium">{target.title}</span>
                <span className="text-muted-foreground">
                  {target.rackPath && target.startUnit && target.heightU
                    ? `${target.rackPath} ${mountUnitRange(target.startUnit, target.heightU)}`
                    : target.subtitle ?? ""}
                </span>
              </li>
            ))}
          </ul>
        </details>
        <form onSubmit={(event) => void submit(event)} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor={groupId + "-outcome"}>执行结果</Label>
            <NativeSelect
              id={groupId + "-outcome"}
              className="w-full"
              value={outcome}
              disabled={busy}
              onChange={(event) => setOutcome(event.target.value as MountOutcome)}
            >
              {outcomes.map((opt) => (
                <NativeSelectOption key={opt} value={opt}>
                  {mountOutcomes[opt] ?? opt}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={groupId + "-at"}>现场时间</Label>
            <Input
              id={groupId + "-at"}
              type="datetime-local"
              step={1}
              value={at}
              disabled={busy}
              onChange={(event) => setAt(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={groupId + "-evidence"}>现场核验说明（必填）</Label>
            <Textarea
              id={groupId + "-evidence"}
              rows={3}
              required
              maxLength={1024}
              value={evidence}
              disabled={busy}
              placeholder="填写核对内容、网口与线缆情况、或跳过/恢复原因"
              onChange={(event) => setEvidence(event.target.value)}
            />
          </div>
          <label className="flex items-start gap-2 text-xs">
            <Checkbox checked={verified} onCheckedChange={(v) => setVerified(Boolean(v))} />
            <span>
              {outcome === "restored"
                ? "已确认相关设备/现场恢复至变更前状态或尚未动手实施。"
                : "已逐项在现场完成核对并确认结果真实有效。"}
            </span>
          </label>
          {hasAnyNetwork && (
            <label className="flex items-start gap-2 text-xs">
              <Checkbox checked={network} onCheckedChange={(v) => setNetwork(Boolean(v))} />
              <span>
                {outcome === "ips_released"
                  ? "已撤销现场管理地址配置并确认地址池可安全回收。"
                  : "已逐台测试规划 IP 网络连通性与端口可达性。"}
              </span>
            </label>
          )}
          {(error || errorMessage) && (
            <p role="alert" className="text-sm text-destructive">
              {error || errorMessage}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={busy || !ready}>
              保存现场结果
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
