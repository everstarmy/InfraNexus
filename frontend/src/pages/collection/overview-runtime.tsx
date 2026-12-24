import { useState } from "react"
import { DataTable, type ColumnDef } from "@/components/data-table"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { formatDateTime, formatNumber as num } from "@/lib/format"
import type { Runtime, Durations, Overview, Satellite } from "@/services/collection-overview"
import type { Drill } from "./overview-summary"

export function elapsed(ms?: number | null) {
  if (ms == null) return "—"
  if (ms < 1000) return ms + " ms"
  return (ms / 1000).toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + " s"
}
function bytes(b?: number | null) {
  if (b == null) return "—"
  if (b < 1024) return b + " B"
  if (b < 2 ** 20) return (b / 1024).toFixed(1) + " KiB"
  return b >= 2 ** 30 ? (b / 2 ** 30).toFixed(1) + " GiB" : (b / 2 ** 20).toFixed(1) + " MiB"
}
export function drainTime(n: Satellite) {
  if (!n.heartbeat) return "未上报"
  if (!n.online) return "暂停估算"
  if (n.depth === 0) return "已清空"
  if (n.per_minute == null) return "采样中"
  if (n.per_minute > 0) return "积压增长"
  if (n.drain_seconds == null) return "未持续下降"
  const s = n.drain_seconds
  return (
    "约 " +
    (s < 60
      ? s + " 秒"
      : s < 3600
        ? Math.floor(s / 60) + " 分钟" + (s % 60 ? " " + (s % 60) + " 秒" : "")
        : (s / 3600).toFixed(1) + " 小时")
  )
}
export function QueueTrend({ node: n }: { node: Satellite }) {
  const points = n.queue
  if (!points || points.length < 2)
    return <span className="text-muted-foreground">{n.heartbeat ? "等待更多心跳" : "—"}</span>
  const max = Math.max(1, ...points.map((p) => p.depth))
  const start = Date.parse(points[0].at)
  const span = Date.parse(points[points.length - 1].at) - start
  const xy = points
    .map((p) =>
      [(100 * (Date.parse(p.at) - start)) / Math.max(1, span), 23 - (21 * p.depth) / max].join(","),
    )
    .join(" ")
  const rate = n.online ? n.per_minute : null
  const label =
    rate == null
      ? n.online
        ? "采样中"
        : "最后记录"
      : (rate > 0 ? "+" : "") +
        rate.toLocaleString("zh-CN", { maximumFractionDigits: 1 }) +
        " 条/分"
  return (
    <div className={rate != null && rate > 0 ? "text-destructive" : "text-muted-foreground"}>
      <svg className="h-6 w-24" viewBox="0 0 100 26" role="img" aria-label={"队列趋势 " + label}>
        <title>
          {points.map((p) => formatDateTime(p.at, "HH:mm:ss") + "  " + num(p.depth)).join("\n")}
        </title>
        <polygon points={"0,25 " + xy + " 100,25"} fill="currentColor" opacity=".12" />
        <polyline points={xy} stroke="currentColor" strokeWidth="1.8" fill="none" />
      </svg>
      <span className="text-xs">{label}</span>
    </div>
  )
}

type Row = {
  id: string
  name: string
  runtime: Runtime | null
  durations: Durations
  status: string
  enabled: boolean
}
function nodeRows(data: Overview): Row[] {
  const stale = !data.center || Date.parse(data.at) - Date.parse(data.center.at) > 45000
  return [
    {
      id: "center",
      name: "中心",
      runtime: data.center,
      durations: data.center_durations,
      status: stale ? "暂无近期采样" : data.center_enabled ? "直采已启用" : "直采未启用",
      enabled: data.center_enabled,
    },
    ...data.nodes.map((n) => ({
      id: n.id,
      name: n.name,
      runtime: n.runtime,
      durations: n.durations,
      status: n.online ? "在线" : n.heartbeat ? "离线" : "未上报",
      enabled: true,
    })),
  ]
}
export function RuntimeStrip({
  data,
  open,
  embedded = false,
}: {
  data: Overview
  open: Drill
  embedded?: boolean
}) {
  const active = nodeRows(data).filter(
    (n) => n.enabled && n.runtime && (n.status === "在线" || n.status === "直采已启用"),
  )
  const peak = active.length ? Math.max(...active.map((n) => n.runtime!.lag_ms)) : null
  const measured = data.nodes.filter((n) => n.online && n.per_minute != null)
  const growing = measured.filter((n) => n.per_minute! > 0).length
  return (
    <div
      className={
        embedded
          ? "flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-border bg-muted/35 px-3.5 py-2 text-xs text-muted-foreground"
          :"flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground"
      }
    >
      <button type="button" className="hover:underline" onClick={() => open("runtime")}>
        采集耗时 P95{" "}
        <b className="font-mono text-foreground">
          {elapsed(data.durations?.count ? data.durations.p95_ms : null)}
        </b>
      </button>
      <button type="button" className="hover:underline" onClick={() => open("runtime")}>
        近 1 分钟最大调度滞后 <b className="font-mono text-foreground">{elapsed(peak)}</b>
      </button>
      <button type="button" className="hover:underline" onClick={() => open("nodes")}>
        积压增长{" "}
        <b className={growing ? "font-mono text-destructive": "font-mono text-foreground"}>
          {measured.length ? growing + "/" + measured.length + "个卫星": "—"}
        </b>
      </button>
    </div>
  )
}

function Distribution({ stats }: { stats: Durations }) {
  if (!stats?.count)
    return <div className="py-4 text-sm text-muted-foreground">该时段暂无采集耗时样本</div>
  const bars = [
    ["小于 1 秒", stats.under_second, "bg-chart-2"],
    ["1–<5 秒", stats.under_five, "bg-primary"],
    ["5–<30 秒", stats.under_thirty, "bg-warning"],
    ["30 秒及以上", stats.over_thirty, "bg-destructive"],
  ] as const
  return (
    <div className="grid grid-cols-12 items-center gap-4">
      <div className="col-span-12 grid grid-cols-12 gap-2 lg:col-span-5">
        {(
          [
            ["P50", stats.p50_ms],
            ["P95", stats.p95_ms],
            ["P99", stats.p99_ms],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="col-span-4 border-l pl-3">
            <div className="text-xs text-muted-foreground">{label}</div>
            <strong className="text-base sm:text-xl">{elapsed(value)}</strong>
          </div>
        ))}
      </div>
      <div className="col-span-12 space-y-1.5 lg:col-span-7">
        {bars.map(([label, count, color]) => (
          <div key={label} className="flex items-center gap-2 text-xs">
            <span className="w-20">{label}</span>
            <div className="h-2 grow overflow-hidden rounded-sm bg-muted">
              <div
                className={"h-full " + color}
                style={{ width: (count * 100) / stats.count + "%" }}
              />
            </div>
            <span className="w-16 text-right">{num(count)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
export function RuntimePanel({ data, open }: { data: Overview; open: Drill }) {
  const [id, setId] = useState("")
  const rows = nodeRows(data)
  const selected = rows.find((r) => r.id === id)
  const stats = selected ? selected.durations : data.durations
  const columns: ColumnDef<Row>[] = [
    {
      accessorKey: "name",
      header: "节点 / 状态",
      cell: ({ row: { original: n } }) => (
        <button type="button" className="text-left text-primary hover:underline" onClick={() => setId(n.id)}>
          {n.name}
          <div className="text-xs text-muted-foreground">{n.status}</div>
        </button>
      ),
    },
    {
      id: "cpu",
      header: "进程 CPU",
      size: 106,
      cell: ({ row }) => {
        const value = row.original.runtime?.cpu_percent
        return value == null ? "—" : value.toFixed(1) + "%"
      },
    },
    {
      id: "heap",
      header: "Go 堆 / 协程",
      cell: ({ row: { original: n } }) => (
        <>
          {bytes(n.runtime?.heap_bytes)}
          <div className="text-xs text-muted-foreground">
            {n.runtime && num(n.runtime.goroutines) + " 个协程"}
          </div>
        </>
      ),
    },
    { id: "free", header: "磁盘可用", cell: ({ row }) => bytes(row.original.runtime?.free_bytes) },
    {
      id: "lag",
      header: "滞后峰值",
      cell: ({ row: { original: n } }) => elapsed(n.enabled ? n.runtime?.lag_ms : null),
    },
    {
      id: "skipped",
      header: "跳过 / 合并",
      cell: ({ row: { original: n } }) =>
        n.enabled && n.runtime ? (
          <span className={n.runtime.skipped ? "text-destructive" : ""}>
            {num(n.runtime.skipped)} / {num(n.runtime.merged)}
          </span>
        ) : (
          "—"
        ),
    },
    {
      id: "duration",
      header: "耗时 P95",
      cell: ({ row: { original: n } }) => elapsed(n.durations?.count ? n.durations.p95_ms : null),
    },
    {
      id: "at",
      header: "采样 / 计数起点",
      size: 164,
      cell: ({ row: { original: n } }) => (
        <>
          {formatDateTime(n.runtime?.at, "MM-dd HH:mm:ss")}
          <div className="text-xs text-muted-foreground">
            {formatDateTime(n.runtime?.since, "MM-dd HH:mm:ss")}
          </div>
        </>
      ),
    },
    {
      id: "tasks",
      header: "执行记录",
      size: 96,
      cell: ({ row }) => (
        <button
          type="button"
          className="text-primary hover:underline"
          onClick={() => open("tasks", "", row.original.id)}
        >
          查看任务
        </button>
      ),
    },
  ]
  return (
    <div className="space-y-2.5">
      <section className="space-y-2.5 rounded-xl border border-border bg-card p-3.5 text-card-foreground shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[13px] font-semibold">采集耗时分布</h2>
          <span className="text-xs text-muted-foreground">
            {num(stats?.count ?? 0)} 个样本
          </span>
          <Select
            value={selected?.id || "__all__"}
            items={[
              { value: "__all__", label: "全部节点" },
              ...rows.map((n) => ({ value: n.id, label: n.name })),
            ]}
            onValueChange={(next) => setId(!next || next === "__all__" ? "" : next)}
          >
            <SelectTrigger aria-label="耗时统计节点" className="ml-auto min-w-32 max-w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">全部节点</SelectItem>
              {rows.map((n) => (
                <SelectItem key={n.id} value={n.id}>
                  {n.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Distribution stats={stats} />
      </section>
      <DataTable
        data={rows}
        columns={columns}
        getRowId={(r) => r.id}
        hideRefresh
        searchPlaceholder="搜索节点"
      />
    </div>
  )
}

export function CapacityPanel({ data }: { data: Overview }) {
  const c = data.capacity
  if (!c) return null
  const stale = Date.parse(data.at) - Date.parse(c.at) > 7200000
  const budget = c.budget_bytes
  const warning = c.days_left != null && c.days_left <= 30
  const status = stale
    ? "采样已过期"
    : !budget
      ? "未设置容量预算"
      : c.days_left === 0
        ? "已达到预算"
        : c.days_left != null
          ? "约 " + c.days_left.toFixed(1) + " 天达到预算"
          : c.daily_bytes == null
            ? "等待连续 24 小时采样"
            : "当前无净增长"
  const stats = [
    ["当前数据库", bytes(c.database_bytes)],
    [
      "日均净变化",
      c.daily_bytes == null
        ? "—"
        : (c.daily_bytes < 0 ? "−" : c.daily_bytes > 0 ? "+" : "") + bytes(Math.abs(c.daily_bytes)),
    ],
    ["30 天后预计", bytes(c.forecast_bytes)],
    ["在线任务表", bytes(c.hot_bytes)],
    ["分区归档", bytes(c.archive_bytes)],
    ["其中任务索引", bytes(c.index_bytes)],
  ]
  return (
    <section aria-label="数据库容量" className="space-y-2.5 rounded-xl border border-border bg-card p-3.5 text-sm shadow-[var(--shadow-card)]">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">数据库容量</h2>
        <span className={warning || stale ? "text-destructive" : "text-muted-foreground"}>
          {status}
        </span>
        <span className="ml-auto text-xs text-muted-foreground">
          小时采样 · {formatDateTime(c.at)}
        </span>
      </header>
      {budget > 0 && (
        <div className="space-y-1">
          <div className="h-2 overflow-hidden rounded-full bg-muted">
            <div
              className={"h-full " + (warning ? "bg-destructive" : "bg-primary")}
              style={{ width: Math.min(100, (100 * c.database_bytes) / budget) + "%" }}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            预算 {bytes(budget)} · 已用 {((100 * c.database_bytes) / budget).toFixed(1)}%
          </p>
        </div>
      )}
      <dl className="grid grid-cols-12 gap-3">
        {stats.map(([label, value]) => (
          <div key={label} className="col-span-6 sm:col-span-4 xl:col-span-2">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs">
        {c.enabled ? "普通自动任务保留至少 " + c.days + " 天" : "自动归档及清理已停用"} · 归档中{" "}
        {num(c.archived)} 条 · 累计清理 {num(c.expired)} 条
      </p>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">归档记录与预测依据</summary>
        <p className="my-2">
          上次归档 {c.last_move ? formatDateTime(c.last_move) : "暂无"} · 上次清理{" "}
          {c.last_cleanup ? formatDateTime(c.last_cleanup) : "暂无"}
        </p>
        {!!c.recent?.length && (
          <ol className="mb-3 grid grid-cols-12 gap-2" aria-label="最近归档分区">
            {c.recent.map((d) => (
              <li
                className="col-span-12 rounded-md bg-muted p-2 sm:col-span-6 xl:col-span-4"
                key={d.day + (d.removed_at ?? "")}
              >
                <div className="font-medium text-foreground">
                  {d.day} UTC · {d.removed_at ? "已清理" : "已归档"}
                </div>
                {num(d.moved)} 条任务 · 失败或超时 {num(d.failures)} 条
              </li>
            ))}
          </ol>
        )}
        <p>
          按最近最多 7
          天连续采样的数据库净变化估算，负增长时按当前体积展示。预算由管理员配置。统计不含 WAL
          和外部备份。当前样本、告警及履历证据保留在在线表。
        </p>
      </details>
    </section>
  )
}

const tierNames = { raw: "原始点", "5m": "5 分钟", "1h": "小时", "1d": "日汇总" }

function savings(before: number, after: number) {
  return before > 0 ? ((1 - after / before) * 100).toFixed(1) + "%" : "—"
}

export function MetricStoragePanel({ data }: { data: Overview }) {
  const m = data.metric_storage
  if (!m || m.unavailable)
    return (
      <section aria-label="时序存储" className="rounded-xl border border-border bg-card p-3.5 text-sm shadow-[var(--shadow-card)]">
        <h2 className="font-semibold">时序存储</h2>
        <p className="mt-2 text-muted-foreground">
          {m ? "暂时无法读取时序库监控数据" : "未启用 TimescaleDB 性能历史"}
        </p>
      </section>
    )
  const tiers = m.tiers ?? []
  const at = tiers[0]?.at
  const stale = at && Date.parse(data.at) - Date.parse(at) > 7200000
  const overdue = m.checked_at && Date.parse(data.at) - Date.parse(m.checked_at) > 180000
  const warnings = [
    overdue && "维护状态已过期",
    m.refresh_failed && "聚合刷新失败",
    m.maintenance_failed &&
      ({
        compression: "时序压缩失败",
        cleanup: "时序清理失败",
        deferred: "等待聚合完成后清理",
        "": "清理或压缩未完成",
      }[m.failure_stage] ??
        "清理或压缩未完成"),
    m.sample_failed && "容量采样失败",
    stale && "容量样本已过期",
  ].filter(Boolean)
  const stats = [
    ["指标总占用", at ? bytes(m.bytes) : "等待采样"],
    [
      "压缩节省率",
      savings(
        tiers.reduce((s, t) => s + t.before_bytes, 0),
        tiers.reduce((s, t) => s + t.after_bytes, 0),
      ),
    ],
    [
      "日均净变化",
      m.daily_bytes == null
        ? "—"
        : (m.daily_bytes < 0 ? "−" : m.daily_bytes > 0 ? "+" : "") + bytes(Math.abs(m.daily_bytes)),
    ],
    [
      "30 天后预计",
      stale ? "—" : m.forecast_bytes == null ? "等待连续 24 小时采样" : bytes(m.forecast_bytes),
    ],
  ]
  return (
    <section aria-label="时序存储" className="space-y-4 rounded-xl border bg-card p-4 text-sm">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">时序存储</h2>
        {warnings.length > 0 && <span className="text-destructive">{warnings.join(" · ")}</span>}
        <span className="ml-auto text-xs text-muted-foreground">
          小时采样 · {at ? formatDateTime(at) : "暂无"}
        </span>
      </header>
      <dl className="grid grid-cols-12 gap-3">
        {stats.map(([label, value]) => (
          <div key={label} className="col-span-6 md:col-span-3">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <ul className="grid grid-cols-12 gap-3" aria-label="各级指标存储">
        {tiers.map((t) => (
          <li
            key={t.tier}
            className="col-span-12 space-y-2 rounded-lg bg-muted/50 p-3 sm:col-span-6 xl:col-span-3"
          >
            <div className="flex justify-between gap-2 font-medium">
              <span>{tierNames[t.tier]}</span>
              <span>{bytes(t.bytes)}</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-primary"
                style={{ width: (m.bytes ? (100 * t.bytes) / m.bytes : 0) + "%" }}
              />
            </div>
            <div className="space-y-1 text-xs text-muted-foreground">
              <p>
                占比 {m.bytes ? ((100 * t.bytes) / m.bytes).toFixed(1) + "%" : "—"} · 节省{" "}
                {savings(t.before_bytes, t.after_bytes)}
              </p>
              <p>
                已压缩 {num(t.compressed)} / {num(t.chunks)} 块
              </p>
              {t.before_bytes > 0 && (
                <p>
                  压缩前 {bytes(t.before_bytes)} → {bytes(t.after_bytes)}
                </p>
              )}
              <p>保留起点 {t.cutoff ? formatDateTime(t.cutoff) : "暂无"}</p>
              <p>上次清理 {m.cleaned_at ? num(t.removed_chunks) + " 块" : "暂无"}</p>
            </div>
          </li>
        ))}
      </ul>
      <div className="grid grid-cols-12 gap-3 text-xs">
        <div className="col-span-12 space-y-1 md:col-span-6">
          <p className="font-medium">
            聚合刷新 · {m.checked_at ? "待刷新 " + num(m.pending) + " 个五分钟桶" : "等待首次检查"}
          </p>
          {m.oldest && <p>最早待刷新 {formatDateTime(m.oldest)}</p>}
          <p className="text-muted-foreground">
            上次检查 {m.checked_at ? formatDateTime(m.checked_at) : "暂无"}
          </p>
        </div>
        <div className="col-span-12 space-y-1 md:col-span-6">
          <p className="font-medium">
            上次清理提交 · {m.cleaned_at ? formatDateTime(m.cleaned_at) : "暂无"}
          </p>
          <p className="text-muted-foreground">
            清理与压缩{" "}
            {m.maintenance_at
              ? formatDateTime(m.maintenance_at) + (m.maintenance_failed ? " · 待重试" : " · 成功")
              : "等待首次执行"}
          </p>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        指标占用已包含在数据库总量中。节省率按已压缩分块的压缩前后字节合计计算。按最近最多 7
        天连续小时样本估算，净减少时按当前占用展示。
      </p>
    </section>
  )
}
