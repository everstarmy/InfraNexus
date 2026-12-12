import { Waypoints } from "lucide-react"
import { components, opticFieldSummary, type Device, type EquipmentProfile } from "./equipment-data"
import { EquipmentWorkspace } from "./workspace"

function optics(d: Device) {
  return components(d, "optical_module")
}

const profile: EquipmentProfile = {
  title: "光纤交换机",
  description: "按交换机核对在位光模块、接口规格与管理入口。",
  category: "fc_switch",
  path: "/assets/fc-switches",
  icon: Waypoints,
  metrics: (d) => [
    ["模块标称速率", opticFieldSummary(optics(d), "speed_mbps")],
    ["光接口类型", opticFieldSummary(optics(d), "connector")],
    ["模块协议", opticFieldSummary(optics(d), "protocol")],
  ],
  groups: (d) => [
    ["光模块规格与数量", optics(d)],
    ["电源与散热", components(d, "power_supply", "fan")],
  ],
}

export default function FCSwitches() {
  return <EquipmentWorkspace profile={profile} />
}
