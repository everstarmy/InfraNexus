import { formatDateTime } from "@/lib/format"
import type { Device } from "./equipment-data"

export function probeFailed(device: Device) {
  return (
    device.panel_samples?.some((s) => s.capability === "probe" && s.state === "failed") ||
    device.observation?.health === "offline"
  )
}

export function PanelEvidence({ device }: { device: Device }) {
  const obs = device.observation
  const ports = obs?.logical_config?.filter((o) => o.kind === "port") ?? []
  const licensed = ports.filter((o) => o.attributes?.["pod-license-status"] === "true").length
  const unknown = ports.filter((o) => o.attributes?.["pod-license-status"] == null).length
  const board = obs?.system_info?.["blade.0"]
  const failed = probeFailed(device)
  if (!device.panel_samples?.length && !obs?.sample_times && !failed && !board) return null
  return (
    <div className="space-y-2 rounded-lg bg-muted/40 p-3 text-xs">
      {failed && (
        <p role="status" className="font-medium text-destructive">
          最近探测失败或设备已离线，以下保留上次读数，当前链路状态未知。
        </p>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {obs?.firmware && <strong>FOS {obs.firmware}</strong>}
        {board && (
          <span>
            槽位 0 · {board} · {obs?.system_info?.["blade.0.state"] || "状态未知"}
          </span>
        )}
        {ports.length > 0 && (
          <span>
            POD 授权 {licensed} / {ports.length} 口{unknown > 0 && ` · ${unknown} 口未知`}
          </span>
        )}
      </div>
      <dl aria-label="采集批次" className="grid grid-cols-12 gap-2">
        {(["configuration", "performance", "probe"] as const).map((cap, i) => {
          const sample = device.panel_samples?.find((s) => s.capability === cap)
          const at =
            cap === "probe"
              ? sample?.at
              : (obs?.sample_times?.[cap] ??
                (!obs?.sample_times && obs?.source === "Brocade FOS REST"
                  ? obs.observed_at
                  : undefined))
          const batch =
            sample && at && Date.parse(sample.at) === Date.parse(at) ? sample : undefined
          return (
            <div key={cap} className="col-span-12 space-y-1 sm:col-span-4">
              <dt className="text-muted-foreground">
                {["配置", "性能", "连通性探测"][i]}
                {batch && cap === "probe" && (batch.state === "failed" ? " · 失败" : " · 成功")}
                {batch?.priority != null && ` · 入口优先级 ${batch.priority}`}
              </dt>
              <dd className="tabular-nums">{at ? formatDateTime(at) : "暂无记录"}</dd>
              {batch && (
                <dd title={batch.task_id} className="font-mono text-muted-foreground">
                  批次 {batch.task_id.slice(0, 8)}
                </dd>
              )}
            </div>
          )
        })}
      </dl>
    </div>
  )
}

export function PortReadings({
  device,
  slot,
  port,
}: {
  device: Device
  slot: number
  port: number
}) {
  const obs = device.observation
  if (!obs?.metrics && !obs?.sample_times) return null
  const subject = slot + "/" + port
  const values = obs.metrics?.filter((m) => m.subject === subject) ?? []
  const at = obs.sample_times?.performance ?? (!obs.sample_times ? obs.observed_at : undefined)
  const reading = (key: string) => {
    const rows = values.filter((m) => m.key === key)
    return rows.length === 1 ? rows[0].value : undefined
  }
  const rate = reading("port_rx_rate")
  const items = [
    ["接收速率" + (rate == null ? "原值" : "（Mbps）"), rate ?? reading("fos_in_rate_raw")],
    ["CRC 累计", reading("port_crc_errors")],
    ["接收光功率原值", reading("fos_rx_power_raw")],
    ["发送光功率原值", reading("fos_tx_power_raw")],
  ] as const
  return (
    <div className="col-span-12 border-t pt-3" aria-label="端口性能快照" role="group">
      <p className="mb-2 font-medium">
        端口 {subject} · {at ? formatDateTime(at) : "暂无性能采样"}
      </p>
      <dl className="grid grid-cols-12 gap-2">
        {items.map(([label, value]) => (
          <div key={label} className="col-span-6 sm:col-span-3">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums wrap-anywhere">
              {value ?? "未知"}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
