import { Database } from "lucide-react"
import {
  capacity,
  components,
  equipmentColumn,
  equipmentValue,
  quantity,
  type EquipmentProfile,
} from "./equipment-data"
import { EquipmentWorkspace, Facts, Parts } from "./workspace"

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
  overview: (d) => (
    <>
      <Facts
        values={[
          ["磁盘原始容量", capacity(components(d, "disk"))],
          ["在位磁盘", quantity(components(d, "disk"))],
          ["控制器", quantity(components(d, "controller"))],
          ["配置版本", d.configuration_version],
        ]}
      />
      <div className="grid grid-cols-12 gap-4">
        <div className="col-span-12 lg:col-span-7">
          <Parts title="磁盘型号与介质" groups={components(d, "disk")} />
        </div>
        <div className="col-span-12 lg:col-span-5">
          <Parts title="阵列控制器与接口卡" groups={components(d, "controller", "hba", "nic")} />
        </div>
      </div>
    </>
  ),
}
export default function Storage() {
  return <EquipmentWorkspace profile={profile} />
}
