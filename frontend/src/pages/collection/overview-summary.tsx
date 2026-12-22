import { ArrowUpRight } from "lucide-react"
import { formatDateTime, formatNumber as num } from "@/lib/format"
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
    <div className="col-span-12 min-w-0 p-4 md:col-span-7">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">任务完成趋势</h2>
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="size-2 rounded-sm bg-chart-2" />
          成功
          <span className="ml-2 size-2 rounded-sm bg-destructive" />
          失败及过期
        </div>
      </div>
      <div className="mt-3 grid h-24 grid-cols-12 items-end gap-1 border-b bg-[linear-gradient(to_top,var(--border)_1px,transparent_1px)] bg-size-[100%_50%] sm:gap-3">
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

export function OverviewSummary({ data, open }: { data: Overview; open: Drill }) {
  const { enabled, eligible, states: counts, fresh, expected, abnormal, nodes } = data
  const ok = counts.succeeded ?? 0,
    errors = (counts.failed ?? 0) + (counts.expired ?? 0)
  const reported = nodes.filter((n) => n.heartbeat)
  const depth = reported.reduce((sum, n) => sum + n.depth, 0)
  const tiles = [
    {
      title: "采集覆盖率",
      value: rate(enabled, eligible),
      hint: num(enabled) + " / " + num(eligible) + " 台已启用",
      click: () => open("devices", "disabled"),
      action: "查看未启用设备",
    },
    {
      title: "任务成功率",
      value: rate(ok, ok + errors),
      hint: "失败及过期 " + num(errors),
      click: () => open("tasks", "errors"),
      action: "查看失败及过期任务",
    },
    {
      title: "数据新鲜度",
      value: rate(fresh, expected),
      hint: num(fresh) + " / " + num(expected) + " 项有效",
      click: () => open("devices", "stale"),
      action: "查看陈旧样本",
    },
    {
      title: "异常设备",
      value: num(abnormal),
      hint: "已启用设备中需排查",
      warn: abnormal > 0,
      click: () => open("devices", "abnormal"),
      action: "查看异常设备",
    },
    {
      title: "卫星积压",
      value: reported.length ? num(depth) : "—",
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
    <section className="overflow-hidden rounded-xl border bg-card text-card-foreground shadow-sm">
      <div className="grid grid-cols-12 border-b">
        {tiles.map((t, i) => (
          <button
            key={t.title}
            type="button"
            title={t.action}
            onClick={t.click}
            className={
              "group flex flex-col items-stretch justify-start border-r p-2.5 sm:p-4 text-left transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset " +
              (i < 3
                ? "col-span-4 border-b lg:col-span-2 lg:border-b-0"
                : "col-span-6 lg:col-span-3")
            }
          >
            <span className="flex items-center justify-between text-xs text-muted-foreground">
              {t.title}
              <ArrowUpRight className="hidden size-4 group-hover:text-primary sm:block" />
            </span>
            <strong
              className={
                "my-1 block text-xl font-semibold tracking-tight sm:text-2xl xl:text-3xl " +
                (t.warn ? "text-destructive" : "")
              }
            >
              {t.value}
            </strong>
            <span className="text-xs text-muted-foreground">{t.hint}</span>
          </button>
        ))}
      </div>
      <div className="grid grid-cols-12">
        <Timeline data={data} />
        <div className="col-span-12 border-t p-4 md:col-span-5 md:border-t-0 md:border-l">
          <h2 className="font-semibold">任务状态</h2>
          <div className="mt-2 grid grid-cols-12 gap-x-3">
            {(Object.keys(states) as Task["state"][]).map((k) => (
              <button
                key={k}
                onClick={() => open("tasks", k)}
                className="col-span-6 flex items-center justify-between gap-1 rounded-md px-1 py-2 text-sm hover:bg-muted"
              >
                <span className="flex items-center gap-2">
                  <span
                    className={
                      "size-2 rounded-full " +
                      {
                        queued: "bg-warning",
                        running: "bg-chart-2",
                        succeeded: "bg-success",
                        failed: "bg-destructive",
                        expired: "bg-destructive",
                        canceled: "bg-muted-foreground",
                      }[k]
                    }
                  />
                  {states[k]}
                </span>
                <b>{num(counts[k] ?? 0)}</b>
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t bg-muted/30 px-4 py-2 text-xs text-muted-foreground">
        <span>样本有效期为两个采集周期</span>
        <button
          className="font-medium text-foreground hover:underline"
          onClick={() => open("devices", "stale")}
        >
          陈旧 {num(data.stale)} 项
        </button>
        <button
          className="font-medium text-foreground hover:underline"
          onClick={() => open("devices", "missing")}
        >
          无样本 {num(data.missing)} 项
        </button>
        <span className="lg:ml-auto">时间范围仅影响已结束任务，成功率排除取消任务</span>
      </div>
    </section>
  )
}
