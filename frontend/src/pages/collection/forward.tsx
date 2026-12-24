import { useState } from "react"
import { Link } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { DataTable, DataTableCard, type ColumnDef } from "@/components/data-table"
import { StatusDot } from "@/components/common/badges"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useConfirm } from "@/components/common/confirm-dialog"
import { useAuth } from "@/stores/auth-context"
import { forward, type Route, type Job } from "@/services/forward"
import { formatDateTime } from "@/lib/format"
import { notify } from "@/lib/notify"
import { getErrorMessage } from "@/lib/api-error"
const labels: Record<string, string> = {
  inbox: "站内信与 SSE",
  delivered: "已入站内信",
  pending: "排队中",
  sending: "发送中",
  sent: "已发出",
  accepted: "对端已受理",
  confirmed: "核实已收到",
  rejected: "核实未收到",
  failed: "发送失败",
  revoked: "授权失效",
  expired: "已过期",
  obsolete: "已失效",
  unknown: "待核查",
  enable: "启用",
  disable: "停用",
  test: "发送测试",
  opened: "触发",
  reminder: "重复提醒",
  escalated: "升级",
  closed: "关闭",
  recovered: "恢复",
  wecom: "企业微信",
  feishu: "飞书",
  dingtalk: "钉钉",
  sms: "短信",
}
export default function Forward() {
  const { can } = useAuth(),
    confirm = useConfirm(),
    manage = can("collection:forward:manage")
  const [busy, setBusy] = useState(false),
    [offset, setOffset] = useState(0),
    [selected, setSelected] = useState<Job>(),
    [note, setNote] = useState("")
  const q = useQuery({
    queryKey: ["forward", offset],
    queryFn: async ({ signal }) => (await forward.list(offset, signal)).data,
    refetchInterval: 10000,
  })
  const routes = q.data?.routes ?? []
  const name = (id: string) => routes.find((x) => x.id === id)?.name ?? id
  async function change(id: string, action: string, job?: Job) {
    if (job && !note.trim()) return notify.error("请填写核查依据")
    if (
      !(await confirm({
        title: labels[action] + " · " + name(id) + "？",
        description:
          action === "test"
            ? "站内测试发送给当前用户，外部通道会向配置的真实接收端发送消息。"
            : action === "enable"
              ? "匹配的新告警将转发至此通道。"
              : action === "disable"
                ? "待发送任务将取消，已发出的消息无法撤回。"
                : "仅登记核查结果，不重新发送。",
        confirmText: "确认操作",
      }))
    )
      return
    setBusy(true)
    try {
      await forward.change(id, action, job?.id, job ? note : undefined)
      setSelected(undefined)
      setNote("")
      notify.success(action === "test" ? "测试已排队，请查看回执" : "已更新")
      await q.refetch()
    } catch (e) {
      notify.error(getErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const columns: ColumnDef<Route>[] = [
    { accessorKey: "name", header: "名称" },
    {
      accessorKey: "kind",
      header: "通道",
      cell: ({ row }) => labels[row.original.kind] ?? row.original.kind.toUpperCase(),
    },
    {
      accessorKey: "enabled",
      header: "状态",
      cell: ({ row }) => <StatusDot active={row.original.enabled} />,
    },
    {
      id: "scope",
      header: "转发范围",
      cell: ({ row: { original: r } }) =>
        (r.device_id ?? "全部设备") + (r.critical ? " · 仅严重" : " · 全部等级"),
    },
    { accessorKey: "rate", header: "每分钟上限" },
    {
      id: "actions",
      header: "操作",
      cell: ({ row: { original: r } }) =>
        manage ? (
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void change(r.id, r.enabled ? "disable" : "enable")}
            >
              {r.enabled ? "停用" : "启用"}
            </Button>
            <Button
              size="sm"
              disabled={busy || !r.enabled}
              onClick={() => void change(r.id, "test")}
            >
              发送测试
            </Button>
          </div>
        ) : (
          "只读"
        ),
    },
  ]
  const jobs: ColumnDef<Job>[] = [
    {
      accessorKey: "created_at",
      header: "创建时间",
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    { accessorKey: "route_id", header: "目标", cell: ({ row }) => name(row.original.route_id) },
    {
      accessorKey: "event",
      header: "事件",
      cell: ({ row: { original: j } }) =>
        j.event === "test" ? (
          "测试"
        ) : can("collection:incidents") ? (
          <Link className="underline" to={"/collection/incidents?id=" + j.incident_id}>
            {labels[j.event]}
          </Link>
        ) : (
          labels[j.event]
        ),
    },
    { accessorKey: "attempts", header: "尝试次数" },
    {
      accessorKey: "state",
      header: "结果",
      cell: ({ row }) => labels[row.original.state] ?? row.original.state,
    },
    { accessorKey: "id", header: "投递编号" },
    {
      id: "review",
      header: "核查",
      cell: ({ row }) =>
        manage && row.original.state === "unknown" ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setSelected(row.original)
              setNote("")
            }}
          >
            登记结果
          </Button>
        ) : (
          "—"
        ),
    },
  ]
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <DataTableCard
        label="通知通道"
        pageTitle="通知通道"
        error={q.error}
        hasData={Boolean(q.data)}
        onRetry={() => void q.refetch()}
        retrying={q.isFetching}
      >
        <DataTable
          columns={columns}
          data={routes}
          loading={q.isLoading}
          onRefresh={() => void q.refetch()}
          emptyTitle="暂无外部通道"
        />
      </DataTableCard>

      <DataTableCard
        label="投递回执"
        pageTitle="投递回执"
        pageActions={
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="outline" disabled={!offset} onClick={() => setOffset(offset - 50)}>
              上一批
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={q.data?.jobs?.length !== 50}
              onClick={() => setOffset(offset + 50)}
            >
              下一批
            </Button>
          </div>
        }
        notice={
          selected && manage ? (
            <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-3">
              <p className="font-mono text-xs break-all text-foreground">
                {name(selected.route_id)} · {selected.id}
              </p>
              <Input
                aria-label="核查依据"
                placeholder="填写核查依据，不要输入凭据"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <div className="flex flex-wrap gap-2">
                {["confirmed", "rejected"].map((a) => (
                  <Button
                    size="sm"
                    disabled={busy}
                    key={a}
                    onClick={() => void change(selected.route_id, a, selected)}
                  >
                    {labels[a]}
                  </Button>
                ))}
                <Button size="sm" variant="outline" onClick={() => setSelected(undefined)}>
                  取消
                </Button>
              </div>
            </div>
          ) : undefined
        }
      >
        <DataTable
          columns={jobs}
          data={q.data?.jobs ?? []}
          loading={q.isLoading}
          onRefresh={() => void q.refetch()}
          emptyTitle="暂无投递记录"
        />
      </DataTableCard>
    </div>
  )
}
