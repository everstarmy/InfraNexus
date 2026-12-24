import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts"
import { ChartLine } from "lucide-react"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Input } from "@/components/ui/input"
import { getMetricSeries, type MetricBucket } from "@/services/metric-history"
import { getErrorMessage } from "@/lib/api-error"
import type { Device } from "./equipment-data"

const switchMetrics: Record<string, string> = {
  online_ports: "在线端口（口）",
  port_rx_rate: "接收速率（Mbps）",
  port_crc_errors: "CRC 累计（次）",
  port_crc_delta: "CRC 增量（次）",
  fos_in_rate_raw: "接收速率原值",
  fos_rx_power_raw: "接收光功率原值",
  fos_tx_power_raw: "发送光功率原值",
}
const tiers: Record<string, string> = {
  auto: "自动精度",
  raw: "原始",
  "5m": "5 分钟",
  "1h": "小时",
  "1d": "天",
}
const windows: Record<string, string> = {
  hour: "最近 1 小时",
  day: "最近 24 小时",
  week: "最近 7 天",
  month: "最近 30 天",
  year: "最近 1 年",
  five: "最近 5 年",
}
function bounds(span: string, end: string) {
  const to = end ? new Date(end) : new Date()
  const from = new Date(to)
  if (span === "year" || span === "five")
    from.setUTCFullYear(from.getUTCFullYear() - (span === "year" ? 1 : 5))
  else
    from.setTime(to.getTime() - ({ hour: 1, day: 24, week: 168, month: 720 }[span] ?? 24) * 3600000)
  return { from: from.toISOString(), to: to.toISOString() }
}
const number = (v: number | null) =>
  v == null ? "—" : v.toLocaleString(undefined, { maximumFractionDigits: 4 })
function chartData(points: MetricBucket[]) {
  return points.flatMap((p, j) => {
    const x = Date.parse(p.time)
    const current = { x, value: p.value, point: p }
    if (!p.gap || j === 0) return [current]
    return [{ x: (Date.parse(points[j - 1].time) + x) / 2, value: null, point: p }, current]
  })
}
export default function MetricHistory({ device }: { device: Device }) {
  const server = device.category === "server"
  const storage = device.category === "storage"
  const names: Record<string, string> = server
    ? {
        system_power: "整机功耗（W）",
        inlet_temperature: "进风温度（°C）",
        temperature: "温度传感器（°C）",
        fan_speed: "风扇转速（RPM）",
      }
    : storage
      ? { pool_free_bytes: "存储池可用容量（TiB）" }
      : switchMetrics
  const [selected, setSelected] = useState(Object.keys(names)[0])
  const wholeDevice = selected === "online_ports" || selected === "system_power"
  const subjectLabel = server ? "传感器标识" : storage ? "存储池标识" : "端口名称"
  const matches = (key: string) =>
    key === selected || (selected === "port_crc_delta" && key === "port_crc_errors")
  const [port, setPort] = useState<string>()
  const [span, setSpan] = useState("day")
  const [tier, setTier] = useState("auto")
  const [end, setEnd] = useState("")
  const readings = device.observation?.metrics ?? []
  const ports = [
    ...new Set(
      [
        ...readings.filter((v) => matches(v.key)).map((v) => v.subject),
        ...(device.monitoring?.metrics
          .filter((m) => matches(m.key))
          .flatMap((m) => m.readings.map((r) => r.subject)) ?? []),
      ].filter((s) => s && (s !== "device" || server || storage)),
    ),
  ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const subject = wholeDevice ? "device" : (port ?? ports[0] ?? "")
  const query = useQuery({
    queryKey: ["metric-history", device.id, subject, selected, span, end, tier],
    enabled: !!subject,
    retry: false,
    refetchInterval: end ? false : 60000,
    queryFn: async ({ signal }) =>
      (
        await getMetricSeries(
          device.id,
          { ...bounds(span, end), key: selected, tier, subject },
          signal,
        )
      ).data,
  })
  const series = query.data
  const scale = (v: number | null) => (v == null ? null : v / 1024 ** 4)
  const points = (series?.points ?? []).map((p) =>
    storage
      ? {
          ...p,
          value: scale(p.value),
          min: scale(p.min),
          max: scale(p.max),
          first: scale(p.first),
          last: scale(p.last),
          sum: scale(p.sum),
        }
      : p,
  )
  const plotted = chartData(points)
  const valid = points.filter((p) => p.value != null)
  const latest = valid.at(-1)
  const gaps = points.filter((p) => p.gap).length
  if (series && !series.enabled)
    return (
      <p className="mb-4 rounded-xl border p-4 text-sm text-muted-foreground">
        中心未启用时序存储，当前仅显示最新采样。
      </p>
    )
  return (
    <section aria-label="性能历史" className="mb-4 min-w-0 space-y-4 rounded-xl border bg-card p-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-semibold">
          <ChartLine className="size-4 text-primary" />
          性能历史
        </h2>
        {series && (
          <span className="text-xs text-muted-foreground">
            {tiers[series.tier]} · {valid.length} 个有效点 · {gaps} 个断点
          </span>
        )}
      </header>
      <div className="flex flex-wrap items-end gap-2">
        <Select
          items={names}
          value={selected}
          onValueChange={(next) => {
            if (!next) return
            setSelected(next)
            setPort(undefined)
          }}
        >
          <SelectTrigger aria-label="历史指标" className="min-w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(names).map(([k, v]) => (
              <SelectItem key={k} value={k}>
                {v}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {!wholeDevice && (
          <div>
            <Input
              aria-label={subjectLabel}
              placeholder={subjectLabel}
              value={subject}
              list="metric-port-options"
              onChange={(e) => setPort(e.target.value)}
            />
            <datalist id="metric-port-options">
              {ports.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </div>
        )}
        <Select
          items={windows}
          value={span}
          onValueChange={(next) => next && setSpan(next)}
        >
          <SelectTrigger aria-label="历史时间范围" className="min-w-28">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(windows).map(([k, v]) => (
              <SelectItem key={k} value={k}>
                {v}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          items={tiers}
          value={tier}
          onValueChange={(next) => next && setTier(next)}
        >
          <SelectTrigger aria-label="历史精度" className="min-w-24">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(tiers).map(([k, v]) => (
              <SelectItem key={k} value={k}>
                {v}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <label className="space-y-1 text-xs text-muted-foreground">
          截至（留空为现在）
          <Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
        </label>
      </div>
      {query.error ? (
        <p role="alert" className="text-sm text-destructive">
          {getErrorMessage(query.error)}
        </p>
      ) : !subject ? (
        <p>请选择或输入{subjectLabel}。</p>
      ) : query.isPending ? (
        <p role="status">正在查询历史采样…</p>
      ) : !latest ? (
        <p className="py-8 text-center text-sm text-muted-foreground">该时段暂无有效采样</p>
      ) : (
        <>
          <div className="grid grid-cols-12 gap-4 border-y py-3">
            {[
              [
                "最近有效值",
                number(
                  selected === "port_crc_delta" ? latest.value : (latest.last ?? latest.value),
                ),
              ],
              ["最低", number(Math.min(...valid.map((p) => p.min ?? p.value!)))],
              ["最高", number(Math.max(...valid.map((p) => p.max ?? p.value!)))],
              ["有效样本", valid.reduce((total, p) => total + p.count, 0).toLocaleString()],
            ].map(([label, value]) => (
              <div key={label} className="col-span-6 md:col-span-3">
                <div className="text-xs text-muted-foreground">{label}</div>
                <div className="text-lg font-semibold tabular-nums">{value}</div>
              </div>
            ))}
          </div>
          <div className="h-64 min-w-0 text-xs text-muted-foreground">
            <ResponsiveContainer
              width="100%"
              height="100%"
              minWidth={0}
              initialDimension={{ width: 600, height: 256 }}
            >
              <LineChart data={plotted} margin={{ left: 0, right: 18, top: 8, bottom: 4 }}>
                <CartesianGrid stroke="var(--border)" vertical={false} />
                <XAxis
                  dataKey="x"
                  type="number"
                  scale="time"
                  domain={[Date.parse(series!.from), Date.parse(series!.to)]}
                  tickFormatter={(v) =>
                    new Date(v).toLocaleString(
                      undefined,
                      span === "hour" || span === "day"
                        ? { hour: "2-digit", minute: "2-digit" }
                        : {
                            month: "numeric",
                            day: "numeric",
                            year: span === "five" ? "2-digit" : undefined,
                          },
                    )
                  }
                  minTickGap={30}
                  stroke="currentColor"
                />
                <YAxis width={62} tickFormatter={(v) => number(v)} stroke="currentColor" />
                <Tooltip
                  content={({ active, payload }) => {
                    const p = payload?.[0]?.payload?.point as MetricBucket | undefined
                    if (!active || !p) return null
                    return (
                      <div className="space-y-1 rounded-lg border bg-popover p-3 text-popover-foreground shadow-sm">
                        <div>{new Date(p.time).toLocaleString()}</div>
                        <div>
                          {names[selected]} · {number(p.value)}
                        </div>
                        <div>
                          {p.count} 个样本 · 覆盖 {Math.round(p.coverage * 100)}%
                        </div>
                        {series?.tier !== "raw" && (
                          <>
                            <div>
                              最低 {number(p.min)} ·{" "}
                              {p.min_at && new Date(p.min_at).toLocaleString()}
                            </div>
                            <div>
                              最高 {number(p.max)} ·{" "}
                              {p.max_at && new Date(p.max_at).toLocaleString()}
                            </div>
                          </>
                        )}
                        {p.reset && <div>计数器回退，重新建立基线</div>}
                      </div>
                    )
                  }}
                />
                <Line
                  dataKey="value"
                  name={names[selected]}
                  type="linear"
                  connectNulls={false}
                  stroke="var(--primary)"
                  strokeWidth={2}
                  isAnimationActive={false}
                  dot={valid.length < 80 || gaps > 0 ? { r: 2 } : false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="text-xs text-muted-foreground">
            {server || storage ? "缺测处断线。" : "缺测和计数器回退处断线。"}
            {selected === "port_crc_delta"
              ? "增量仅累计连续有效区间。"
              : series?.tier !== "raw"
                ? "曲线按有效样本加权平均。"
                : ""}
            {selected.endsWith("_raw") ? "设备未确认单位，按原值显示。" : ""}
          </p>
        </>
      )}
    </section>
  )
}
