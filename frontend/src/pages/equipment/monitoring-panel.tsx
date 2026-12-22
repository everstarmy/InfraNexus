import { Activity, Cable, Fan, Gauge, HardDrive, Thermometer, Zap } from "lucide-react"
import { formatDateTime } from "@/lib/format"
import type { EquipmentMonitoring } from "@/services/assets"
import { formatEquipmentValue, type Device } from "./equipment-data"

const scopes = {
  device: "整机",
  sensor: "传感器",
  fan: "风扇",
  port: "端口",
  pool: "存储池",
  array: "阵列",
}

const scopeIcons = {
  device: Zap,
  sensor: Thermometer,
  fan: Fan,
  port: Cable,
  pool: HardDrive,
  array: Gauge,
}

export function MonitoringPanel({ plan, device }: { plan: EquipmentMonitoring; device?: Device }) {
  const hasReadings = plan.metrics.some((m) => m.readings.length > 0)
  const connected = plan.status === "connected"
  const lastAttempt = device?.automatic_attempts?.find((a) => a.capability === "performance")
  const previous = !!lastAttempt && lastAttempt.state !== "succeeded"

  return (
    <section
      aria-label="运行监控"
      className="w-full min-w-0 space-y-4 rounded-xl border bg-card p-5"
    >
      <header className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Activity className="size-4 text-primary" />
            运行监控
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">计划采集来源 · {plan.planned_source}</p>
        </div>
        <span
          className={
            "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium " +
            (connected && !previous
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-border bg-muted text-muted-foreground")
          }
        >
          <span
            aria-hidden="true"
            className={
              "size-2 rounded-full " +
              (connected && !previous ? "bg-emerald-500" : "bg-muted-foreground")
            }
          />
          {previous
            ? hasReadings
              ? "本次未更新 · 上次读数"
              : "性能采集未成功"
            : connected
              ? "已接入"
              : "待接入采集"}
        </span>
      </header>

      {!hasReadings && (
        <div className="rounded-lg border border-dashed bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
          暂无采样。请核对性能采集策略及最近自动采集结果。
        </div>
      )}

      <div className="grid grid-cols-12 gap-4">
        {plan.metrics.map((metric) => {
          const ScopeIcon = scopeIcons[metric.scope] || Activity
          const values = metric.readings.map((r) => r.value)
          const max = Math.max(...values)
          const min = Math.min(...values)
          const rated = metric.unit === "W" ? device?.physical_spec?.rated_power_w : undefined
          const scale =
            rated && rated > 0 ? rated : values.length > 1 && max > 0 && min >= 0 ? max : null
          return (
            <div
              key={metric.key}
              className="col-span-12 flex min-w-0 flex-col rounded-xl border bg-background p-4 md:col-span-4"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-sm font-medium">
                    <span className="flex size-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <ScopeIcon className="size-4" />
                    </span>
                    {metric.label}
                  </span>
                  <span className="rounded bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                    {scopes[metric.scope]} · {metric.unit}
                  </span>
                </div>

                {values.length > 0 && (
                  <p className="mt-3 text-2xl font-semibold tabular-nums tracking-tight">
                    {min !== max && formatEquipmentValue(min, metric.unit) + " – "}
                    {formatEquipmentValue(max, metric.unit)}
                  </p>
                )}
              </div>

              {values.length > 0 && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {values.length} 项读数
                  {scale ? (rated ? " · 条形参照额定功率" : " · 条形参照本组最大值") : ""}
                </p>
              )}
              {metric.readings.length ? (
                <ul className="mt-3 max-h-96 space-y-2.5 overflow-y-auto border-t pt-3">
                  {metric.readings.map((reading) => {
                    const pct = scale
                      ? Math.max(0, Math.min(100, (reading.value / scale) * 100))
                      : null
                    return (
                      <li key={reading.subject} className="space-y-1 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="min-w-0 break-all font-medium text-foreground">
                            {reading.subject}
                          </span>
                          <span className="shrink-0 font-mono font-medium">
                            {formatEquipmentValue(reading.value, metric.unit)}
                          </span>
                        </div>
                        {pct != null && (
                          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full rounded-full bg-primary transition-all"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        )}
                        <p className="text-[11px] text-muted-foreground">
                          {reading.source} · {formatDateTime(reading.observed_at)}
                        </p>
                      </li>
                    )
                  })}
                </ul>
              ) : hasReadings ? (
                <p className="mt-4 text-xs text-muted-foreground">暂无采样</p>
              ) : (
                <p className="mt-4 text-xs text-muted-foreground">
                  等待 {plan.planned_source} 上报
                </p>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
