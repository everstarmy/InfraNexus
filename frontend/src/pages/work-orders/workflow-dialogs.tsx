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
import {
  executionOutcomes,
  mountOutcomes,
  type MountChange,
  type MountOutcome,
  type MountPlanItem,
  type WorkOrderKind,
} from "@/services/work-orders"
import { mountLocalDateInput, mountUnitRange } from "./mount-planning"

export type MountFormAction = "approve" | "renew" | "reject" | "return" | "cancel"

const formLabels = {
  approve: "批准并预占",
  renew: "延长预占有效期",
  reject: "驳回审批",
  return: "退回现场执行",
  cancel: "撤销工单",
}
const defaultOutcomes = executionOutcomes("mount")

export function MountActionDialog({
  action,
  kind = "mount",
  currentExpiry,
  count,
  busy,
  errorMessage,
  onClose,
  onSubmit,
}: {
  action: MountFormAction
  kind?: WorkOrderKind
  currentExpiry: string | null
  count: number
  busy: boolean
  errorMessage: string
  onClose: () => void
  onSubmit: (input: MountChange) => Promise<boolean>
}) {
  const groupId = useId()
  const [reason, setReason] = useState("")
  const isReservation = action === "approve" || action === "renew"
  const [expiry, setExpiry] = useState(() =>
    mountLocalDateInput(
      new Date(
        action === "renew" && currentExpiry
          ? Math.max(Date.now(), Date.parse(currentExpiry)) + 86400000
          : Date.now() + 72 * 3600000,
      ),
    ),
  )
  const [validityError, setValidityError] = useState("")
  async function submit(event: FormEvent) {
    event.preventDefault()
    const input: MountChange = { reason: reason.trim() }
    if (isReservation) {
      const value = new Date(expiry)
      if (!Number.isFinite(value.getTime()) || value.getTime() <= Date.now()) {
        setValidityError("有效期须晚于当前时间")
        return
      }
      input.reservation_expires_at = value.toISOString()
    } else if (!input.reason) {
      return
    }
    if (await onSubmit(input)) onClose()
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{formLabels[action]}</DialogTitle>
          <DialogDescription>
            {action === "approve"
              ? "审批通过后将锁定 " +
                count +
                " 台设备及" +
                (kind === "mount" ? "其计划机位和 IP。" : "本单计划资源。")
              : action === "renew"
                ? "延长未开始执行的预占，系统会重新核对设备和资源。"
                : action === "cancel"
                  ? "撤销会释放本单持有的预占，并保留操作记录。"
                  : "填写原因，供处理人查看。"}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void submit(event)} className="space-y-3">
          {isReservation && (
            <div className="space-y-1.5">
              <Label htmlFor={groupId + "-expiry"}>预占有效期（本地时间）</Label>
              <Input
                id={groupId + "-expiry"}
                type="datetime-local"
                step={1}
                required
                disabled={busy}
                value={expiry}
                onChange={(event) => {
                  setExpiry(event.target.value)
                  setValidityError("")
                }}
              />
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor={groupId + "-reason"}>{isReservation ? "说明（选填）" : "原因"}</Label>
            <Textarea
              id={groupId + "-reason"}
              value={reason}
              maxLength={1024}
              required={!isReservation}
              disabled={busy}
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          {(validityError || errorMessage) && (
            <p className="text-sm text-destructive" role="alert">
              {validityError || errorMessage}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" type="button" disabled={busy} onClick={onClose}>
              返回
            </Button>
            <Button
              type="submit"
              variant={action === "cancel" ? "destructive" : "default"}
              disabled={busy || (!isReservation && !reason.trim())}
            >
              {formLabels[action]}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function MountExecutionDialog({
  items,
  kind = "mount",
  outcomes = defaultOutcomes,
  busy,
  errorMessage,
  onClose,
  onSubmit,
}: {
  items: MountPlanItem[]
  kind?: WorkOrderKind
  outcomes?: readonly MountOutcome[]
  busy: boolean
  errorMessage: string
  onClose: () => void
  onSubmit: (input: MountChange) => Promise<boolean>
}) {
  const groupId = useId()
  const [outcome, setOutcome] = useState<MountOutcome>(outcomes[0])
  const [at, setAt] = useState(() => mountLocalDateInput(new Date()))
  const [evidence, setEvidence] = useState("")
  const [verified, setVerified] = useState(false)
  const [network, setNetwork] = useState(false)
  const [error, setError] = useState("")
  const mounting = kind === "mount"
  const needsNetwork = kind === "management_ip" || outcome === "ips_released"
  const hasIP = needsNetwork || (mounting && items.some((item) => item.addresses.length > 0))
  const verifyText =
    outcome === "installed"
      ? "已逐台核对实物、机柜和 U 位及现场线缆。"
      : outcome === "restored"
        ? mounting
          ? "已逐台确认设备复原至原库位或从未实施。"
          : "已逐台确认恢复了变更前的状态或从未实施。"
        : "已逐台核对本次办理结果。"
  const networkText =
    outcome === "ips_released"
      ? "已逐台撤销现场管理地址，确认可回收。"
      : outcome === "restored"
        ? "已逐台确认计划 IP 未配置或已撤回。"
        : "已逐台核对计划 IP、用途和端口。"
  const confirmsFieldWork = outcome !== "failed"
  const ready = evidence.trim() && (!confirmsFieldWork || (verified && (!hasIP || network)))

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!ready) return
    const time = new Date(at)
    if (!Number.isFinite(time.getTime()) || time.getTime() > Date.now()) {
      setError("请填写有效的现场时间")
      return
    }
    const effective_at = time.toISOString()
    if (
      await onSubmit({
        facts: items.map((item) => ({
          device_id: item.device_id,
          outcome,
          effective_at,
          evidence: evidence.trim(),
          network_verified:
            confirmsFieldWork && network && (needsNetwork || item.addresses.length > 0),
        })),
      })
    )
      onClose()
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>登记现场结果</DialogTitle>
          <DialogDescription>
            本批设备共用结果、现场时间和说明。不同结果可分次登记。
          </DialogDescription>
        </DialogHeader>
        <details className="space-y-2 rounded-lg border bg-muted/30 p-3" open={items.length === 1}>
          <summary className="cursor-pointer font-medium">本次设备 · {items.length} 台</summary>
          <ul className="max-h-36 space-y-1 overflow-y-auto text-xs">
            {items.map((item) => (
              <li
                key={item.device_id}
                className="flex flex-wrap justify-between gap-x-2 break-words"
              >
                <span className="font-medium">{item.asset_code}</span>
                <span className="text-muted-foreground">
                  {item.rack_path}{" "}
                  {item.start_unit > 0 && mountUnitRange(item.start_unit, item.height_u)}
                </span>
              </li>
            ))}
          </ul>
        </details>
        <form onSubmit={(event) => void submit(event)} className="space-y-3">
          {outcomes.length === 1 ? (
            <p className="text-sm font-medium">{mountOutcomes[outcome]}</p>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor={groupId + "-outcome"}>结果</Label>
              <NativeSelect
                id={groupId + "-outcome"}
                value={outcome}
                className="w-full"
                disabled={busy}
                onChange={(event) => {
                  setOutcome(event.target.value as MountOutcome)
                  setVerified(false)
                  setNetwork(false)
                }}
              >
                {outcomes.map((value) => (
                  <NativeSelectOption key={value} value={value}>
                    {mountOutcomes[value]}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor={groupId + "-at"}>现场时间（本地时间）</Label>
            <Input
              id={groupId + "-at"}
              value={at}
              type="datetime-local"
              step={1}
              required
              disabled={busy}
              onChange={(event) => {
                setAt(event.target.value)
                setError("")
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={groupId + "-evidence"}>现场说明或证据编号</Label>
            <Textarea
              id={groupId + "-evidence"}
              required
              maxLength={1024}
              value={evidence}
              disabled={busy}
              placeholder={
                mounting
                  ? "记录机位、供电、线缆核验或异常及复原情况"
                  : "记录本次核对结果、异常情况或操作依据"
              }
              onChange={(event) => setEvidence(event.target.value)}
            />
          </div>
          {confirmsFieldWork && (
            <>
              <Label className="items-start text-xs leading-5">
                <Checkbox
                  checked={verified}
                  onCheckedChange={(value) => setVerified(value === true)}
                  disabled={busy}
                />
                {verifyText}
              </Label>
              {hasIP && (
                <Label className="items-start text-xs leading-5">
                  <Checkbox
                    checked={network}
                    onCheckedChange={(value) => setNetwork(value === true)}
                    disabled={busy}
                  />
                  {networkText}
                </Label>
              )}
            </>
          )}
          {(error || errorMessage) && (
            <p role="alert" className="text-sm text-destructive">
              {error || errorMessage}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" type="button" disabled={busy} onClick={onClose}>
              返回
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
