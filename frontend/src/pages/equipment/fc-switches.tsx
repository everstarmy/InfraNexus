import { Waypoints } from "lucide-react"
import {
  addresses,
  components,
  equipmentColumn,
  equipmentValue,
  quantity,
  type Device,
  type EquipmentProfile,
} from "./equipment-data"
import { EquipmentWorkspace, Facts, Parts } from "./workspace"

function optics(d: Device) {
  return components(d, "optical_module")
}
function opticSpec(d: Device, field: "speed_mbps" | "connector" | "protocol") {
  const values = optics(d)
    .map((g) => g.spec[field])
    .filter((v) => v != null && v !== "")
  return (
    [...new Set(values)].map((v) => (field === "speed_mbps" ? v + " Mbps" : v)).join(" / ") ||
    "未登记"
  )
}
const profile: EquipmentProfile = {
  title: "光纤交换机",
  description: "按交换机核对在位光模块、接口规格与管理入口。",
  category: "fc_switch",
  path: "/assets/fc-switches",
  icon: Waypoints,
  columns: [
    equipmentColumn("power_supplies", "在位电源", (d) => equipmentValue(d, "power_supplies")),
    equipmentColumn("optics", "在位光模块", (d) => quantity(optics(d))),
    equipmentColumn("speed", "模块标称速率", (d) => opticSpec(d, "speed_mbps")),
    equipmentColumn("connector", "光接口类型", (d) => opticSpec(d, "connector")),
    equipmentColumn("mgmt", "管理地址", addresses),
  ],
  overview: (d) => (
    <>
      <Facts
        values={[
          ["在位光模块", quantity(optics(d))],
          ["模块标称速率", opticSpec(d, "speed_mbps")],
          ["光接口类型", opticSpec(d, "connector")],
          ["模块协议", opticSpec(d, "protocol")],
        ]}
      />
      <div className="grid grid-cols-12 gap-4">
        <div className="col-span-12 lg:col-span-8">
          <Parts title="光模块规格与数量" groups={optics(d)} />
        </div>
        <div className="col-span-12 lg:col-span-4">
          <Parts title="电源与散热" groups={components(d, "power_supply", "fan")} />
        </div>
      </div>
    </>
  ),
}
export default function FCSwitches() {
  return <EquipmentWorkspace profile={profile} />
}
