import { useMemo, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Plus,
  Search,
  ShieldAlert,
  Wrench,
} from "lucide-react"
import { Link, useNavigate } from "react-router-dom"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { formatDateTime } from "@/lib/format"
import { notify } from "@/lib/notify"
import { queryKeys } from "@/lib/query-keys"
import { buildInitialWorkOrderTasks } from "@/pages/assets/server-work-actions"
import {
  assetsService,
  type EquipmentAlertHandling,
  type EquipmentAlertStatus,
  type EquipmentObservationAlert,
} from "@/services/assets"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import { useAuth } from "@/stores/auth-context"
import { AlertBreakdownChart } from "./equipment-charts"
import {
  alertSeverityMeta,
  alertStatusMeta,
  computeAlertStats,
  healthMeta,
  isAlertHandled,
  type Device,
} from "./equipment-data"

type AlertTarget =
  | {
      mode: "existing"
      fingerprint: string
      level: "critical" | "warning" | "info"
      subject: string
      message: string
      currentStatus: EquipmentAlertStatus
      currentNote: string
      currentWorkOrderId: string
    }
  | {
      mode: "manual"
    }

const statusOptions: [EquipmentAlertStatus, string][] = [
  ["open", "待处理"],
  ["acknowledged", "已确认"],
  ["in_progress", "处理中"],
  ["resolved", "已解决"],
  ["suppressed", "已静默"],
]

function AlertStatusBadge({ status }: { status?: EquipmentAlertStatus }) {
  const effective = status ?? "open"
  const meta = alertStatusMeta[effective]
  return (
    <span
      className={
        "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium " +
        meta.badgeClass
      }
    >
      {meta.label}
    </span>
  )
}

function AlertSeverityBadge({ level }: { level: "critical" | "warning" | "info" }) {
  const meta = alertSeverityMeta[level]
  return (
    <span
      className={
        "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium " +
        meta.badgeClass
      }
    >
      {meta.label}
    </span>
  )
}

function useHandleAlertMutation(deviceId: string, onDone?: () => void) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: {
      fingerprint?: string
      level?: "critical" | "warning" | "info"
      subject?: string
      message?: string
      status: EquipmentAlertStatus
      note: string
      work_order_id?: string | null
      key: string
    }) => {
      const { key, ...body } = input
      return assetsService.handleDeviceAlert(deviceId, body, key)
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.assetDevice(deviceId) }),
        client.invalidateQueries({ queryKey: queryKeys.assetDevicesAll }),
      ])
      notify.success("告警状态已更新")
      onDone?.()
    },
    onError: (err) => notify.apiError(err, "更新告警状态失败"),
  })
}

export function OperationsSummary({
  device,
  onOpenAlerts,
}: {
  device: Device
  onOpenAlerts?: () => void
}) {
  const { can } = useAuth()
  const canHandle = can("assets:devices:handle-alerts")
  const snapshot = device.observation
  const stats = computeAlertStats(device)
  const health = snapshot?.health ?? "unknown"
  const hMeta = healthMeta[health]
  const quickAck = useHandleAlertMutation(device.id)

  if (!snapshot && stats.unhandledCount === 0) {
    return (
      <section
        aria-label="运行概览"
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-2.5 shadow-xs"
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <Activity size={14} className="text-primary" />
            运行状态：
            <span aria-hidden="true" className={"size-2 rounded-full " + hMeta.dotClass} />
            <span>待接入采集</span>
          </span>
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <Bell size={14} />
            活动告警：—（待采集）
          </span>
        </div>
        {onOpenAlerts && (
          <Button type="button" size="xs" variant="outline" onClick={onOpenAlerts}>
            处理告警
          </Button>
        )}
      </section>
    )
  }

  return (
    <section aria-label="运行概览" className="grid grid-cols-12 gap-4">
      <div className="col-span-12 rounded-xl border bg-card p-4 shadow-xs md:col-span-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Activity size={16} className="text-primary" />
            运行状态
          </h2>
          <span
            className={
              "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium " +
              hMeta.badgeClass
            }
          >
            {snapshot ? "已采集" : "未采集"}
          </span>
        </div>
        <p className="mt-3 flex items-center gap-2 text-xl font-semibold tracking-tight">
          <span aria-hidden="true" className={"size-2.5 rounded-full " + hMeta.dotClass} />
          {snapshot ? hMeta.label : "状态未知"}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {snapshot
            ? snapshot.source + " · 最近采集 " + formatDateTime(snapshot.observed_at)
            : "尚未收到设备采集快照"}
        </p>
        {snapshot?.firmware && (
          <div className="mt-3 inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-1 text-[11px] font-mono">
            <span className="font-sans text-muted-foreground">固件版本</span>
            <span>{snapshot.firmware}</span>
          </div>
        )}
      </div>

      <div className="col-span-12 rounded-xl border bg-card p-4 shadow-xs md:col-span-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Bell size={16} className="text-primary" />
            活动告警
            {snapshot?.alerts && (
              <span className="text-muted-foreground">{stats.activeCount} 条</span>
            )}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {stats.activeCount > 0 && (
              <div className="flex items-center gap-1.5 text-[11px]">
                {stats.critical > 0 && (
                  <Badge variant="destructive" className="h-5 px-2 text-[11px]">
                    严重 {stats.critical}
                  </Badge>
                )}
                {stats.warning > 0 && (
                  <span className="rounded-full border border-warning/30 bg-warning-soft px-2 py-0.5 font-medium text-warning">
                    警告 {stats.warning}
                  </span>
                )}
                {stats.unhandledCount > 0 && (
                  <span className="rounded-full border bg-muted px-2 py-0.5 text-muted-foreground">
                    待处理 {stats.unhandledCount}
                  </span>
                )}
              </div>
            )}
            {onOpenAlerts && (
              <Button type="button" size="xs" variant="outline" onClick={onOpenAlerts}>
                处理告警
              </Button>
            )}
          </div>
        </div>

        {snapshot?.alerts?.length ? (
          <ul className="mt-3 divide-y">
            {stats.alerts.slice(0, 3).map((alert, i) => {
              const status = alert.handling?.status ?? "open"
              const fp = alert.fingerprint
              return (
                <li key={fp || i} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
                  <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
                    <AlertSeverityBadge level={alert.level} />
                    <AlertStatusBadge status={status} />
                    <span className="min-w-0 wrap-anywhere">
                      {alert.subject && <strong className="mr-2 font-medium">{alert.subject}</strong>}
                      {alert.message}
                    </span>
                  </div>
                  {canHandle && fp && status === "open" && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={quickAck.isPending}
                      onClick={() =>
                        quickAck.mutate({
                          fingerprint: fp,
                          status: "acknowledged",
                          note: "值班人员已快速确认",
                          key: createIdempotencyKey("alert-ack"),
                        })
                      }
                    >
                      确认
                    </Button>
                  )}
                </li>
              )
            })}
            {stats.alerts.length > 3 && onOpenAlerts && (
              <li className="pt-2 text-xs">
                <button
                  type="button"
                  className="text-primary hover:underline"
                  onClick={onOpenAlerts}
                >
                  查看全部 {stats.alerts.length} 条告警与处理记录
                </button>
              </li>
            )}
          </ul>
        ) : (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed bg-muted/20 px-3.5 py-3 text-sm text-muted-foreground">
            <span>{snapshot?.alerts ? "本次采集无活动告警" : "尚未采集告警"}</span>
            {stats.history.length > 0 && onOpenAlerts && (
              <button
                type="button"
                className="text-xs text-primary hover:underline"
                onClick={onOpenAlerts}
              >
                查看 {stats.history.length} 条历史处理记录
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

function AlertHistoryTrail({ history }: { history?: EquipmentAlertHandling["history"] }) {
  const [open, setOpen] = useState(false)
  if (!history?.length) return null
  return (
    <div className="mt-2 border-t pt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
      >
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        处理轨迹（{history.length} 次记录）
      </button>
      {open && (
        <ol className="mt-2 space-y-2 border-l border-border/80 pl-3 text-xs">
          {history
            .slice()
            .reverse()
            .map((entry, idx) => (
              <li key={idx} className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <AlertStatusBadge status={entry.status} />
                  <span className="font-medium">{entry.actor_name || "系统用户"}</span>
                  <span className="text-muted-foreground">{formatDateTime(entry.at)}</span>
                </div>
                {entry.note && <p className="text-muted-foreground">{entry.note}</p>}
              </li>
            ))}
        </ol>
      )}
    </div>
  )
}

export function AlertsWorkspace({ device }: { device: Device }) {
  const { can } = useAuth()
  const navigate = useNavigate()
  const canHandle = can("assets:devices:handle-alerts")
  const canCreateWorkOrder =
    can("work-orders:plan") &&
    can("work-orders:change") &&
    ["in_stock", "in_service"].includes(device.lifecycle_state)

  const [severityFilter, setSeverityFilter] = useState<"all" | "critical" | "warning" | "info">("all")
  const [statusFilter, setStatusFilter] = useState<"all" | "unhandled" | EquipmentAlertStatus>("all")
  const [search, setSearch] = useState("")
  const [dialogTarget, setDialogTarget] = useState<AlertTarget | null>(null)

  const [formLevel, setFormLevel] = useState<"critical" | "warning" | "info">("warning")
  const [formSubject, setFormSubject] = useState("")
  const [formMessage, setFormMessage] = useState("")
  const [formStatus, setFormStatus] = useState<EquipmentAlertStatus>("acknowledged")
  const [formNote, setFormNote] = useState("")
  const [formWorkOrderId, setFormWorkOrderId] = useState("")

  const stats = computeAlertStats(device)

  const handleMutation = useHandleAlertMutation(device.id, () => {
    setDialogTarget(null)
  })

  const filteredActive = useMemo(() => {
    const q = search.trim().toLowerCase()
    return stats.alerts.filter((a) => {
      if (severityFilter !== "all" && a.level !== severityFilter) return false
      const st = a.handling?.status ?? "open"
      if (statusFilter === "unhandled" && isAlertHandled(st)) return false
      if (statusFilter !== "all" && statusFilter !== "unhandled" && st !== statusFilter) return false
      if (q) {
        const hay = `${a.subject} ${a.message} ${a.code ?? ""} ${a.handling?.note ?? ""}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [stats.alerts, severityFilter, statusFilter, search])

  function openExistingDialog(alert: EquipmentObservationAlert) {
    if (!alert.fingerprint) return
    setFormStatus(alert.handling?.status ?? "acknowledged")
    setFormNote(alert.handling?.note ?? "")
    setFormWorkOrderId(alert.handling?.work_order_id ?? "")
    setDialogTarget({
      mode: "existing",
      fingerprint: alert.fingerprint,
      level: alert.level,
      subject: alert.subject,
      message: alert.message,
      currentStatus: alert.handling?.status ?? "open",
      currentNote: alert.handling?.note ?? "",
      currentWorkOrderId: alert.handling?.work_order_id ?? "",
    })
  }

  function openHistoryDialog(item: EquipmentAlertHandling) {
    setFormStatus(item.status)
    setFormNote(item.note)
    setFormWorkOrderId(item.work_order_id ?? "")
    setDialogTarget({
      mode: "existing",
      fingerprint: item.fingerprint,
      level: item.level,
      subject: item.subject,
      message: item.message,
      currentStatus: item.status,
      currentNote: item.note,
      currentWorkOrderId: item.work_order_id ?? "",
    })
  }

  function openManualDialog() {
    setFormLevel("warning")
    setFormSubject("")
    setFormMessage("")
    setFormStatus("in_progress")
    setFormNote("")
    setFormWorkOrderId("")
    setDialogTarget({ mode: "manual" })
  }

  function submitDialog() {
    if (!dialogTarget) return
    const trimmedWorkOrder = formWorkOrderId.trim()
    if (dialogTarget.mode === "existing") {
      handleMutation.mutate({
        fingerprint: dialogTarget.fingerprint,
        status: formStatus,
        note: formNote.trim(),
        work_order_id: trimmedWorkOrder || null,
        key: createIdempotencyKey("alert-handle"),
      })
    } else {
      handleMutation.mutate({
        level: formLevel,
        subject: formSubject.trim(),
        message: formMessage.trim(),
        status: formStatus,
        note: formNote.trim(),
        work_order_id: trimmedWorkOrder || null,
        key: createIdempotencyKey("alert-manual"),
      })
    }
  }

  function dispatchRepairOrder(subject: string, message: string) {
    navigate("/work-orders/new?task_type=device.configuration", {
      state: {
        ...buildInitialWorkOrderTasks([device], "device.configuration"),
        repairDevice: device.id,
        alertContext: `${subject ? subject + "：" : ""}${message}`,
      },
    })
  }

  return (
    <div className="w-full min-w-0 space-y-4">
      {/* KPI Ribbon */}
      <div className="grid grid-cols-12 gap-4">
        <div className="col-span-6 rounded-xl border bg-card p-4 sm:col-span-3">
          <p className="text-xs text-muted-foreground">活动告警总计</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums">{device.observation?.alerts ? stats.activeCount : "—"}</p>
        </div>
        <div className="col-span-6 rounded-xl border bg-card p-4 sm:col-span-3">
          <p className="text-xs text-muted-foreground">待处理 / 跟进中</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-warning">
            {stats.unhandledCount}
          </p>
        </div>
        <div className="col-span-6 rounded-xl border bg-card p-4 sm:col-span-3">
          <p className="text-xs text-muted-foreground">严重故障级</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-destructive">
            {device.observation?.alerts ? stats.critical : "—"}
          </p>
        </div>
        <div className="col-span-6 rounded-xl border bg-card p-4 sm:col-span-3">
          <p className="text-xs text-muted-foreground">已解决 / 历史记录</p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-success">
            {stats.alerts.filter((a) => isAlertHandled(a.handling?.status)).length +
              stats.history.length}
          </p>
        </div>
      </div>

      <AlertBreakdownChart device={device} />

      {/* Filter & Actions Bar */}
      <section className="rounded-xl border bg-card p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <ShieldAlert size={17} className="text-primary" />
              当前实例告警处置台
            </h2>
            <p className="text-xs text-muted-foreground">
              {device.observation
                ? `采集来源 ${device.observation.source} · 快照时间 ${formatDateTime(device.observation.observed_at)}`
                : "尚未接入自动采集快照，可手工登记巡检发现的硬件异常并跟踪闭环"}
            </p>
          </div>
          {canHandle && (
            <Button type="button" size="sm" onClick={openManualDialog}>
              <Plus className="mr-1.5 size-4" />
              手工登记告警
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-52 flex-1 sm:max-w-72">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索部件、告警内容或处理备注"
              className="pl-8"
            />
          </div>
          <Select
            items={{
              all: "全部级别",
              critical: "严重",
              warning: "警告",
              info: "提示",
            }}
            value={severityFilter}
            onValueChange={(next) =>
              next && setSeverityFilter(next as "all" | "critical" | "warning" | "info")
            }
          >
            <SelectTrigger aria-label="按告警级别筛选" className="min-w-24">
              <SelectValue placeholder="全部级别" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部级别</SelectItem>
              <SelectItem value="critical">严重</SelectItem>
              <SelectItem value="warning">警告</SelectItem>
              <SelectItem value="info">提示</SelectItem>
            </SelectContent>
          </Select>
          <Select
            items={{
              all: "全部状态",
              unhandled: "仅未闭环",
              ...Object.fromEntries(statusOptions),
            }}
            value={statusFilter}
            onValueChange={(next) =>
              next && setStatusFilter(next as "all" | "unhandled" | EquipmentAlertStatus)
            }
          >
            <SelectTrigger aria-label="按处理状态筛选" className="min-w-28">
              <SelectValue placeholder="全部状态" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部状态</SelectItem>
              <SelectItem value="unhandled">仅未闭环</SelectItem>
              {statusOptions.map(([val, label]) => (
                <SelectItem key={val} value={val}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Active Alerts List */}
        {filteredActive.length > 0 ? (
          <div className="space-y-3">
            {filteredActive.map((alert, i) => {
              const sMeta = alertSeverityMeta[alert.level]
              const handling = alert.handling
              const status = handling?.status ?? "open"
              return (
                <article
                  key={alert.fingerprint || i}
                  className="relative overflow-hidden rounded-xl border bg-background p-4 pl-5"
                >
                  <span
                    aria-hidden="true"
                    className={"absolute inset-y-0 left-0 w-1.5 " + sMeta.stripeClass}
                  />
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <AlertSeverityBadge level={alert.level} />
                        <AlertStatusBadge status={status} />
                        {alert.code && (
                          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                            {alert.code}
                          </span>
                        )}
                        {alert.subject && (
                          <span className="font-semibold text-foreground">{alert.subject}</span>
                        )}
                      </div>
                      <p className="text-sm wrap-anywhere">{alert.message}</p>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        {alert.occurred_at && (
                          <span className="inline-flex items-center gap-1">
                            <Clock size={12} />
                            发生于 {formatDateTime(alert.occurred_at)}
                          </span>
                        )}
                        {handling && (
                          <span>
                            最近处置：{handling.handled_by_name || "值班人员"} ·{" "}
                            {formatDateTime(handling.handled_at)}
                            {handling.note ? ` · ${handling.note}` : ""}
                          </span>
                        )}
                        {handling?.work_order_id && (
                          <Link
                            to={`/work-orders/${handling.work_order_id}`}
                            className="text-primary hover:underline"
                          >
                            关联工单
                          </Link>
                        )}
                      </div>
                      <AlertHistoryTrail history={handling?.history} />
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {canHandle && alert.fingerprint && status === "open" && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={handleMutation.isPending}
                          onClick={() =>
                            handleMutation.mutate({
                              fingerprint: alert.fingerprint,
                              status: "acknowledged",
                              note: "值班人员已确认告警",
                              key: createIdempotencyKey("alert-ack"),
                            })
                          }
                        >
                          确认告警
                        </Button>
                      )}
                      {canHandle && alert.fingerprint && (
                        <Button
                          type="button"
                          size="xs"
                          variant="default"
                          onClick={() => openExistingDialog(alert)}
                        >
                          处理 / 更新状态
                        </Button>
                      )}
                      {canCreateWorkOrder && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => dispatchRepairOrder(alert.subject, alert.message)}
                        >
                          <Wrench className="mr-1 size-3" />
                          转维修换件工单
                        </Button>
                      )}
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed bg-muted/20 px-4 py-8 text-center">
            {stats.activeCount === 0 ? (
              <>
                <CheckCircle2 className="mb-2 size-7 text-success"/>
                <p className="text-sm font-medium">
                  {device.observation?.alerts ? "当前设备无活动告警" : "尚未采集活动告警"}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  自动采集上报告警后将在此展示；如现场巡检发现异常，可通过右上角手工登记告警。
                </p>
              </>
            ) : (
              <>
                <AlertTriangle className="mb-2 size-6 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">当前筛选条件下无匹配的活动告警</p>
              </>
            )}
          </div>
        )}
      </section>

      {/* Historical / Manual Alerts */}
      {stats.history.length > 0 && (
        <section className="rounded-xl border bg-card p-4 space-y-3">
          <div>
            <h3 className="text-sm font-semibold">已恢复及手工告警处置档案（{stats.history.length}）</h3>
            <p className="text-xs text-muted-foreground">
              包含采集已恢复但保留了人工处理轨迹的告警，以及手工登记的巡检告警。
            </p>
          </div>
          <div className="divide-y">
            {stats.history.map((item) => (
              <div key={item.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <AlertSeverityBadge level={item.level} />
                    <AlertStatusBadge status={item.status} />
                    {item.subject && <span className="font-medium">{item.subject}</span>}
                  </div>
                  <p className="text-sm wrap-anywhere">{item.message}</p>
                  <p className="text-xs text-muted-foreground">
                    {item.handled_by_name || "值班人员"} · {formatDateTime(item.handled_at)}
                    {item.note ? ` · ${item.note}` : ""}
                  </p>
                  <AlertHistoryTrail history={item.history} />
                </div>
                {canHandle && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => openHistoryDialog(item)}
                  >
                    更新状态
                  </Button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Handle / Manual Register Dialog */}
      <Dialog
        open={Boolean(dialogTarget)}
        onOpenChange={(open) => {
          if (!open) setDialogTarget(null)
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {dialogTarget?.mode === "manual" ? "手工登记告警并跟进" : "处理设备告警"}
            </DialogTitle>
            <DialogDescription>
              {dialogTarget?.mode === "existing"
                ? `${dialogTarget.subject ? dialogTarget.subject + " · " : ""}${dialogTarget.message}`
                : "登记现场巡检或人工核查发现的硬件异常，并指定当前处置状态。"}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-1">
            {dialogTarget?.mode === "manual" && (
              <>
                <div className="grid grid-cols-12 gap-3">
                  <label className="col-span-12 space-y-1 text-xs sm:col-span-4">
                    <span className="font-medium text-muted-foreground">告警级别</span>
                    <Select
                      items={{ critical: "严重", warning: "警告", info: "提示" }}
                      value={formLevel}
                      onValueChange={(next) =>
                        next && setFormLevel(next as "critical" | "warning" | "info")
                      }
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="critical">严重</SelectItem>
                        <SelectItem value="warning">警告</SelectItem>
                        <SelectItem value="info">提示</SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                  <label className="col-span-12 space-y-1 text-xs sm:col-span-8">
                    <span className="font-medium text-muted-foreground">告警部件 / 对象</span>
                    <Input
                      maxLength={256}
                      placeholder="例如：PSU 1、槽位 03 磁盘、端口 FC1/4"
                      value={formSubject}
                      onChange={(e) => setFormSubject(e.target.value)}
                    />
                  </label>
                </div>
                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-muted-foreground">告警现象描述</span>
                  <Textarea
                    maxLength={1024}
                    placeholder="描述具体故障或异常现象"
                    value={formMessage}
                    onChange={(e) => setFormMessage(e.target.value)}
                  />
                </label>
              </>
            )}

            <div className="grid grid-cols-12 gap-3">
              <label className="col-span-12 space-y-1 text-xs sm:col-span-5">
                <span className="font-medium text-muted-foreground">处置状态</span>
                <Select
                  items={Object.fromEntries(statusOptions)}
                  value={formStatus}
                  onValueChange={(next) => next && setFormStatus(next as EquipmentAlertStatus)}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {statusOptions.map(([val, label]) => (
                      <SelectItem key={val} value={val}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              <label className="col-span-12 space-y-1 text-xs sm:col-span-7">
                <span className="font-medium text-muted-foreground">关联工单 ID（可选）</span>
                <Input
                  placeholder="可填写已创建的维修工单 UUID"
                  value={formWorkOrderId}
                  onChange={(e) => setFormWorkOrderId(e.target.value)}
                />
              </label>
            </div>

            <label className="block space-y-1 text-xs">
              <span className="font-medium text-muted-foreground">处置说明 / 跟进记录</span>
              <Textarea
                maxLength={1024}
                placeholder="记录排查结论、现场动作或静默原因"
                value={formNote}
                onChange={(e) => setFormNote(e.target.value)}
              />
            </label>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDialogTarget(null)}>
              取消
            </Button>
            <Button
              type="button"
              disabled={
                handleMutation.isPending ||
                (dialogTarget?.mode === "manual" && !formMessage.trim())
              }
              onClick={submitDialog}
            >
              {handleMutation.isPending ? "保存中…" : "保存处理记录"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
