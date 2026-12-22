import { useNavigate } from "react-router-dom"
import { Button } from "@/components/ui/button"
import type { AssetDeviceDTO } from "@/services/assets"
import {
  workOrderKinds,
  type MountDeviceOption,
  type WorkOrderTaskInput,
  type WorkOrderTaskType,
} from "@/services/work-orders"

export type ServerWorkTaskType = Exclude<WorkOrderTaskType, "generic.manual" | "cabling.change">

const orderedServerTaskTypes: ServerWorkTaskType[] = [
  "device.mount",
  "device.relocate",
  "device.management_ip",
  "device.configuration",
  "device.warranty",
  "device.offboard",
]

function isRackMountable(device: AssetDeviceDTO) {
  const height = device.mounted_height_u ?? device.physical_spec?.height_u ?? 0
  return device.physical_spec?.mounting_type === "rack" && height >= 1 && height <= 100
}

export function getWorkOrderAvailability(
  devices: AssetDeviceDTO[],
  allowChanges: boolean,
): {
  kinds: ServerWorkTaskType[]
  available: Record<ServerWorkTaskType, boolean>
  allRackMountable: boolean
  allInStock: boolean
} {
  const allAt = (state: string) => devices.every((device) => device.lifecycle_state === state)
  const ready = devices.every((device) =>
    ["in_stock", "in_service"].includes(device.lifecycle_state),
  )
  const allInStock = allAt("in_stock")
  const allRackMountable = devices.every(isRackMountable)
  const hasRack = devices.every((device) => Boolean(device.current_rack_id))
  const available: Record<ServerWorkTaskType, boolean> = {
    "device.mount": allInStock && allRackMountable,
    "device.relocate": allAt("in_service") && hasRack,
    "device.management_ip": allAt("in_service") && hasRack,
    "device.configuration": ready,
    "device.warranty": ready,
    "device.offboard": allAt("in_service"),
  }
  const kinds = orderedServerTaskTypes.filter(
    (kind) => allowChanges || kind === "device.mount",
  )
  return { kinds, available, allRackMountable, allInStock }
}

export function toMountDeviceOption(device: AssetDeviceDTO): MountDeviceOption {
  return {
    id: device.id,
    asset_code: device.asset_code,
    serial_number: device.serial_number,
    manufacturer_name: device.manufacturer_name,
    model_name: device.model_name,
    configuration_name: device.configuration_name,
    height_u: device.mounted_height_u ?? device.physical_spec?.height_u ?? 0,
    lifecycle_state: device.lifecycle_state,
    custody_path: device.lifecycle_state === "in_stock" ? device.location_path : "",
    warehouse_id: device.location?.warehouse_id ?? null,
    rack_id: device.current_rack_id ?? null,
    rack_path: device.lifecycle_state === "in_service" ? device.location_path : "",
    start_unit: device.current_start_unit ?? null,
    hardware: device.hardware,
    warranty: device.warranty,
    version: device.version,
    configuration_version: device.configuration_version,
  }
}

export function buildInitialWorkOrderTasks(
  devices: AssetDeviceDTO[],
  taskType: ServerWorkTaskType,
): {
  initialTasks: WorkOrderTaskInput[]
  deviceContext: Record<string, MountDeviceOption>
} {
  const deviceContext = Object.fromEntries(
    devices.map((d) => [d.id, toMountDeviceOption(d)]),
  )
  const title = workOrderKinds[taskType]
  switch (taskType) {
    case "device.mount":
      return {
        deviceContext,
        initialTasks: [
          {
            id: crypto.randomUUID(),
            task_type: taskType,
            stage_order: 1,
            sequence: 1,
            title,
            payload: {
              items: devices.map((d) => ({
                device_id: d.id,
                rack_id: "",
                start_unit: 0,
                height_u: d.mounted_height_u ?? d.physical_spec?.height_u ?? 0,
                addresses: [],
              })),
            },
          },
        ],
      }
    case "device.relocate":
      return {
        deviceContext,
        initialTasks: [
          {
            id: crypto.randomUUID(),
            task_type: taskType,
            stage_order: 1,
            sequence: 1,
            title,
            payload: {
              items: devices.map((d) => ({
                device_id: d.id,
                rack_id: d.current_rack_id ?? "",
                start_unit: d.current_start_unit ?? 0,
                height_u: d.mounted_height_u ?? d.physical_spec?.height_u ?? 0,
              })),
            },
          },
        ],
      }
    case "device.management_ip":
      return {
        deviceContext,
        initialTasks: [
          {
            id: crypto.randomUUID(),
            task_type: taskType,
            stage_order: 1,
            sequence: 1,
            title,
            payload: {
              items: devices.map((d) => ({
                device_id: d.id,
                addresses: [],
                release_address_ids: [],
              })),
            },
          },
        ],
      }
    case "device.configuration":
      return {
        deviceContext,
        initialTasks: [
          {
            id: crypto.randomUUID(),
            task_type: taskType,
            stage_order: 1,
            sequence: 1,
            title,
            payload: {
              items: devices.map((d) => ({
                device_id: d.id,
                parts: [],
              })),
            },
          },
        ],
      }
    case "device.warranty":
      return {
        deviceContext,
        initialTasks: [
          {
            id: crypto.randomUUID(),
            task_type: taskType,
            stage_order: 1,
            sequence: 1,
            title,
            payload: {
              warranty: { months: 12, provider: "" },
              items: devices.map((d) => ({ device_id: d.id })),
            },
          },
        ],
      }
    case "device.offboard":
      return {
        deviceContext,
        initialTasks: [
          {
            id: crypto.randomUUID(),
            task_type: taskType,
            stage_order: 1,
            sequence: 1,
            title,
            payload: {
              destination: { warehouse_id: "", bin_id: null },
              items: devices.map((d) => ({ device_id: d.id })),
            },
          },
        ],
      }
  }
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
  function open(kind: ServerWorkTaskType) {
    const { initialTasks, deviceContext } = buildInitialWorkOrderTasks(devices, kind)
    navigate("/work-orders/new?task_type=" + kind, {
      state: { initialTasks, deviceContext, returnTo },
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
