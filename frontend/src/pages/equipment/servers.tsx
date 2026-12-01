import { Server } from "lucide-react"
import {
  addresses,
  capacity,
  components,
  equipmentColumn,
  equipmentValue,
  quantity,
  type EquipmentProfile,
} from "./equipment-data"
import { EquipmentWorkspace, Facts, Parts } from "./workspace"

const profile: EquipmentProfile = {
  title: "服务器",
  description: "按主机核对计算资源、管理地址与当前装机配置。",
  category: "server",
  path: "/assets/servers",
  icon: Server,
  columns: [
    equipmentColumn("cpu_cores", "物理核心", (d) => equipmentValue(d, "cpu_cores")),
    equipmentColumn(
      "cpu",
      "处理器",
      (d) =>
        components(d, "cpu")
          .map((g) => g.name + " × " + g.quantity)
          .join(" / ") || "未登记",
    ),
    equipmentColumn("ram", "装机内存", (d) => capacity(components(d, "memory"))),
    equipmentColumn("bmc", "管理地址", addresses),
  ],
  overview: (d) => (
    <>
      <Facts
        values={[
          ["处理器数量", quantity(components(d, "cpu"))],
          ["装机内存", capacity(components(d, "memory"))],
          ["在位磁盘", quantity(components(d, "disk"))],
          ["HBA 卡", quantity(components(d, "hba"))],
        ]}
      />
      <div className="grid grid-cols-12 gap-4">
        <div className="col-span-12 lg:col-span-6">
          <Parts title="计算与内存配置" groups={components(d, "cpu", "memory")} />
        </div>
        <div className="col-span-12 lg:col-span-6">
          <Parts
            title="磁盘与网络适配器"
            groups={components(d, "disk", "controller", "nic", "hba")}
          />
        </div>
      </div>
    </>
  ),
}
export default function Servers() {
  return <EquipmentWorkspace profile={profile} />
}
