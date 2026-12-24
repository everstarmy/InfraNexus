import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { DataTable, DataTableCard, type ColumnDef } from "@/components/data-table"
import { PageHeader } from "@/components/common/page-header"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useConfirm } from "@/components/common/confirm-dialog"
import { useAuth } from "@/stores/auth-context"
import { operations, type Operation } from "@/services/operations"
import { satellites } from "@/services/satellites"
import { notify } from "@/lib/notify"
import { formatDateTime } from "@/lib/format"
import { getErrorMessage } from "@/lib/api-error"
const actions: Record<string, string> = {
  diagnose: "采集诊断和日志",
  test: "测试中心连接和认证",
  pause: "暂停主动采集",
  resume: "恢复主动采集",
  stop: "停止主被动采集",
  start: "启动主被动采集",
  resync: "重新同步",
  debug: "日志 · 调试",
  info: "日志 · 信息",
  warn: "日志 · 警告",
  error: "日志 · 错误",
  restart: "重启卫星进程",
  upgrade: "升级版本",
  rollback: "回退上一版本",
}
const labels: Record<string, string> = {
  ...actions,
  promote: "放行后续节点",
  cancel: "取消未下发任务",
  issued: "等待回执",
  queued: "等待节点领取",
  held: "等待灰度放行",
  expired: "过期",
  unknown: "结果待确认",
  failed: "失败",
  rolled_back: "已回滚",
  succeeded: "成功",
  canceled: "已取消",
  running: "正常采集",
  stopped: "已停采",
  paused: "主动采集暂停",
}
export default function Operations() {
  const { can } = useAuth(),
    confirm = useConfirm(),
    manage = can("collection:operations:manage")
  const [offset, setOffset] = useState(0),
    [target, setTarget] = useState(""),
    [action, setAction] = useState("diagnose"),
    [release, setRelease] = useState(""),
    [busy, setBusy] = useState(false),
    [file, setFile] = useState<File>(),
    [signature, setSignature] = useState<File>(),
    [progress, setProgress] = useState(0),
    [detail, setDetail] = useState<Operation>()
  const q = useQuery({
    queryKey: ["operations", offset],
    queryFn: async ({ signal }) => (await operations.list(offset, signal)).data,
    refetchInterval: 10000,
  })
  const nodes = useQuery({
    queryKey: ["collection", "satellites"],
    queryFn: async ({ signal }) => (await satellites.list(signal)).data,
    enabled: can("collection:satellites"),
    refetchInterval: 10000,
  })
  const active = (nodes.data ?? []).filter((n) => n.state === "approved")
  const groups = [...new Set(active.map((n) => n.group_name).filter(Boolean))]
  const targets = active
    .filter(
      (n) =>
        target === "node-" + n.node_id + "-" + n.generation || target === "group-" + n.group_name,
    )
    .sort((a, b) => a.node_id.localeCompare(b.node_id))
  const versions = q.data?.releases ?? []
  const version = versions.find((v) => v.id === release)
  async function submit(op: string, batch?: string) {
    const selected = batch
      ? []
      : targets.map(({ node_id, generation }) => ({ node_id, generation }))
    const gray = op === "upgrade" && selected.length > 1
    if (
      !(await confirm({
        title: labels[op] + "？",
        description: batch
          ? "批次 " + batch
          : targets.map((n) => n.name).join("、") +
            (op === "upgrade" ? " · " + version?.platform + " " + version?.version : "") +
            (gray ? "。首台成功后需手动放行其余节点。" : "。操作将记录到审计历史。"),
        confirmText: "确认下发",
      }))
    )
      return
    setBusy(true)
    try {
      await operations.submit(
        op,
        selected,
        gray ? 1 : 0,
        op === "upgrade" ? release : undefined,
        batch,
      )
      setOffset(0)
      await q.refetch()
      notify.success("操作已登记")
    } catch (e) {
      notify.error(getErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  async function upload() {
    if (
      !file ||
      !signature ||
      !(await confirm({
        title: "上传签名版本？",
        description: file.name + " · " + signature.name,
        confirmText: "校验并入库",
      }))
    )
      return
    setBusy(true)
    setProgress(0)
    try {
      await operations.upload(file, signature, setProgress)
      notify.success("签名校验通过，版本已入库")
      await q.refetch()
    } catch {
      notify.error("上传失败，请检查文件大小、签名、版本和权限")
    } finally {
      setBusy(false)
    }
  }
  const columns: ColumnDef<Operation>[] = [
    {
      accessorKey: "created_at",
      header: "发起时间",
      cell: ({ row }) => formatDateTime(row.original.created_at),
    },
    {
      accessorKey: "node_id",
      header: "卫星",
      cell: ({ row: { original: j } }) =>
        active.find((n) => n.node_id === j.node_id && n.generation === j.generation)?.name ??
        j.node_id,
    },
    { accessorKey: "action", header: "操作", cell: ({ row }) => labels[row.original.action] },
    { accessorKey: "state", header: "状态", cell: ({ row }) => labels[row.original.state] },
    { accessorKey: "batch", header: "批次", cell: ({ row }) => row.original.batch.slice(0, 8) },
    {
      id: "actions",
      header: "记录与控制",
      cell: ({ row: { original: j } }) => (
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="outline" onClick={() => setDetail(j)}>
            查看记录
          </Button>
          {manage && j.state === "held" && (
            <Button size="sm" disabled={busy} onClick={() => void submit("promote", j.batch)}>
              放行
            </Button>
          )}
          {manage && ["queued", "held"].includes(j.state) && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void submit("cancel", j.batch)}
            >
              取消批次
            </Button>
          )}
        </div>
      ),
    },
  ]
  return (
    <div className="grid min-w-0 grid-cols-12 gap-3 text-sm">
      <div className="col-span-12 rounded-2xl border border-border bg-card px-4 py-3 shadow-[var(--shadow-card)]">
        <PageHeader variant="card" title="卫星运维"/>
      </div>
      <section className="col-span-12 space-y-2.5 rounded-2xl border border-border bg-card p-4 shadow-[var(--shadow-card)] lg:col-span-6">
        <h2 className="text-sm font-semibold text-foreground">节点操作</h2>
        {(nodes.error || q.error) && <p role="alert">{getErrorMessage(nodes.error ?? q.error)}</p>}
        <Select
          value={target || "__empty__"}
          items={[
            { value: "__empty__", label: "选择卫星或分组" },
            ...groups.map((g) => ({ value: "group-" + g, label: `分组 · ${g}` })),
            ...active.map((n) => ({
              value: "node-" + n.node_id + "-" + n.generation,
              label: `${n.name} · ${n.online ? "在线" : "离线"}`,
            })),
          ]}
          onValueChange={(next) => setTarget(!next || next === "__empty__" ? "" : next)}
        >
          <SelectTrigger aria-label="目标节点" className="min-w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__empty__">选择卫星或分组</SelectItem>
            {groups.map((g) => (
              <SelectItem key={g} value={"group-" + g}>
                分组 · {g}
              </SelectItem>
            ))}
            {active.map((n) => (
              <SelectItem key={n.node_id} value={"node-" + n.node_id + "-" + n.generation}>
                {n.name} · {n.online ? "在线" : "离线"}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={action}
          items={actions}
          onValueChange={(next) => {
            if (next) setAction(next)
          }}
        >
          <SelectTrigger aria-label="运维动作" className="min-w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(actions).map(([k, v]) => (
              <SelectItem key={k} value={k}>
                {v}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {action === "upgrade" && targets.length > 1 && (
          <p>
            灰度首台为 {targets[0].name}，其余 {targets.length - 1} 台等待放行。
          </p>
        )}
        {targets.map((n) => (
          <p key={n.node_id}>
            {n.name} · 版本 {n.node_version || "未知"} · {n.devices ?? 0} 台设备 ·{" "}
            {n.active_tasks ?? 0} 个活动任务 · 待传 {n.queue_depth}
          </p>
        ))}
        {manage && (
          <Button
            disabled={busy || !targets.length || (action === "upgrade" && !version)}
            onClick={() => void submit(action)}
          >
            下发操作
          </Button>
        )}
      </section>
      <section className="col-span-12 space-y-2.5 rounded-2xl border border-border bg-card p-4 shadow-[var(--shadow-card)] lg:col-span-6">
        <h2 className="text-sm font-semibold text-foreground">签名版本库</h2>
        <Select
          value={release || "__empty__"}
          items={[
            { value: "__empty__", label: "选择目标版本" },
            ...versions.map((v) => ({ value: v.id, label: `${v.version} · ${v.platform}` })),
          ]}
          onValueChange={(next) => setRelease(!next || next === "__empty__" ? "" : next)}
        >
          <SelectTrigger aria-label="目标版本" className="min-w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__empty__">选择目标版本</SelectItem>
            {versions.map((v) => (
              <SelectItem key={v.id} value={v.id}>
                {v.version} · {v.platform}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {version && <p className="break-all">SHA-256 · {version.digest}</p>}
        {can("collection:operations:publish") && (
          <>
            <label>
              卫星可执行文件（最多 96 MiB）
              <Input type="file" onChange={(e) => setFile(e.target.files?.[0])} />
            </label>
            <label>
              签名清单 JSON
              <Input
                type="file"
                accept=".json"
                onChange={(e) => setSignature(e.target.files?.[0])}
              />
            </label>
            <Button
              variant="outline"
              disabled={busy || !file || !signature}
              onClick={() => void upload()}
            >
              上传并验证 {progress > 0 && progress + "%"}
            </Button>
          </>
        )}
      </section>
      <div className="col-span-12 min-w-0 space-y-3">
        <DataTableCard
          label="运维下发记录"
          pageTitle="下发记录"
          pageActions={
            <div className="flex items-center gap-1.5">
              <Button size="sm" variant="outline" disabled={!offset} onClick={() => setOffset(offset - 100)}>
                上一批
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={q.data?.jobs?.length !== 100}
                onClick={() => setOffset(offset + 100)}
              >
                下一批
              </Button>
            </div>
          }
          error={q.error}
          hasData={Boolean(q.data)}
          onRetry={() => void q.refetch()}
          retrying={q.isFetching}
        >
          <DataTable
            columns={columns}
            data={q.data?.jobs ?? []}
            loading={q.isLoading}
            onRefresh={() => void q.refetch()}
            emptyTitle="暂无下发记录"
          />
        </DataTableCard>
        {detail && (
          <div className="space-y-2 rounded-2xl border border-border bg-card p-4 shadow-[var(--shadow-card)] break-all">
            <h2 className="font-semibold">
              {labels[detail.action]} · {labels[detail.state]}
            </h2>
            <p>
              批次 {detail.batch} · 操作者 {detail.actor} · 身份代次 {detail.generation}
            </p>
            {detail.report?.platform && (
              <>
                <p>
                  {detail.report.platform} · {detail.report.version} · {labels[detail.report.mode]}{" "}
                  · {detail.report.assignments} 项分配 · {detail.report.level}
                </p>
                <ol>
                  {detail.report.events?.map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                </ol>
              </>
            )}
            <Button
              variant="outline"
              onClick={() => {
                const link = document.createElement("a")
                link.download = "diagnostic-" + detail.id + ".json"
                link.href = URL.createObjectURL(
                  new Blob([JSON.stringify(detail, null, 2)], { type: "application/json" }),
                )
                link.click()
                setTimeout(() => URL.revokeObjectURL(link.href), 1000)
              }}
            >
              导出诊断记录
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
