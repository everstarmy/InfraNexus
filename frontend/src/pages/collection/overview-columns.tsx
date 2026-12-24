import { Link } from "react-router-dom"
import type { ColumnDef } from "@/components/data-table"
import { formatDateTime, formatNumber } from "@/lib/format"
import { equipmentDetailPath } from "@/routing/device-asset-views"
import { capabilities, reasons, type Capability } from "@/services/collection"
import type { Check, Device, Task, Satellite } from "@/services/collection-overview"
import { QueueTrend, drainTime, elapsed } from "./overview-runtime"
import { states, type Drill } from "./overview-summary"

export const deviceStatus: Record<string, string> = {
  abnormal: "异常设备",
  enabled: "已启用",
  disabled: "未启用",
  blocked: "采集受阻",
  offline: "卫星离线",
  failed: "轮询失败",
  stale: "陈旧",
  missing: "无样本",
  fresh: "有效",
  healthy: "正常",
}
const link = "font-medium text-primary hover:underline"
const stamp = (at: string | null) => formatDateTime(at, "MM-dd HH:mm:ss")
function asset(name: string, category: string, id: string, allowed: boolean) {
  const url = equipmentDetailPath(category, id)
  return allowed && url ? (
    <Link className={link} to={url + "#monitoring"}>
      {name}
    </Link>
  ) : (
    name
  )
}
function statusCell(check?: Check) {
  if (!check) return <span className="text-muted-foreground">—</span>
  const failed = ["failed", "expired"].includes(check.state)
  const text = failed ? reasons[check.reason] || "轮询失败" : deviceStatus[check.freshness]
  const title = [
    "采集周期 " + check.interval + " 秒",
    "有效样本 " + formatDateTime(check.sample, "yyyy-MM-dd HH:mm:ss"),
    "最近自动任务 " + formatDateTime(check.attempt, "yyyy-MM-dd HH:mm:ss"),
  ].join(" · ")
  return (
    <div title={title} className="text-xs">
      <div
        className={
          failed
            ? "text-destructive"
            : check.freshness === "fresh"
              ? "text-success"
              : "text-foreground"
        }
      >
        {text}
      </div>
      <div className="mt-1 text-muted-foreground">
        {failed ? deviceStatus[check.freshness] + " · " : ""}
        {stamp(check.sample)}
      </div>
    </div>
  )
}
export function deviceColumns(open: Drill, allowed: boolean): ColumnDef<Device>[] {
  const checks: ColumnDef<Device>[] = (Object.keys(capabilities) as Capability[]).map((cap) => ({
    id: cap,
    header: capabilities[cap],
    size: 136,
    cell: ({ row }) => statusCell(row.original.checks.find((c) => c.capability === cap)),
  }))
  return [
    {
      accessorKey: "asset",
      header: "设备 / 型号",
      size: 164,
      cell: ({ row: { original: d } }) => (
        <>
          {asset(d.asset, d.category, d.id, allowed)}
          <div className="text-xs text-muted-foreground">{d.model}</div>
        </>
      ),
    },
    {
      accessorKey: "status",
      header: "采集状态",
      cell: ({ row: { original: d } }) => (
        <>
          <span className={d.enabled && d.status !== "healthy" ? "text-destructive" : ""}>
            {deviceStatus[d.status]}
          </span>
          {d.block && (
            <div className="text-xs whitespace-normal text-muted-foreground">{d.block}</div>
          )}
        </>
      ),
    },
    {
      accessorKey: "node",
      header: "采集节点",
      size: 124,
      cell: ({ row }) => row.original.node || "—",
    },
    ...checks,
    {
      id: "tasks",
      header: "执行记录",
      size: 90,
      cell: ({ row }) => (
        <button
          type="button"
          className={link}
          onClick={() => open("tasks", "", "", row.original.asset, row.original.id)}
        >
          查看任务
        </button>
      ),
    },
  ]
}
export function taskColumns(allowed: boolean): ColumnDef<Task>[] {
  return [
    {
      accessorKey: "asset",
      header: "设备",
      cell: ({ row: { original: t } }) => asset(t.asset, t.category, t.device_id, allowed),
    },
    {
      accessorKey: "state",
      header: "执行结果",
      cell: ({ row: { original: t } }) => (
        <div className={["expired", "failed"].includes(t.state) ? "text-destructive" : ""}>
          {states[t.state]}
          {t.reason && <div className="text-xs">{reasons[t.reason] || "原因未分类"}</div>}
        </div>
      ),
    },
    {
      accessorKey: "capability",
      header: "任务",
      cell: ({ row: { original: t } }) =>
        (t.manual ? "手动" : "自动") + " · " + capabilities[t.capability],
    },
    { accessorKey: "node", header: "采集节点" },
    {
      accessorKey: "duration_ms",
      header: "采集耗时",
      size: 104,
      cell: ({ row }) => elapsed(row.original.duration_ms),
    },
    { accessorKey: "queued", header: "入队时间", cell: ({ row }) => stamp(row.original.queued) },
    { accessorKey: "started", header: "开始时间", cell: ({ row }) => stamp(row.original.started) },
    {
      accessorKey: "finished",
      header: "结束时间",
      cell: ({ row }) => stamp(row.original.finished),
    },
    { accessorKey: "id", header: "任务 ID", size: 308 },
  ]
}
export function satelliteColumns(open: Drill): ColumnDef<Satellite>[] {
  return [
    {
      accessorKey: "name",
      header: "卫星 / 分组",
      cell: ({ row: { original: n } }) => (
        <>
          {n.name}
          <div className="text-xs text-muted-foreground">{n.group}</div>
        </>
      ),
    },
    {
      accessorKey: "online",
      header: "状态",
      size: 96,
      cell: ({ row: { original: n } }) =>
        n.online ? (
          "在线"
        ) : (
          <span className="text-destructive">{n.heartbeat ? "离线" : "未上报"}</span>
        ),
    },
    {
      accessorKey: "depth",
      header: "最近上报积压",
      cell: ({ row: { original: n } }) => (n.heartbeat ? formatNumber(n.depth) : "—"),
    },
    {
      id: "trend",
      header: "队列趋势 / 净变化",
      size: 156,
      cell: ({ row }) => <QueueTrend node={row.original} />,
    },
    {
      accessorKey: "drain_seconds",
      header: "预计清空",
      size: 126,
      cell: ({ row }) => drainTime(row.original),
    },
    {
      accessorKey: "delta",
      header: "积压变化",
      cell: ({ row: { original: n } }) =>
        n.delta == null ? "—" : (n.delta > 0 ? "+" : "") + formatNumber(n.delta),
    },
    { accessorKey: "since", header: "积压开始", cell: ({ row }) => stamp(row.original.since) },
    {
      accessorKey: "heartbeat",
      header: "最后心跳",
      cell: ({ row }) => stamp(row.original.heartbeat),
    },
    {
      accessorKey: "devices",
      header: "启用设备",
      size: 100,
      cell: ({ row: { original: n } }) => (
        <button type="button" className={link} onClick={() => open("devices", "enabled", n.id)}>
          {n.devices} 台
        </button>
      ),
    },
    {
      id: "tasks",
      header: "执行记录",
      size: 100,
      cell: ({ row }) => (
        <button type="button" className={link} onClick={() => open("tasks", "", row.original.id)}>
          查看任务
        </button>
      ),
    },
  ]
}
