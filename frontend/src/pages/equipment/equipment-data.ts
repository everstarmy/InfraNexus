import type { ReactNode } from "react"
import type { LucideIcon } from "lucide-react"
import type { AssetDeviceDTO, HardwareGroup } from "@/services/assets"
import type { ColumnDef } from "@/components/data-table"
import { formatBytes } from "@/components/receiving/receiving-meta"

export type Device = AssetDeviceDTO
export interface EquipmentProfile {
  title: string
  description: string
  category: "server" | "storage" | "fc_switch"
  path: string
  icon: LucideIcon
  columns: ColumnDef<Device>[]
  metrics: (device: Device) => [string, string | number][]
  groups: (device: Device) => [string, HardwareGroup[]][]
}

export function formatEquipmentValue(value: number | null, unit: string) {
  if (value == null) return "规格未登记完整"
  return unit === "B"
    ? formatBytes(value).split(" (")[0]
    : value.toLocaleString("zh-CN") + " " + unit
}
export function equipmentValue(d: Device, key: string) {
  const fact = d.equipment?.facts.find((f) => f.key === key)
  return fact ? formatEquipmentValue(fact.value, fact.unit) : "未登记"
}

export function components(device: Device, ...kinds: string[]) {
  return (device.hardware ?? []).filter((group) => kinds.includes(group.kind))
}

export function quantity(groups: HardwareGroup[]) {
  return groups.length ? groups.reduce((sum, group) => sum + group.quantity, 0) : "未登记"
}

export function capacity(groups: HardwareGroup[]) {
  if (!groups.length || groups.some((g) => g.spec.capacity_bytes == null)) return "未登记完整"
  return formatBytes(groups.reduce((sum, g) => sum + g.quantity * g.spec.capacity_bytes!, 0)).split(
    " (",
  )[0]
}

export function addresses(d: Device) {
  return (
    d.management_ips
      ?.map((ip) => (ip.role === "primary_management" ? "主 " : "备 ") + ip.address)
      .join(" / ") || "未登记"
  )
}

export function equipmentColumn(
  id: string,
  header: string,
  value: (d: Device) => ReactNode,
): ColumnDef<Device> {
  return { id, header, cell: ({ row }) => value(row.original) }
}
