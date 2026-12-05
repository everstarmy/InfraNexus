import { Server } from "lucide-react"
import { capacity, components, quantity, type EquipmentProfile } from "./equipment-data"
import { EquipmentWorkspace } from "./workspace"

const profile: EquipmentProfile = {
  title: "服务器",
  description: "按主机核对计算资源、管理地址与当前装机配置。",
  category: "server",
  path: "/assets/servers",
  icon: Server,
  metrics: (d) => [
    ["处理器数量", quantity(components(d, "cpu"))],
    ["装机内存", capacity(components(d, "memory"))],
    ["在位磁盘", quantity(components(d, "disk"))],
    ["HBA 卡", quantity(components(d, "hba"))],
  ],
  groups: (d) => [
    ["计算与内存配置", components(d, "cpu", "memory")],
    ["磁盘与网络适配器", components(d, "disk", "controller", "nic", "hba")],
  ],
}

export default function Servers() {
  return <EquipmentWorkspace profile={profile} />
}
