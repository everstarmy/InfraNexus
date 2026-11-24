import type { RowSelectionState } from "@tanstack/react-table"
import { useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { ArrowLeft, ClipboardList } from "lucide-react"
import { PageHeader } from "@/components/common/page-header"
import { useConfirm } from "@/components/common/confirm-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { getErrorMessage } from "@/lib/api-error"
import { formatDateTime } from "@/lib/format"
import { notify } from "@/lib/notify"
import {
  executionOutcomes,
  mountsService,
  mountStates,
  offboardSteps,
  workOrderKinds,
  type MountAction,
  type MountChange,
  type MountDetail,
  type MountIssue,
  type MountOutcome,
  type MountPlanItem,
} from "@/services/work-orders"
import { useAuth } from "@/stores/auth-context"
import { MountDraftEditor, mountIssuesOf } from "./draft-editor"
import { MountActionHistory, MountFieldHistory } from "./detail-history"
import { mountQueries, useMountCommand } from "./mount-query"
import { MountPlanTable } from "./plan-table"
import { MountActionDialog, MountExecutionDialog, type MountFormAction } from "./workflow-dialogs"
import { WorkOptionsSummary } from "./work-plan-fields"

type ActionButton = {
  action: MountAction
  label: string
  permission: string
  form?: MountFormAction
}

type WorkOrderDialog =
  | { action: MountFormAction; version: number }
  | {
      action: "execution"
      version: number
      items: MountPlanItem[]
      outcomes: readonly MountOutcome[]
    }

const buttons: Partial<Record<MountDetail["state"], ActionButton[]>> = {
  draft: [
    { action: "submit", label: "提交审批", permission: "submit" },
    { action: "cancel", label: "撤销", permission: "cancel", form: "cancel" },
  ],
  submitted: [
    { action: "approve", label: "批准并预占", permission: "approve", form: "approve" },
    { action: "reject", label: "驳回", permission: "approve", form: "reject" },
    { action: "withdraw", label: "撤回修改", permission: "submit" },
    { action: "cancel", label: "撤销", permission: "cancel", form: "cancel" },
  ],
  approved: [
    { action: "start", label: "开始现场上架", permission: "execute" },
    { action: "renew", label: "延长预占", permission: "approve", form: "renew" },
    { action: "cancel", label: "撤销", permission: "cancel", form: "cancel" },
  ],
  executing: [
    { action: "submit-acceptance", label: "提交整单验收", permission: "execute" },
    { action: "cancel", label: "复原后撤销", permission: "cancel", form: "cancel" },
  ],
  acceptance_pending: [
    { action: "accept", label: "确认验收并归档", permission: "accept" },
    { action: "return", label: "退回现场执行", permission: "accept", form: "return" },
  ],
}

const confirmMessages: Partial<Record<MountAction, string>> = {
  accept: "全部设备的预占机位及计划 IP 将转为正式占用，设备转为在役并归档。",
  start: "开始执行后将保留预占。如需撤销，须登记全部设备的现场复原情况。",
  "submit-acceptance": "请确认工单中的设备均已完成现场上架和适用的网络核对。",
  withdraw: "工单将回到草稿，当前设备和规划保留。",
}

const changeConfirmMessages: typeof confirmMessages = {
  accept: "请核对登记的办理结果，验收通过后归档工单。",
  start: "开始办理后，设备及本单预占资源将继续锁定。",
  "submit-acceptance": "请确认所有设备均已登记完成结果。",
  withdraw: confirmMessages.withdraw,
}

function nextOffboardStep(outcome: MountOutcome | undefined) {
  return offboardSteps.find((_, index) =>
    index === 0 ? !outcome : offboardSteps[index - 1] === outcome,
  )
}

function MountDetail({ order, reload }: { order: MountDetail; reload: () => void }) {
  const navigate = useNavigate()
  const { can, user } = useAuth()
  const confirm = useConfirm()
  const mutation = useMountCommand()
  const [tab, setTab] = useState("plan")
  const [dialog, setDialog] = useState<WorkOrderDialog | null>(null)
  const [selection, setSelection] = useState<RowSelectionState>({})
  const [error, setError] = useState("")
  const [issues, setIssues] = useState<MountIssue[]>([])
  const [checking, setChecking] = useState(false)

  const kind = order.kind ?? "mount"
  const mounting = kind === "mount"
  const offboarding = kind === "offboard"
  const canOperate = mounting || can("work-orders:change")
  const draftEdit = canOperate && order.state === "draft" && can("work-orders:plan")
  const executable = canOperate && order.state === "executing" && can("work-orders:execute")
  const isApplicant = order.applicant_id === user?.id
  const latestOutcomes = new Map(order.latest_facts.map((fact) => [fact.device_id, fact.outcome]))
  const selected = order.items.filter((item) => selection[item.device_id])
  const completion = mounting ? "installed" : offboarding ? "stored" : "verified"
  const appliedCount = order.latest_facts.filter((fact) => fact.outcome === completion).length
  const failedCount = order.latest_facts.filter((fact) => fact.outcome === "failed").length
  const finished = order.state === "completed" || order.state === "canceled"

  function openExecution(items: MountPlanItem[]) {
    setError("")
    setIssues([])
    let outcomes = executionOutcomes(kind)
    if (offboarding) {
      const steps = new Set(
        items.map((item) => nextOffboardStep(latestOutcomes.get(item.device_id))),
      )
      const [step] = steps
      if (steps.size !== 1 || !step) {
        setError("请选择尚未入库且下一步相同的设备。")
        return
      }
      outcomes = [step]
    }
    setDialog({ action: "execution", version: order.version, items, outcomes })
  }

  async function act(action: MountAction, version: number, input: MountChange = {}) {
    setError("")
    setIssues([])
    try {
      await mutation.mutateAsync({
        id: order.id,
        action,
        input: { ...input, expected_version: version },
      })
      setSelection({})
      notify.success(action === "accept" ? workOrderKinds[kind] + "已验收并归档" : "工单已更新")
      return true
    } catch (cause) {
      setError(getErrorMessage(cause, "工单操作失败"))
      const conflicts = mountIssuesOf(cause)
      setIssues(conflicts)
      if (conflicts.length) setTab("plan")
      return false
    }
  }

  async function run(button: ActionButton) {
    const version = order.version
    if (button.form) {
      setError("")
      setIssues([])
      if (
        button.form === "cancel" &&
        !(await confirm({
          title: "撤销工单",
          description: mounting
            ? "设备、机位和计划 IP 的预占将按工单状态释放。开始现场作业后必须先登记复原事实。"
            : "撤销会释放本单持有的预占。已执行的更改须先登记复原结果。",
          confirmText: "继续撤销",
        }))
      )
        return
      setDialog({ action: button.form, version })
      return
    }
    const description = (mounting ? confirmMessages : changeConfirmMessages)[button.action]
    if (
      description &&
      !(await confirm({
        title: button.label,
        description,
        confirmText: button.label,
        tone: "default",
      }))
    )
      return
    await act(button.action, version)
  }

  async function check() {
    setChecking(true)
    setError("")
    try {
      const result = await mountsService.preview(order.id)
      setIssues(result.data)
      setTab("plan")
      if (!result.data.length) notify.success("计划检查通过")
    } catch (cause) {
      setError(getErrorMessage(cause, "计划检查失败"))
    } finally {
      setChecking(false)
    }
  }

  const actions = (buttons[order.state] ?? [])
    .filter(
      ({ action, permission }) =>
        canOperate &&
        can("work-orders:" + permission) &&
        !(draftEdit && action === "submit") &&
        !(offboarding && action === "cancel" && order.latest_facts.length > 0) &&
        !(isApplicant && (action === "approve" || action === "reject")),
    )
    .map((button) =>
      !mounting && button.action === "start" ? { ...button, label: "开始办理" } : button,
    )

  return (
    <div className="min-w-0 space-y-4">
      <PageHeader
        title={order.title}
        icon={ClipboardList}
        description={[workOrderKinds[kind], order.number, order.applicant_name].join(" · ")}
        badge={
          <Badge variant={order.state === "completed" ? "secondary" : "outline"}>
            {mountStates[order.state]}
          </Badge>
        }
        actions={
          <Button size="sm" variant="outline" onClick={() => navigate("/work-orders")}>
            <ArrowLeft />
            返回列表
          </Button>
        }
      />
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border bg-card px-4 py-3 text-sm">
        <span>
          <strong>{order.item_count}</strong> 台设备
        </span>
        {mounting && (
          <span>
            <strong>
              {new Set(order.items.flatMap((item) => (item.rack_id ? [item.rack_id] : []))).size}
            </strong>{" "}
            个机柜
          </span>
        )}
        {order.started_at && (
          <span>
            {mounting ? "现场已上架" : offboarding ? "已入库" : "已核对"}{" "}
            <strong>
              {appliedCount}/{order.item_count}
            </strong>
          </span>
        )}
        {failedCount > 0 && <span className="text-destructive">待处理异常 {failedCount} 台</span>}
        {order.state === "approved" && order.reservation_expires_at && (
          <span>预占有效期至 {formatDateTime(order.reservation_expires_at)}</span>
        )}
        {order.completed_at && <span>归档于 {formatDateTime(order.completed_at)}</span>}
      </div>
      {!draftEdit && order.notes && (
        <p className="whitespace-pre-wrap break-words text-sm">{order.notes}</p>
      )}
      {(actions.length > 0 || (!finished && !draftEdit)) && (
        <div className="flex flex-wrap gap-2">
          {actions.map((button, index) => (
            <Button
              key={button.action}
              size="sm"
              variant={index === 0 && button.action !== "cancel" ? "default" : "outline"}
              disabled={mutation.isPending}
              onClick={() => void run(button)}
            >
              {button.label}
            </Button>
          ))}
          {!finished && !draftEdit && (
            <Button size="sm" variant="outline" disabled={checking} onClick={() => void check()}>
              检查计划
            </Button>
          )}
        </div>
      )}
      {isApplicant && order.state === "submitted" && can("work-orders:approve") && (
        <p className="text-xs text-muted-foreground">请由另一位具有审批权限的人员处理。</p>
      )}
      {!dialog && error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          {error}
          <Button variant="outline" size="sm" onClick={reload}>
            刷新工单
          </Button>
        </div>
      )}
      {!dialog && issues.length > 0 && (
        <p className="text-sm text-destructive" role="status">
          请查看设备清单中的 {issues.length} 条待处理事项。
        </p>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="plan">设备计划</TabsTrigger>
          {order.started_at && <TabsTrigger value="facts">现场记录</TabsTrigger>}
          <TabsTrigger value="history">操作历史</TabsTrigger>
        </TabsList>
        <TabsContent value="plan" className="mt-3" keepMounted>
          {draftEdit ? (
            <MountDraftEditor
              key={order.id}
              original={order}
              canSubmit={can("work-orders:submit")}
              onSaved={reload}
              onReload={reload}
            />
          ) : (
            <div className="space-y-3">
              <WorkOptionsSummary options={order.change_options} />
              <MountPlanTable
                kind={kind}
                items={order.items}
                facts={order.started_at ? order.latest_facts : undefined}
                issues={issues}
                busy={mutation.isPending}
                selection={executable ? selection : undefined}
                onSelect={executable ? setSelection : undefined}
                onRecord={executable ? (item) => openExecution([item]) : undefined}
                actions={
                  executable ? (
                    <Button
                      size="sm"
                      disabled={!selected.length || mutation.isPending}
                      onClick={() => openExecution(selected)}
                    >
                      批量登记现场结果{selected.length ? "（" + selected.length + "）" : ""}
                    </Button>
                  ) : undefined
                }
              />
            </div>
          )}
        </TabsContent>
        <TabsContent value="facts" className="mt-3">
          {tab === "facts" && <MountFieldHistory order={order.id} items={order.items} />}
        </TabsContent>
        <TabsContent value="history" className="mt-3">
          {tab === "history" && <MountActionHistory order={order.id} />}
        </TabsContent>
      </Tabs>

      {dialog?.action === "execution" && (
        <MountExecutionDialog
          kind={kind}
          outcomes={dialog.outcomes}
          items={dialog.items}
          busy={mutation.isPending}
          onClose={() => setDialog(null)}
          errorMessage={error}
          onSubmit={(input) => act("execution", dialog.version, input)}
        />
      )}
      {dialog && dialog.action !== "execution" && (
        <MountActionDialog
          kind={kind}
          action={dialog.action}
          currentExpiry={order.reservation_expires_at}
          count={order.item_count}
          busy={mutation.isPending}
          onClose={() => setDialog(null)}
          errorMessage={error}
          onSubmit={(input) => act(dialog.action, dialog.version, input)}
        />
      )}
    </div>
  )
}

export default function MountOrderDetailPage() {
  const { id = "" } = useParams()
  const order = useQuery({
    queryKey: mountQueries.detail(id),
    queryFn: ({ signal }) => mountsService.detail(id, signal),
    refetchOnWindowFocus: false,
  })
  if (order.isPending) return <p className="text-sm text-muted-foreground">正在读取设备工单…</p>
  if (!order.data) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-destructive">
          {getErrorMessage(order.error, "设备工单读取失败")}
        </p>
        <Button variant="outline" onClick={() => void order.refetch()}>
          重新加载
        </Button>
      </div>
    )
  }
  return <MountDetail key={id} order={order.data.data} reload={() => void order.refetch()} />
}
