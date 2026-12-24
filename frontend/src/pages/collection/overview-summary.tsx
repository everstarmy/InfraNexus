import { ArrowUpRight } from "lucide-react"
import { formatDateTime, formatNumber as num } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { Overview, Task } from "@/services/collection-overview"

export const states: Record<Task["state"], string> = {
  queued: "排队中",
  running: "执行中",
  succeeded: "成功",
  failed: "失败",
  expired: "已过期",
  canceled: "已取消",
}
export type View = "devices" | "tasks" | "nodes" | "runtime"
export type Drill = (
  view: View,
  filter?: string,
  node?: string,
  search?: string,
  device?: string,
) => void
function rate(value: number, total: number) {
  return total
    ? ((100 * value) / total).toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + "%"
    : "—"
}
function Timeline({ data }: { data: Overview }) {
  const seconds = (Date.parse(data.at) - Date.parse(data.from)) / 12000
  const peak = Math.max(1, ...data.trend.map((b) => b.succeeded + b.failed))
  return (
    <div className="col-span-12 min-w-0 p-3.5 md:col-span-7">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground">任务完成趋势</h2>
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="size-2 rounded-sm bg-chart-2" />
          成功
          <span className="ml-2 size-2 rounded-sm bg-destructive" />
          失败及过期
        </div>
      </div>
      <div className="mt-2.5 grid h-20 grid-cols-12 items-end gap-1 border-b bg-[linear-gradient(to_top,var(--border)_1px,transparent_1px)] bg-size-[100%_50%] sm:gap-2.5">
        {data.trend.map((b, i) => {
          const count = b.succeeded + b.failed
          const text =
            formatDateTime(b.at, "HH:mm:ss") +
            " – " +
            formatDateTime(data.trend[i + 1]?.at ?? data.at, "HH:mm:ss") +
            "，成功 " +
            num(b.succeeded) +
            "，失败及过期 " +
            num(b.failed)
          return (
            <div
              key={b.at}
              role="img"
              title={text}
              aria-label={text}
              className="flex h-full flex-col justify-end"
            >
              <span className="hidden text-center text-xs text-muted-foreground lg:block">
                {count ? num(count) : ""}
              </span>
              <div
                className="flex flex-col justify-end overflow-hidden rounded-t-sm"
                style={{ height: count ? Math.max(4, (76 * count) / peak) + "%" : 0 }}
              >
                {b.failed > 0 && (
                  <div
                    className="min-h-1 bg-destructive"
                    style={{ height: (100 * b.failed) / count + "%" }}
                  />
                )}
                {b.succeeded > 0 && <div className="grow bg-chart-2" />}
              </div>
            </div>
          )
        })}
      </div>
      <div className="mt-1 flex justify-between text-xs text-muted-foreground">
        <span>{formatDateTime(data.from, "MM-dd HH:mm")}</span>
        <span>
          {peak === 1 && !data.trend.some((b) => b.failed + b.succeeded)
            ? "暂无完成记录"
            : "每段 " + (seconds % 60 === 0 ? seconds / 60 + " 分钟" : seconds + " 秒")}
        </span>
        <span>{formatDateTime(data.at, "MM-dd HH:mm")}</span>
      </div>
    </div>
  )
}

export function OverviewSummary({
  data,
  open,
  embedded = false,
}: {
  data: Overview
  open: Drill
  embedded?: boolean
}) {
  const { enabled, eligible, states: counts, fresh, expected, abnormal, nodes } = data
  const ok = counts.succeeded ?? 0,
    errors = (counts.failed ?? 0) + (counts.expired ?? 0)
  const reported = nodes.filter((n) => n.heartbeat)
  const depth = reported.reduce((sum, n) => sum + n.depth, 0)
  const tiles = [
    {
      title: "采集覆盖率",
      value: rate(enabled, eligible),
      muted: eligible === 0,
      hint: num(enabled) + " / " + num(eligible) + " 台已启用",
      click: () => open("devices", "disabled"),
      action: "查看未启用设备",
    },
    {
      title: "任务成功率",
      value: rate(ok, ok + errors),
      muted: ok + errors === 0,
      hint: "失败及过期 " + num(errors),
      click: () => open("tasks", "errors"),
      action: "查看失败及过期任务",
    },
    {
      title: "数据新鲜度",
      value: rate(fresh, expected),
      muted: expected === 0,
      hint: num(fresh) + " / " + num(expected) + " 项有效",
      click: () => open("devices", "stale"),
      action: "查看陈旧样本",
    },
    {
      title: "异常设备",
      value: num(abnormal),
      muted: abnormal === 0,
      hint: "已启用设备中需排查",
      warn: abnormal > 0,
      click: () => open("devices", "abnormal"),
      action: "查看异常设备",
    },
    {
      title: "卫星积压",
      value: reported.length ? num(depth) : "—",
      muted: !reported.length || depth === 0,
      hint: nodes.length
        ? reported.filter((n) => !n.online).length +
          " 离线 · " +
          (nodes.length - reported.length) +
          " 未上报"
        : "暂无已批准卫星",
      warn: depth > 0 || nodes.some((n) => !n.online),
      click: () => open("nodes"),
      action: "查看卫星最近上报",
    },
  ]
  return (
    <section
      className={
        embedded
          ? "text-card-foreground"
          :"overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-[var(--shadow-card)]"
      }
    >
      <div className="grid grid-cols-12 border-b border-border">
        {tiles.map((t, i) => (
          <button
            key={t.title}
            type="button"
            title={t.action}
            onClick={t.click}
            className={cn(
              "group flex flex-col items-stretch justify-start border-r border-border px-3.5 py-2.5 text-left transition-colors last:border-r-0 hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset",
              i < 3
                ? "col-span-4 border-b lg:col-span-2 lg:border-b-0"
                : "col-span-6 lg:col-span-3",
            )}
          >
            <span className="flex items-center justify-between text-xs text-subtle-foreground">
              {t.title}
              <ArrowUpRight className="hidden size-3.5 text-muted-foreground/60 group-hover:text-primary sm:block" />
            </span>
            <strong
              className={cn(
                "my-0.5 block font-mono text-xl tracking-tight tabular-nums",
                t.warn
                  ? "font-semibold text-destructive"
                  : t.muted
                    ? "font-medium text-muted-foreground"
                    : "font-semibold text-foreground",
              )}
            >
              {t.value}
            </strong>
            <span className="text-[11px] text-muted-foreground">{t.hint}</span>
          </button>
        ))}
      </div>
      <div className="grid grid-cols-12">
        <Timeline data={data} />
        <div className="col-span-12 border-t border-border p-3.5 md:col-span-5 md:border-t-0 md:border-l">
          <h2 className="text-[13px] font-semibold text-foreground">任务状态</h2>
          <div className="mt-2 grid grid-cols-12 gap-x-2">
            {(Object.keys(states) as Task["state"][]).map((k) => {
              const count = counts[k] ?? 0
              return (
                <button
                  type="button"
                  key={k}
                  onClick={() => open("tasks", k)}
                  className="col-span-6 flex items-center justify-between gap-1 rounded-lg px-1.5 py-1 text-xs transition-colors hover:bg-accent"
                >
                  <span className="flex items-center gap-1.5 text-subtle-foreground">
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        {
                          queued: "bg-warning",
                          running: "bg-chart-2",
                          succeeded: "bg-success",
                          failed: "bg-destructive",
                          expired: "bg-destructive",
                          canceled: "bg-muted-foreground",
                        }[k],
                      )}
                    />
                    {states[k]}
                  </span>
                  <b className={cn("font-mono tabular-nums", count > 0 ? "font-semibold text-foreground" : "font-normal text-muted-foreground")}>
                    {num(count)}
                  </b>
                </button>
              )
            })}
          </div>
        </div>
      </div>
      {(data.stale > 0 || data.missing > 0) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border bg-muted/35 px-3.5 py-1.5 text-xs text-muted-foreground">
          {data.stale > 0 && (
            <button
              type="button"
              className="font-medium text-foreground hover:underline"
              onClick={() => open("devices", "stale")}
            >
              陈旧样本 {num(data.stale)} 项
            </button>
          )}
          {data.missing > 0 && (
            <button
              type="button"
              className="font-medium text-foreground hover:underline"
              onClick={() => open("devices", "missing")}
            >
              无样本 {num(data.missing)} 项
            </button>
          )}
        </div>
      )}
    </section>
  )
}
