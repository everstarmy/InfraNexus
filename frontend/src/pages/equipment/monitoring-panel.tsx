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

function metricFillPercent(key: string, value: number, unit: string, device?: Device): number | null {
  if (key === "inlet_temperature" || unit === "°C") {
    return Math.min(100, Math.max(4, Math.round((value / 50) * 100)))
  }
  if (key === "system_power" || unit === "W") {
    const rated = device?.physical_spec?.rated_power_w || 1200
    return Math.min(100, Math.max(4, Math.round((value / rated) * 100)))
  }
  if (key === "fan_speed" || unit === "RPM") {
    return Math.min(100, Math.max(4, Math.round((value / 15000) * 100)))
  }
  if (key === "io_latency" || unit === "ms") {
    return Math.min(100, Math.max(4, Math.round((value / 20) * 100)))
  }
  return null
}

export function MonitoringPanel({
  plan,
  device,
}: {
  plan: EquipmentMonitoring
  device?: Device
}) {
  const hasReadings = plan.metrics.some((m) => m.readings.length > 0)
  const connected = plan.status === "connected"

  return (
    <section aria-label="运行监控" className="w-full min-w-0 space-y-4 rounded-xl border bg-card p-5">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Activity className="size-4 text-primary" />
            运行监控
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            计划采集来源 · {plan.planned_source}
          </p>
        </div>
        <span
          className={
            "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium " +
            (connected
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-border bg-muted text-muted-foreground")
          }
        >
          <span
            aria-hidden="true"
            className={"size-2 rounded-full " + (connected ? "bg-emerald-500" : "bg-muted-foreground")}
          />
          {connected ? "已接入" : "待接入采集"}
        </span>
      </header>

      {!hasReadings && (
        <div className="rounded-lg border border-dashed bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
          暂无采样 — 待接入自动化采集探针后，各传感器的实时读数、速率与时延将按指标独立呈现。
        </div>
      )}

      <div className="grid grid-cols-12 gap-4">
        {plan.metrics.map((metric) => {
          const ScopeIcon = scopeIcons[metric.scope] || Activity
          const primaryReading = metric.readings[0]
          return (
            <div
              key={metric.key}
              className="col-span-12 flex flex-col justify-between rounded-xl border bg-background p-4 md:col-span-4"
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

                {primaryReading && (
                  <p className="mt-3 text-2xl font-semibold tabular-nums tracking-tight">
                    {formatEquipmentValue(primaryReading.value, metric.unit)}
                  </p>
                )}
              </div>

              {metric.readings.length ? (
                <ul className="mt-3 space-y-2.5 border-t pt-3">
                  {metric.readings.map((reading) => {
                    const pct = metricFillPercent(metric.key, reading.value, metric.unit, device)
                    return (
                      <li key={reading.subject} className="space-y-1 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-foreground">{reading.subject}</span>
                          <span className="font-mono font-medium">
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
                <p className="mt-4 text-xs text-muted-foreground">等待 {plan.planned_source} 上报</p>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
