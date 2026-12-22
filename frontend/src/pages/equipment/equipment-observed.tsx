import type { Device } from "./equipment-data"
import { formatBytes } from "@/components/receiving/receiving-meta"
import { formatDateTime } from "@/lib/format"

const server = [
  ["inventory.cpu", "处理器"],
  ["memory_gib", "内存（GiB）"],
  ["inventory.memory", "内存条"],
  ["inventory.disk", "物理盘"],
  ["inventory.raid", "RAID 控制器"],
  ["inventory.raid_volume", "逻辑盘"],
  ["inventory.nic", "以太网卡"],
  ["inventory.ethernet_port", "以太网端口"],
  ["inventory.power-supply", "电源"],
  ["inventory.fan", "风扇"],
  ["inventory.temperature", "有效温度读数"],
  ["hba_wwpn", "HBA WWPN"],
]
const array = [
  ["inventory.controller", "控制器"],
  ["inventory.disk", "磁盘"],
  ["inventory.fc_port", "FC 端口"],
  ["inventory.pool", "存储池"],
  ["pool_raw_bytes", "池原始容量"],
  ["pool_total_bytes", "池总容量"],
  ["pool_used_bytes", "池已用容量"],
  ["pool_free_bytes", "池空闲容量"],
]
export function ObservedEquipment({ device }: { device: Device }) {
  const obs = device.observation
  const info = obs?.system_info
  const isServer = device.category === "server" && obs?.source === "h3c.redfish"
  if (
    !obs || !info ||
    (!isServer && !(device.category === "storage" && obs?.source === "huawei.oceanstor"))
  )
    return null
  const volumes = obs.logical_config?.filter((r) => r.kind === "raid_volume") ?? []
  return (
    <section aria-label="采集清单" className="mb-4 space-y-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">{info.model} · 采集清单</h2>
        <span className="text-xs text-muted-foreground">
          {isServer ? "BIOS" : "系统版本"} {obs.firmware || "未知"} ·{" "}
          {formatDateTime(obs.sample_times?.configuration ?? obs.observed_at)}
        </span>
      </div>
      <dl className="grid grid-cols-12 gap-3">
        {(isServer ? server : array).map(([key, label]) => {
          const value = info[key]
          return (
            <div className="col-span-6 min-w-0 sm:col-span-3" key={key}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="mt-1 text-sm font-semibold tabular-nums wrap-anywhere" title={value}>
                {!value || value === "unknown"
                  ? "未知"
                  : key.endsWith("_bytes")
                    ? formatBytes(Number(value)).split(" (")[0]
                    : value}
              </dd>
            </div>
          )
        })}
      </dl>
      {volumes.length > 0 && (
        <div className="grid grid-cols-12 gap-3">
          {volumes.map((v) => (
            <div
              key={v.name}
              className="col-span-12 rounded-lg bg-muted/40 p-3 text-xs wrap-anywhere md:col-span-6"
            >
              <strong>{v.name}</strong> · {v.attributes?.raid_level || "级别未知"} ·{" "}
              {v.attributes?.capacity_bytes
                ? formatBytes(Number(v.attributes.capacity_bytes))
                : "容量未知"}
              <p className="mt-1 text-muted-foreground">成员盘 {v.members.join("、") || "未知"}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
