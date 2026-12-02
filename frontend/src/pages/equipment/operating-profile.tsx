import { Activity, Boxes, Layers } from "lucide-react"
import { formatDateTime } from "@/lib/format"
import { InstalledParts } from "./installed-parts"
import {
  formatBytes,
  MOUNTING_TYPE_LABELS,
  SPEC_FIELD_LABELS,
} from "@/components/receiving/receiving-meta"
import type { EquipmentMonitoring } from "@/services/assets"
import { formatEquipmentValue, type Device, type EquipmentProfile } from "./equipment-data"

function SpecFields({ spec }: { spec: Record<string, unknown> }) {
  return (
    <dl className="mt-2 grid grid-cols-12 gap-x-6 gap-y-2 text-xs">
      {Object.entries(spec)
        .filter(([field, v]) => field !== "schema_version" && v != null && v !== "")
        .map(([field, v]) => (
          <div key={field} className="col-span-6 sm:col-span-4">
            <dt className="text-muted-foreground">
              {(SPEC_FIELD_LABELS[field] || field).replace(" (GB)", "")}
            </dt>
            <dd className="mt-0.5">
              {field.endsWith("_bytes") && typeof v === "number"
                ? formatBytes(v)
                : typeof v === "boolean"
                  ? v
                    ? "是"
                    : "否"
                  : String(v)}
            </dd>
          </div>
        ))}
    </dl>
  )
}

export function InventorySummary({
  device,
  profile,
}: {
  device: Device
  profile: EquipmentProfile
}) {
  const inventory = device.equipment
  const metrics: [string, string | number][] = [
    ...profile.metrics(device),
    ...(inventory?.facts ?? []).map((f): [string, string] => [
      f.label,
      formatEquipmentValue(f.value, f.unit),
    ]),
  ]
  const known = metrics.filter(([, value]) => !String(value).includes("未登记"))
  const missing = metrics.filter(([, value]) => String(value).includes("未登记"))
  const rows = inventory?.breakdown ?? []
  const total = rows.reduce((sum, row) => sum + row.quantity, 0)
  const groups = profile.groups(device).filter(([, items]) => items.length)
  const included = new Set(groups.flatMap(([, items]) => items.map((g) => g.revision_id)))
  const other = (device.hardware ?? []).filter((g) => !included.has(g.revision_id))
  if (other.length) groups.push(["其他在位组件", other])
  return (
    <div className="grid grid-cols-12 gap-4">
      <div className="col-span-12 min-w-0">
        <InstalledParts device={device} key={device.id + ":" + device.configuration_version} />
      </div>
      <section className="col-span-12 min-w-0 rounded-xl border bg-card p-5 lg:col-span-8">
        <h2 className="mb-4 flex items-center gap-2 font-semibold">
          <Boxes size={17} className="text-primary" />
          组件型号与完整规格
        </h2>
        {groups.map(([title, items]) => (
          <div key={title} className="mb-4 last:mb-0">
            <h3 className="rounded bg-muted px-3 py-2 text-xs font-semibold text-muted-foreground">
              {title}
            </h3>
            <ul className="divide-y">
              {items.map((group) => (
                <li key={group.revision_id} className="flex justify-between gap-4 px-3 py-3">
                  <div className="min-w-0 flex-1 wrap-anywhere">
                    <strong className="font-medium">{group.name}</strong>
                    <SpecFields spec={group.spec} />
                  </div>
                  <span className="shrink-0 font-mono">× {group.quantity}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {!groups.length && <p className="py-3 text-muted-foreground">尚未登记在位组件。</p>}
      </section>
      <section className="col-span-12 self-start rounded-xl border bg-card p-5 lg:col-span-4">
        <h2 className="font-semibold">整机物理规格</h2>
        {device.physical_spec ? (
          <SpecFields
            spec={{
              ...device.physical_spec.spec,
              安装形式:
                MOUNTING_TYPE_LABELS[device.physical_spec.mounting_type] ||
                device.physical_spec.mounting_type,
              "高度（U）": device.physical_spec.height_u,
              rated_power_w:
                device.physical_spec.rated_power_w ?? device.physical_spec.spec.rated_power_w,
            }}
          />
        ) : (
          <p className="mt-2 text-muted-foreground">尚未登记整机规格</p>
        )}
      </section>
      <details className="col-span-12 rounded-xl border bg-card p-4">
        <summary className="cursor-pointer font-medium">在位配置汇总</summary>{" "}
        <section className="col-span-12 rounded-xl border bg-card p-5">
          <h2 className="flex items-center gap-2 font-semibold">
            <Layers size={16} className="text-primary" />
            配置总量
          </h2>
          {known.length > 0 && (
            <dl className="mt-5 grid grid-cols-12 gap-y-5">
              {known.map(([name, value]) => (
                <div key={name} className="col-span-6 border-l border-border pl-3 md:col-span-3">
                  <dt className="text-xs text-muted-foreground">{name}</dt>
                  <dd className="mt-1 text-lg font-semibold tabular-nums tracking-tight wrap-anywhere">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {missing.length > 0 && (
            <details className="mt-4 border-t pt-3 text-xs text-muted-foreground">
              <summary className="cursor-pointer">待补齐的规格（{missing.length} 项）</summary>
              <p className="mt-2">{missing.map(([name]) => name).join("、")}</p>
            </details>
          )}
        </section>
        <section className="col-span-12 self-start rounded-xl border bg-card p-5 lg:col-span-4">
          <h2 className="font-semibold">{inventory?.breakdown_title || "组件分布"}</h2>
          {rows.length ? (
            <dl className="mt-4 space-y-4">
              {rows.map((row) => (
                <div key={row.label}>
                  <div className="mb-2 flex justify-between gap-2">
                    <dt>{row.label}</dt>
                    <dd className="font-mono">{row.quantity}</dd>
                  </div>
                  <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{ width: (total ? (100 * row.quantity) / total : 0) + "%" }}
                    />
                  </div>
                </div>
              ))}
            </dl>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">暂无可统计的组件。</p>
          )}
        </section>
      </details>
    </div>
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
      {!plan.metrics.some((m) => m.readings.length) && (
        <p className="mt-4 rounded-lg bg-muted px-4 py-3 text-sm text-muted-foreground">暂无采样</p>
      )}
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
            ) : plan.metrics.some((m) => m.readings.length) ? (
              <p className="text-sm text-muted-foreground">暂无采样</p>
            ) : null}
          </div>
        ))}
      </div>
    </section>
  )
}
