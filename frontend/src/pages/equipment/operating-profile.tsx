import { Activity, Layers } from "lucide-react"
import { formatDateTime } from "@/lib/format"
import type { EquipmentInventory, EquipmentMonitoring } from "@/services/assets"
import { formatEquipmentValue } from "./equipment-data"

export function InventorySummary({ inventory }: { inventory: EquipmentInventory }) {
  return (
    <section className="grid grid-cols-12 gap-4 rounded-xl border bg-card p-4">
      <div className="col-span-12 lg:col-span-8">
        <h2 className="flex items-center gap-2 font-semibold">
          <Layers className="size-4 text-primary" />
          在位配置汇总
        </h2>
        <dl className="mt-3 grid grid-cols-2 gap-4">
          {inventory.facts.map((f) => (
            <div key={f.key}>
              <dt className="text-xs text-muted-foreground">{f.label}</dt>
              <dd className="mt-1 font-medium tabular-nums">
                {formatEquipmentValue(f.value, f.unit)}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="col-span-12 border-t pt-3 lg:col-span-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-4">
        <h3 className="text-sm font-semibold">{inventory.breakdown_title}</h3>
        {inventory.breakdown.length ? (
          <dl className="mt-2 space-y-1">
            {inventory.breakdown.map((row) => (
              <div key={row.label} className="flex justify-between gap-2">
                <dt>{row.label}</dt>
                <dd className="tabular-nums">× {row.quantity}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">暂无在位记录</p>
        )}
      </div>
    </section>
  )
}

const scopes = {
  device: "整机",
  sensor: "传感器",
  fan: "风扇",
  port: "端口",
  pool: "存储池",
  array: "阵列",
}
export function MonitoringPanel({ plan }: { plan: EquipmentMonitoring }) {
  return (
    <section aria-label="运行监控" className="rounded-xl border bg-card p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-semibold">
            <Activity className="size-4 text-primary" />
            运行监控
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">计划采集来源 · {plan.planned_source}</p>
        </div>
        <span className="rounded-md bg-muted px-2 py-1 text-xs">
          {plan.status === "connected" ? "已接入" : "待接入采集"}
        </span>
      </header>
      <div className="mt-4 grid grid-cols-12 gap-4">
        {plan.metrics.map((metric) => (
          <div key={metric.key} className="col-span-12 border-t pt-3 md:col-span-4">
            <h3 className="text-sm font-medium">{metric.label}</h3>
            <p className="text-xs text-muted-foreground">
              {scopes[metric.scope]} · {metric.unit}
            </p>
            {metric.readings.length ? (
              <ul>
                {metric.readings.map((reading) => (
                  <li key={reading.subject}>
                    <span>
                      {reading.subject} · {formatEquipmentValue(reading.value, metric.unit)}
                    </span>
                    <p className="text-xs text-muted-foreground">
                      {reading.source} · {formatDateTime(reading.observed_at)}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-muted-foreground">暂无采样</p>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}
