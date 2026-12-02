import { ArrowUpRight, MapPin } from "lucide-react"
import { Link } from "react-router-dom"
import { AssetStatusBadge } from "@/components/receiving/receiving-meta"
import type { Device, EquipmentProfile } from "./equipment-data"
import "./equipment.css"

export function EquipmentHeader({
  profile,
  device,
  search,
}: {
  profile: EquipmentProfile
  device?: Device
  search: string
}) {
  const Icon = profile.icon
  return (
    <header className="equipment-cover" data-category={profile.category}>
      <div className="relative z-10 min-w-0">
        <div className="flex items-center gap-3 text-sm">
          <Icon size={17} />
          {device ? profile.title : "设备管理"}
          {device && <AssetStatusBadge state={device.lifecycle_state} />}
        </div>
        <h1 className="my-3 text-2xl font-semibold tracking-tight wrap-anywhere md:text-4xl">
          {device ? device.model_name || device.asset_code : profile.title}
        </h1>
        {device ? (
          <>
            <p className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
              {device.manufacturer_name && <span>{device.manufacturer_name}</span>}
              <span className="font-mono">SN · {device.serial_number || "未登记"}</span>
            </p>
            {device.location_path && (
              <p className="mt-3 flex items-start gap-2 text-xs">
                <MapPin size={14} className="shrink-0" />
                {device.location_path}
              </p>
            )}
          </>
        ) : (
          <p className="text-sm">{profile.description}</p>
        )}
      </div>
      <div className="equipment-drawing" aria-hidden="true">
        <div className="chassis">
          <div className="chassis-face">
            {Array.from(
              {
                length:
                  profile.category === "storage" ? 16 : profile.category === "fc_switch" ? 12 : 8,
              },
              (_, i) => (
                <i key={i} />
              ),
            )}
          </div>
        </div>
        <small>设备类型示意</small>
      </div>
      <div className="equipment-cover-footer">
        {device && (
          <span className="min-w-0 break-all text-xs">
            资产编码 <span className="ml-2 font-mono">{device.asset_code}</span>
          </span>
        )}
        <Link
          to={device ? "/assets/devices/" + device.id : profile.path + "/operations" + search}
          state={device ? { deviceAssetList: profile.path + search } : undefined}
          className="inline-flex items-center gap-1 text-xs font-medium hover:underline"
        >
          {device ? "资产档案与业务记录" : "高级筛选与批量操作"}
          <ArrowUpRight size={14} />
        </Link>
      </div>
    </header>
  )
}
