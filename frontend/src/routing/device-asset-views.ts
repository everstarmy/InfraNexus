import { Database, HardDrive, Server, Waypoints, type LucideIcon } from "lucide-react"
import type { AssetDeviceCategory } from "@/services/assets"

interface DeviceAssetView {
  title: string
  tableTitle: string
  description: string
  icon: LucideIcon
  tableId: string
  category?: AssetDeviceCategory
}

export const deviceAssetViews: Record<string, DeviceAssetView> = {
  "/assets/devices": {
    title: "设备资产",
    tableTitle: "设备实物资产",
    description: "查看已验收的设备，追溯采购订单、验收基线和配置变更。",
    icon: HardDrive,
    tableId: "asset-devices",
  },
  "/assets/servers": {
    title: "服务器",
    tableTitle: "服务器资产",
    description: "查看当前装机硬件、管理地址、设备位置和维保。",
    icon: Server,
    tableId: "asset-servers",
    category: "server",
  },
  "/assets/storage": {
    title: "存储设备",
    tableTitle: "存储资产",
    description: "查看存储设备的型号、装机配置、位置与维保。",
    icon: Database,
    tableId: "asset-storage",
    category: "storage",
  },
  "/assets/fc-switches": {
    title: "光纤交换机",
    tableTitle: "光纤交换机资产",
    description: "查看光纤交换机的型号、装机配置、位置与维保。",
    icon: Waypoints,
    tableId: "asset-fc-switches",
    category: "fc_switch",
  },
}

export function equipmentDetailPath(
  category?: string | null,
  id?: string | null,
): string | null {
  if (!id) return null
  switch (category) {
    case "server":
      return `/assets/servers/${id}`
    case "storage":
      return `/assets/storage/${id}`
    case "fc_switch":
      return `/assets/fc-switches/${id}`
    default:
      return null
  }
}
