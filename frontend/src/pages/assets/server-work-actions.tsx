import { useNavigate } from "react-router-dom"
import { Button } from "@/components/ui/button"
import type { AssetDeviceDTO } from "@/services/assets"
import { workOrderKinds, type MountPlanItem, type WorkOrderKind } from "@/services/work-orders"

function isRackMountable(device: AssetDeviceDTO) {
  const height = device.mounted_height_u ?? device.physical_spec?.height_u ?? 0
  return device.physical_spec?.mounting_type === "rack" && height >= 1 && height <= 100
}

export function getWorkOrderAvailability(
  devices: AssetDeviceDTO[],
  allowChanges: boolean,
): {
  kinds: WorkOrderKind[]
  available: Record<WorkOrderKind, boolean>
  allRackMountable: boolean
  allInStock: boolean
} {
  const allAt = (state: string) => devices.every((device) => device.lifecycle_state === state)
  const ready = devices.every((device) =>
    ["in_stock", "in_service"].includes(device.lifecycle_state),
  )
  const allInStock = allAt("in_stock")
  const allRackMountable = devices.every(isRackMountable)
  const available: Record<WorkOrderKind, boolean> = {
    mount: allInStock && allRackMountable,
    management_ip: allAt("in_service") && Boolean(devices.every((device) => device.current_rack_id)),
    configuration: ready,
    warranty: ready,
    offboard: allAt("in_service"),
  }
  const kinds = (Object.keys(workOrderKinds) as WorkOrderKind[]).filter(
    (kind) => allowChanges || kind === "mount",
  )
  return { kinds, available, allRackMountable, allInStock }
}

export function buildWorkOrderPlanItems(
  devices: AssetDeviceDTO[],
  kind: WorkOrderKind,
): MountPlanItem[] {
  return devices.map((device) => ({
    device_id: device.id,
    asset_code: device.asset_code,
    serial_number: device.serial_number,
    model_name: device.model_name,
    source_location: device.location_path,
    rack_id: kind === "mount" ? null : (device.current_rack_id ?? null),
    rack_path: kind === "mount" ? "" : device.location_path,
    start_unit: kind === "mount" ? 0 : (device.current_start_unit ?? 0),
    height_u: device.mounted_height_u ?? device.physical_spec?.height_u ?? 0,
    addresses: [],
  }))
}

export function ServerWorkActions({
  devices,
  allowChanges,
  returnTo,
}: {
  devices: AssetDeviceDTO[]
  allowChanges: boolean
  returnTo: string
}) {
  const navigate = useNavigate()
  const { kinds, available, allRackMountable, allInStock } = getWorkOrderAvailability(
    devices,
    allowChanges,
  )
  function open(kind: WorkOrderKind) {
    navigate("/work-orders/new?kind=" + kind, {
      state: { initialItems: buildWorkOrderPlanItems(devices, kind), returnTo },
    })
  }
  return (
    <div className="grid w-full grid-cols-1 gap-2">
      {kinds.map((kind) => (
        <Button
          key={kind}
          type="button"
          variant="outline"
          size="sm"
          className="justify-start"
          disabled={!devices.length || !available[kind]}
          onClick={() => open(kind)}
        >
          {workOrderKinds[kind]}
        </Button>
      ))}
      {devices.length > 0 && kinds.every((kind) => !available[kind]) && (
        <p className="text-xs text-muted-foreground">
          {allowChanges
            ? "请按状态选择可办理同一项工单的服务器。"
            : "仅支持选择具备机架式规格的在库服务器办理设备上架。"}
        </p>
      )}
      {devices.length > 0 && allowChanges && allInStock && !allRackMountable && (
        <p className="text-xs text-muted-foreground">
          部分所选在库服务器缺少有效的机架式规格，暂不可办理设备上架。
        </p>
      )}
    </div>
  )
}
