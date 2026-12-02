import { Database } from "lucide-react"
import {
  capacity,
  components,
  equipmentColumn,
  equipmentValue,
  quantity,
  type EquipmentProfile,
} from "./equipment-data"
import { EquipmentWorkspace } from "./workspace"

const profile: EquipmentProfile = {
  title: "存储设备",
  description: "按阵列核对控制器、在位磁盘与已登记的物理容量。",
  category: "storage",
  path: "/assets/storage",
  icon: Database,
  columns: [
    equipmentColumn("controller_cache_bytes", "控制器缓存合计", (d) =>
      equipmentValue(d, "controller_cache_bytes"),
    ),
    equipmentColumn("controllers", "控制器", (d) => quantity(components(d, "controller"))),
    equipmentColumn("disks", "在位磁盘", (d) => quantity(components(d, "disk"))),
    equipmentColumn("raw", "磁盘原始容量", (d) => capacity(components(d, "disk"))),
  ],
  metrics: (d) => [
    ...(!d.equipment?.facts.some((f) => f.key === "disk_raw_bytes")
      ? [["在位磁盘原始容量", capacity(components(d, "disk"))] as [string, string]]
      : []),
    ["配置版本", d.configuration_version],
    ["在位磁盘", quantity(components(d, "disk"))],
    ["控制器", quantity(components(d, "controller"))],
  ],
  groups: (d) => [
    ["磁盘型号与介质", components(d, "disk")],
    ["阵列控制器与接口卡", components(d, "controller", "hba", "nic")],
  ],
}
export default function Storage() {
  return <EquipmentWorkspace profile={profile} />
}
