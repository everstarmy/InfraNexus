import { Activity, Bell, Network } from "lucide-react"
import { formatDateTime } from "@/lib/format"
import type { EquipmentObservation } from "@/services/assets"
import type { Device } from "./equipment-data"

const healthLabels = {
  healthy: "正常",
  degraded: "降级",
  critical: "严重故障",
  offline: "离线",
  unknown: "未知",
}
const healthDots = {
  healthy: "bg-success",
  degraded: "bg-warning",
  critical: "bg-destructive",
  offline: "bg-destructive",
  unknown: "bg-muted-foreground",
}
const alertLabels = { critical: "严重", warning: "警告", info: "提示" }
const priority = { critical: 0, warning: 1, info: 2 }
const objectLabels: Record<string, string> = {
  port: "交换机端口",
  fabric: "Fabric",
  vsan: "VSAN",
  zone_set: "Zone Set",
  zone: "Zone",
  alias: "别名",
  pool: "存储池",
  volume: "卷 / LUN",
  host: "主机",
  host_group: "主机组",
  mapping: "主机映射",
}

function AlertList({ alerts }: { alerts: NonNullable<EquipmentObservation["alerts"]> }) {
  return (
    <ul className="divide-y">
      {alerts.map((alert, i) => (
        <li key={i} className="flex items-baseline gap-3 py-1.5 text-sm">
          <span
            className={
              alert.level === "critical"
                ? "shrink-0 font-medium text-destructive"
                : "shrink-0 font-medium"
            }
          >
            {alertLabels[alert.level]}
          </span>
          <span className="min-w-0 wrap-anywhere">
            {alert.subject && <strong className="mr-2 font-medium">{alert.subject}</strong>}
            {alert.message}
          </span>
        </li>
      ))}
    </ul>
  )
}
export function OperationsSummary({ device }: { device: Device }) {
  const snapshot = device.observation
  const alerts = snapshot?.alerts?.slice().sort((a, b) => priority[a.level] - priority[b.level])
  return (
    <section aria-label="运行概览" className="grid grid-cols-12 gap-4">
      <div className="col-span-12 rounded-xl border bg-card p-4 md:col-span-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Activity size={16} />
          运行状态
        </h2>
        <p className="mt-2 flex items-center gap-2 text-xl font-semibold">
          <span
            aria-hidden="true"
            className={"size-2.5 rounded-full " + healthDots[snapshot?.health ?? "unknown"]}
          />
          {snapshot ? healthLabels[snapshot.health] : "状态未知"}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {snapshot
            ? snapshot.source + " · 最近采集 " + formatDateTime(snapshot.observed_at)
            : "尚未收到设备采集快照"}
        </p>
      </div>
      <div className="col-span-12 rounded-xl border bg-card p-4 md:col-span-8">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Bell size={16} />
          活动告警 {alerts && <span className="text-muted-foreground">{alerts.length} 条</span>}
        </h2>
        {alerts?.length ? (
          <>
            <AlertList alerts={alerts.slice(0, 2)} />
            {alerts.length > 2 && (
              <details>
                <summary className="cursor-pointer text-xs text-primary">
                  其余 {alerts.length - 2} 条告警
                </summary>
                <AlertList alerts={alerts.slice(2)} />
              </details>
            )}
          </>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">
            {alerts ? "本次采集无活动告警" : "尚未采集告警"}
          </p>
        )}
      </div>
    </section>
  )
}

export function LogicalConfiguration({ device }: { device: Device }) {
  const rows = device.observation?.logical_config
  const fc = device.category === "fc_switch"
  return (
    <section className="space-y-4 rounded-xl border bg-card p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <Network size={16} />
        {fc ? "光纤网络逻辑配置" : "存储阵列逻辑配置"}
      </h2>
      <p className="text-xs text-muted-foreground">
        {fc ? "Fabric、VSAN、Zone Set、Zone 与成员别名" : "存储池、卷 / LUN、主机组与主机映射"}
      </p>
      {rows && device.observation && (
        <p className="text-xs">
          {device.observation.source} · {formatDateTime(device.observation.observed_at)}
        </p>
      )}
      {rows?.length ? (
        <dl className="divide-y">
          {rows.map((row, i) => (
            <div key={i} className="grid grid-cols-12 gap-2 py-3">
              <dt className="col-span-12 font-medium sm:col-span-4">
                <span className="mr-2 text-xs text-muted-foreground">
                  {objectLabels[row.kind] || row.kind}
                </span>
                {row.name}
              </dt>
              <dd className="col-span-12 wrap-anywhere sm:col-span-8">
                <dl className="grid grid-cols-12 gap-3 text-sm">
                  <div className="col-span-12 sm:col-span-6">
                    <dt className="text-xs text-muted-foreground">所属范围</dt>
                    <dd>{row.context || "未上报"}</dd>
                  </div>
                  <div className="col-span-12 sm:col-span-6">
                    <dt className="text-xs text-muted-foreground">
                      {row.kind === "mapping" ? "映射端点" : "成员"}
                    </dt>
                    <dd>
                      {row.members?.length ? (
                        <ul>
                          {row.members.map((member, index) => (
                            <li key={index} className="font-mono">
                              {member}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        "未提供成员"
                      )}
                    </dd>
                  </div>
                  {Object.entries(row.attributes ?? {}).map(([key, value]) => (
                    <div key={key} className="col-span-12 sm:col-span-6">
                      <dt className="text-xs text-muted-foreground">{key}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">
          {rows ? "本次采集未发现逻辑对象" : "尚未采集逻辑配置"}
        </p>
      )}
    </section>
  )
}
