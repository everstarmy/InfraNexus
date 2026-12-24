import { useState, type FormEvent } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { DataTable, DataTableCard, type ColumnDef } from "@/components/data-table"
import { StatusDot } from "@/components/common/badges"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import { useConfirm } from "@/components/common/confirm-dialog"
import { useAuth } from "@/stores/auth-context"
import { notify } from "@/lib/notify"
import { getErrorMessage } from "@/lib/api-error"
import { satellites, type Satellite } from "@/services/satellites"

export default function Satellites() {
  const { can } = useAuth()
  const confirm = useConfirm()
  const client = useQueryClient()
  const [detail, setDetail] = useState<string>()

  const [draft, setDraft] = useState<Satellite>()
  const [busy, setBusy] = useState(false)
  const list = useQuery({
    queryKey: ["collection", "satellites"],
    queryFn: async ({ signal }) => (await satellites.list(signal)).data,
    refetchInterval: 10000,
  })
  async function submit(job: () => Promise<unknown>, msg: string) {
    if (busy) return
    setBusy(true)
    try {
      await job()
      setDraft(undefined)
      notify.success(msg)
      await client.invalidateQueries({ queryKey: ["collection"] })
    } catch (e) {
      notify.error(getErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  async function remove(row: Satellite) {
    const approved = row.state === "approved"
    const action = approved ? "吊销证书" : "拒绝申请"
    if (
      await confirm({
        title: action + "？",
        description: approved
          ? "「" + row.name + "」将停用关联端点，取消未完成任务。紧急撤权时请同时停用设备端账号。"
          : "此申请将失效，节点需要重新申请。",
        tone: "destructive",
        confirmText: action,
      })
    ) {
      await submit(
        () => (approved ? satellites.revoke(row) : satellites.reject(row)),
        approved ? "已吊销证书" : "已拒绝申请",
      )
    }
  }
  function approve(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!draft) return
    const data = new FormData(e.currentTarget)
    const value = (k: string) => String(data.get(k) ?? "").trim()
    void submit(
      () =>
        satellites.approve(draft, {
          name: value("name"),
          group: value("group"),
          networks: value("networks").split(/[,，\s]+/),
          lease_hours: value("hours") ? Number(value("hours")) : undefined,
          pairing_code: value("code").toLowerCase(),
        }),
      "已签发客户端证书",
    )
  }
  const selected = list.data?.find((r) => r.request_id === detail)
  const reasons: Record<string, string> = {
    corrupt: "分段损坏",
    disk_reserve: "磁盘安全余量不足",
    rejected: "中心拒收",
    interrupted: "任务中断",
    oversize: "单条报文超限",
    skipped: "积压跳过",
  }
  const columns: ColumnDef<Satellite>[] = [
    {
      accessorKey: "name",
      header: "节点 / 申请",
      size: 240,
      cell: ({ row: { original: r } }) => (
        <div>
          <div>{r.name || "新节点申请"}</div>
          <div className="text-xs text-muted-foreground select-all">{r.node_id}</div>
        </div>
      ),
    },
    {
      accessorKey: "state",
      header: "状态",
      cell: ({ row: { original: r } }) =>
        r.state === "pending" ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-warning">
            <span className="size-1.5 rounded-full bg-warning"/>
            待审批
          </span>
        ) : r.state === "expired" ? (
          <span className="text-xs text-muted-foreground">申请已过期</span>
        ) : (
          <StatusDot active={r.online} activeText="在线" inactiveText="离线"/>
        ),
    },
    {
      accessorKey: "group_name",
      header: "分组",
      cell: ({ row }) => row.original.group_name || "—",
    },
    {
      accessorKey: "networks",
      header: "授权网段",
      cell: ({ row }) => row.original.networks?.join("、") || "—",
    },
    {
      accessorKey: "expires_at",
      header: "申请或证书到期",
      cell: ({ row }) =>
        row.original.expires_at ? new Date(row.original.expires_at).toLocaleString() : "—",
    },
    { accessorKey: "node_version", header: "版本" },
    { accessorKey: "queue_depth", header: "待传结果" },
    {
      id: "trend",
      header: "积压诊断",
      cell: ({ row: { original: r } }) => {
        if (!r.online || !r.last_heartbeat_at) return "—"
        if (!r.queue_depth) return "已清空"
        const age = r.backlog_since
          ? Math.max(
              0,
              Math.floor((Date.parse(r.last_heartbeat_at) - Date.parse(r.backlog_since)) / 1000),
            )
          : 0
        const trend =
          r.queue_delta == null
            ? "首个样本"
            : r.queue_delta > 0
              ? "增加 " + r.queue_delta
              : r.queue_delta < 0
                ? "减少 " + -r.queue_delta
                : "持平"
        return (
          <div className="space-y-1">
            <p>
              {trend} · 持续 {Math.floor(age / 60)} 分 {age % 60} 秒
            </p>
            {age >= 300 && (
              <p className="text-muted-foreground">检查链路，必要时人工减少采集设备</p>
            )}
          </div>
        )
      },
    },
    {
      accessorKey: "clock_offset_ms",
      header: "心跳时间差",
      cell: ({ row: { original: r } }) =>
        r.clock_offset_ms == null ? "—" : r.clock_offset_ms + " ms",
    },
    {
      accessorKey: "lease_until",
      header: "最早租约到期",
      cell: ({ row: { original: r } }) =>
        r.lease_until ? new Date(r.lease_until).toLocaleString() : "—",
    },
    {
      accessorKey: "free_bytes",
      header: "磁盘可用",
      cell: ({ row: { original: r } }) =>
        r.last_heartbeat_at ? (r.free_bytes / 2 ** 30).toFixed(1) + " GiB" : "—",
    },
    {
      accessorKey: "gap_count",
      header: "采集缺口",
      cell: ({ row: { original: r } }) =>
        r.gap_count ? (
          <Button size="sm" variant="outline" onClick={() => setDetail(r.request_id)}>
            查看 {r.gap_count} 条
          </Button>
        ) : (
          "—"
        ),
    },
    {
      accessorKey: "last_heartbeat_at",
      header: "最近心跳",
      cell: ({ row }) =>
        row.original.last_heartbeat_at
          ? new Date(row.original.last_heartbeat_at).toLocaleString()
          : "—",
    },
    {
      id: "actions",
      header: "操作",
      size: 180,
      cell: ({ row: { original: r } }) => (
        <div className="flex gap-2">
          {r.state === "pending" && can("collection:approve") && (
            <Button size="sm" disabled={busy} onClick={() => setDraft(r)}>
              审批
            </Button>
          )}
          {can(r.state === "approved" ? "collection:revoke" : "collection:approve") && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void remove(r)}>
              {r.state === "approved" ? "吊销证书" : "拒绝申请"}
            </Button>
          )}
        </div>
      ),
    },
  ]
  return (
    <div className="table-workspace flex min-w-0 flex-col gap-3">
      <DataTableCard
        className="table-workspace-body"
        label="卫星节点"
        pageTitle="卫星节点"
        pageHelp="节点主动连接中心后在此审批，超过 30 秒无心跳显示离线。"
        error={list.error}
        hasData={Boolean(list.data)}
        onRetry={() => void list.refetch()}
        retrying={list.isFetching}
      >
        <DataTable
          viewport={{ mode: "fill", mobileContent: true }}
          columns={columns}
          data={list.data ?? []}
          loading={list.isLoading}
          onRefresh={() => void list.refetch()}
          emptyTitle="暂无卫星节点"
        />
      </DataTableCard>
      <Dialog
        open={!!selected}
        onOpenChange={(v) => {
          if (!v) setDetail(undefined)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{selected?.name} · 采集缺口</DialogTitle>
            <DialogDescription>
              本次准入以来共 {selected?.gap_count} 条，显示最近 20
              条。离线时保留最后一次心跳上报的数据。
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-[50svh] space-y-3 overflow-y-auto">
            {selected?.recent_gaps?.map((g) => (
              <li key={g.id} className="border-b pb-2 text-sm">
                <div>
                  {reasons[g.reason] ?? g.reason} · {g.capability || "未知能力"}
                </div>
                <time className="text-muted-foreground">
                  {new Date(g.observed_at).toLocaleString()}
                </time>
                <div className="break-all text-xs text-muted-foreground">任务 {g.task_id}</div>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!draft}
        onOpenChange={(v) => {
          if (!v && !busy) setDraft(undefined)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>审批卫星节点</DialogTitle>
            <DialogDescription>
              请通过独立渠道核对卫星终端显示的配对码。批准后中心将签发客户端证书。
            </DialogDescription>
          </DialogHeader>
          <div className="break-all text-xs text-muted-foreground">
            节点 {draft?.node_id}
            <br />
            公钥 SHA-256 {draft?.key_fingerprint}
          </div>
          <form className="space-y-4" onSubmit={approve}>
            <label className="block">
              节点名称
              <Input name="name" required maxLength={128} />
            </label>
            <label className="block">
              分组
              <Input name="group" required maxLength={128} />
            </label>
            <label className="block">
              授权网段
              <Input name="networks" required placeholder="CIDR，多个网段用逗号分隔" />
            </label>
            <label className="block">
              离线租约（小时）
              <Input name="hours" type="number" min={1} max={720} placeholder="留空继承中心设置" />
            </label>
            <label className="block">
              配对码
              <Input
                name="code"
                required
                pattern="[0-9a-fA-F]{12}"
                autoComplete="off"
                placeholder="12 位十六进制字符"
              />
            </label>
            <DialogFooter>
              <Button disabled={busy} type="submit">
                批准并签发证书
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
