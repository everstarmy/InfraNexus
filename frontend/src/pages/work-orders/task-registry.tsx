import type { LucideIcon } from "lucide-react"
import {
  ArrowRightLeft,
  CheckSquare,
  Cpu,
  Network,
  PackageMinus,
  Server,
  ShieldCheck,
} from "lucide-react"
import type {
  ConfigurationTaskPayload,
  ExecutionMode,
  ManualTaskPayload,
  ManagementIPTaskPayload,
  MountDeviceOption,
  MountFact,
  MountOutcome,
  MountPlanItem,
  MountTaskPayload,
  OffboardTaskPayload,
  RelocateTaskPayload,
  WarrantyTaskPayload,
  WorkOrderTask,
  WorkOrderTaskInput,
  WorkOrderTaskType,
} from "@/services/work-orders"
import { cableActions, type CableWork, workOrderKinds } from "@/services/work-orders"
import { hardwareSummary } from "@/pages/assets/hardware-summary"
import type { ExecutionTargetItem } from "./workflow-dialogs"
import { formatDeviceHeadline } from "./device-identity"
import { mountUnitRange } from "./mount-planning"

export const taskCreatorGuides: Record<WorkOrderTaskType, string> = {
  "device.mount": "① 按库房/型号挑选在库服务器 → ② 勾选设备点击「排 U 位」 → ③ 点击「分配 IP」规划管理地址",
  "device.relocate": "① 按机柜/安全域筛选在服服务器 → ② 勾选设备点击「排 U 位」设定迁入目标机柜与起始 U 位",
  "device.management_ip": "① 查找目标在服服务器 → ② 勾选设备点击「分配 IP」分配新地址，并勾选需释放的旧地址",
  "device.configuration": "① 选择在库或在服服务器 → ② 点击单台右侧「组件」设定安装/拆除配件（若有拆件需选回库库房）",
  "device.warranty": "① 设定统一维保月数与服务商 → ② 批量选择需更新维保的服务器（默认批准后由系统自动完成）",
  "device.offboard": "① 选择退网回库的目标库房/库位 → ② 选择需下线的在服服务器（执行时按断电→释IP→拆机→回库推进）",
  "cabling.change": "每个子任务操作一个插头或一组业务通道。两端分别登记，业务占用须先完成物理接线。",
  "generic.manual": "自定义现场核验指引与检查项清单，执行人将逐条确认登记结果",
}

export interface TaskPluginConfig {
  type: WorkOrderTaskType
  label: string
  description: string
  icon: LucideIcon
  defaultStage: number
  requiresChange: boolean
  outcomes: MountOutcome[]
  supportsDeviceSelection: boolean
  supportsAutoExecute: boolean
  defaultExecutionMode: ExecutionMode
}

export const taskPluginRegistry: Record<WorkOrderTaskType, TaskPluginConfig> = {
  "device.mount": {
    type: "device.mount",
    label: workOrderKinds["device.mount"],
    description: "在库服务器规划目标机柜 U 位与管理/业务 IP",
    icon: Server,
    defaultStage: 1,
    requiresChange: false,
    outcomes: ["installed", "restored"],
    supportsDeviceSelection: true,
    supportsAutoExecute: false,
    defaultExecutionMode: "manual",
  },
  "device.relocate": {
    type: "device.relocate",
    label: workOrderKinds["device.relocate"],
    description: "调整在服设备所在机柜或 U 位（支持跨区检验）",
    icon: ArrowRightLeft,
    defaultStage: 1,
    requiresChange: true,
    outcomes: ["relocated", "restored"],
    supportsDeviceSelection: true,
    supportsAutoExecute: false,
    defaultExecutionMode: "manual",
  },
  "device.management_ip": {
    type: "device.management_ip",
    label: workOrderKinds["device.management_ip"],
    description: "为设备分配新 IP 或替换/释放已有地址",
    icon: Network,
    defaultStage: 2,
    requiresChange: true,
    outcomes: ["verified", "restored"],
    supportsDeviceSelection: true,
    supportsAutoExecute: false,
    defaultExecutionMode: "manual",
  },
  "device.configuration": {
    type: "device.configuration",
    label: workOrderKinds["device.configuration"],
    description: "安装库存配件或拆除在位组件回库",
    icon: Cpu,
    defaultStage: 2,
    requiresChange: true,
    outcomes: ["verified", "restored"],
    supportsDeviceSelection: true,
    supportsAutoExecute: false,
    defaultExecutionMode: "manual",
  },
  "device.warranty": {
    type: "device.warranty",
    label: workOrderKinds["device.warranty"],
    description: "批量变更服务器维保期限、日期或服务商",
    icon: ShieldCheck,
    defaultStage: 2,
    requiresChange: true,
    outcomes: ["verified", "restored"],
    supportsDeviceSelection: true,
    supportsAutoExecute: true,
    defaultExecutionMode: "auto",
  },
  "device.offboard": {
    type: "device.offboard",
    label: workOrderKinds["device.offboard"],
    description: "按断电->释放IP->拆机->回库顺序退网下线",
    icon: PackageMinus,
    defaultStage: 1,
    requiresChange: true,
    outcomes: ["powered_off", "ips_released", "dismounted", "stored"],
    supportsDeviceSelection: true,
    supportsAutoExecute: false,
    defaultExecutionMode: "manual",
  },
  "cabling.change": {
    type: "cabling.change",
    label: workOrderKinds["cabling.change"],
    description: "布线、改线、拆线及业务通道预占",
    icon: Network,
    defaultStage: 1,
    requiresChange: true,
    outcomes: ["completed", "failed"],
    supportsDeviceSelection: false,
    supportsAutoExecute: false,
    defaultExecutionMode: "manual",
  },
  "generic.manual": {
    type: "generic.manual",
    label: workOrderKinds["generic.manual"],
    description: "自定义检查清单与人工签核项（不绑定设备）",
    icon: CheckSquare,
    defaultStage: 3,
    requiresChange: false,
    outcomes: ["completed", "skipped", "restored"],
    supportsDeviceSelection: false,
    supportsAutoExecute: false,
    defaultExecutionMode: "manual",
  },
}

export const orderedTaskTypes = Object.keys(taskPluginRegistry) as WorkOrderTaskType[]

const uuidZeroFields = new Set([
  "device_id",
  "rack_id",
  "subnet_id",
  "warehouse_id",
  "part_id",
])

export function sanitizeTaskPayloadUUIDs(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeTaskPayloadUUIDs(item))
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (uuidZeroFields.has(k) && v === "") {
        continue
      }
      out[k] = sanitizeTaskPayloadUUIDs(v)
    }
    return out
  }
  return value
}

export function createBlankTask(
  taskType: WorkOrderTaskType,
  sequence: number,
  stageOrder?: number,
): WorkOrderTaskInput {
  const cfg = taskPluginRegistry[taskType]
  const id = crypto.randomUUID()
  const stage = stageOrder ?? cfg.defaultStage
  const execMode = cfg.defaultExecutionMode
  switch (taskType) {
    case "device.mount":
      return {
        id,
        task_type: taskType,
        stage_order: stage,
        sequence,
        title: cfg.label,
        execution_mode: execMode,
        payload: { items: [] } satisfies MountTaskPayload,
      }
    case "device.relocate":
      return {
        id,
        task_type: taskType,
        stage_order: stage,
        sequence,
        title: cfg.label,
        execution_mode: execMode,
        payload: { items: [] } satisfies RelocateTaskPayload,
      }
    case "device.management_ip":
      return {
        id,
        task_type: taskType,
        stage_order: stage,
        sequence,
        title: cfg.label,
        execution_mode: execMode,
        payload: { items: [] } satisfies ManagementIPTaskPayload,
      }
    case "device.configuration":
      return {
        id,
        task_type: taskType,
        stage_order: stage,
        sequence,
        title: cfg.label,
        execution_mode: execMode,
        payload: { items: [] } satisfies ConfigurationTaskPayload,
      }
    case "device.warranty":
      return {
        id,
        task_type: taskType,
        stage_order: stage,
        sequence,
        title: cfg.label,
        execution_mode: execMode,
        payload: {
          warranty: { months: 12, provider: "" },
          items: [],
        } satisfies WarrantyTaskPayload,
      }
    case "device.offboard":
      return {
        id,
        task_type: taskType,
        stage_order: stage,
        sequence,
        title: cfg.label,
        execution_mode: execMode,
        payload: {
          destination: { warehouse_id: "", bin_id: null },
          items: [],
        } satisfies OffboardTaskPayload,
      }
    case "cabling.change":
      return {id,task_type:taskType,stage_order:stage,sequence,title:cfg.label,execution_mode:execMode,payload:{operation:"connect",end_id:"",expected_version:0}}
    case "generic.manual":
      return {
        id,
        task_type: taskType,
        stage_order: stage,
        sequence,
        title: cfg.label,
        execution_mode: execMode,
        payload: {
          instructions: "",
          items: [
            { item_key: "check_1", label: "确认前置操作已验证无异常", required: true },
          ],
        } satisfies ManualTaskPayload,
      }
  }
}

export function collectTaskDeviceIds(task: Pick<WorkOrderTaskInput, "task_type" | "payload">): string[] {
  if (task.task_type === "generic.manual" || task.task_type === "cabling.change") return []
  const items = (task.payload as { items?: { device_id?: string }[] })?.items ?? []
  return items.map((i) => i.device_id).filter((id): id is string => Boolean(id))
}

export function taskToMountPlanItems(
  task: Pick<WorkOrderTaskInput, "task_type" | "payload">,
  deviceContext: Record<string, MountDeviceOption>,
  rackPaths?: Record<string, string>,
): MountPlanItem[] {
  const payload = task.payload as {
    items?: Array<{
      device_id: string
      rack_id?: string
      start_unit?: number
      height_u?: number
      addresses?: MountPlanItem["addresses"]
      release_address_ids?: string[]
      parts?: MountPlanItem["parts"]
    }>
  }
  return (payload.items ?? []).map((item) => {
    const dev = deviceContext[item.device_id]
    const rackId = item.rack_id ?? dev?.rack_id ?? null
    return {
      device_id: item.device_id,
      asset_code: dev?.asset_code ?? item.device_id,
      serial_number: dev?.serial_number ?? "",
      manufacturer_name: dev?.manufacturer_name,
      model_name: dev?.model_name ?? "",
      configuration_name: dev?.configuration_name,
      hardware: dev?.hardware,
      source_location: dev?.rack_path || dev?.custody_path || "",
      rack_id: rackId || null,
      rack_path: (rackId && rackPaths?.[rackId]) || (rackId && dev?.rack_id === rackId ? dev.rack_path ?? "" : ""),
      start_unit: item.start_unit ?? dev?.start_unit ?? 0,
      height_u: item.height_u || dev?.height_u || 1,
      addresses: item.addresses ?? [],
      release_address_ids: item.release_address_ids,
      parts: item.parts,
      current_ips: dev?.allocated_ips,
    }
  })
}

export function applyMountPlanItemsToTask(
  task: WorkOrderTaskInput,
  updated: MountPlanItem[],
): WorkOrderTaskInput {
  switch (task.task_type) {
    case "device.mount":
      return {
        ...task,
        payload: {
          items: updated.map((u) => ({
            device_id: u.device_id,
            rack_id: u.rack_id ?? "",
            start_unit: u.start_unit,
            height_u: u.height_u,
            addresses: u.addresses,
          })),
        } satisfies MountTaskPayload,
      }
    case "device.relocate":
      return {
        ...task,
        payload: {
          items: updated.map((u) => ({
            device_id: u.device_id,
            rack_id: u.rack_id ?? "",
            start_unit: u.start_unit,
            height_u: u.height_u,
          })),
        } satisfies RelocateTaskPayload,
      }
    case "device.management_ip":
      return {
        ...task,
        payload: {
          items: updated.map((u) => ({
            device_id: u.device_id,
            addresses: u.addresses,
            release_address_ids: u.release_address_ids ?? [],
          })),
        } satisfies ManagementIPTaskPayload,
      }
    default:
      return task
  }
}

export function appendDevicesToTask(
  task: WorkOrderTaskInput,
  devices: MountDeviceOption[],
): WorkOrderTaskInput {
  const existing = new Set(collectTaskDeviceIds(task))
  const additions = devices.filter((d) => !existing.has(d.id))
  if (!additions.length) return task
  switch (task.task_type) {
    case "device.mount": {
      const p = task.payload as unknown as MountTaskPayload
      return {
        ...task,
        payload: {
          items: [
            ...(p.items ?? []),
            ...additions.map((d) => ({
              device_id: d.id,
              rack_id: "",
              start_unit: 0,
              height_u: d.height_u,
              addresses: [],
            })),
          ],
        },
      }
    }
    case "device.relocate": {
      const p = task.payload as unknown as RelocateTaskPayload
      return {
        ...task,
        payload: {
          items: [
            ...(p.items ?? []),
            ...additions.map((d) => ({
              device_id: d.id,
              rack_id: d.rack_id ?? "",
              start_unit: d.start_unit ?? 0,
              height_u: d.height_u,
            })),
          ],
        },
      }
    }
    case "device.management_ip": {
      const p = task.payload as unknown as ManagementIPTaskPayload
      return {
        ...task,
        payload: {
          items: [
            ...(p.items ?? []),
            ...additions.map((d) => ({
              device_id: d.id,
              addresses: [],
              release_address_ids: [],
            })),
          ],
        },
      }
    }
    case "device.configuration": {
      const p = task.payload as unknown as ConfigurationTaskPayload
      return {
        ...task,
        payload: {
          ...p,
          items: [
            ...(p.items ?? []),
            ...additions.map((d) => ({ device_id: d.id, parts: [] })),
          ],
        },
      }
    }
    case "device.warranty": {
      const p = task.payload as unknown as WarrantyTaskPayload
      return {
        ...task,
        payload: {
          ...p,
          items: [...(p.items ?? []), ...additions.map((d) => ({ device_id: d.id }))],
        },
      }
    }
    case "device.offboard": {
      const p = task.payload as unknown as OffboardTaskPayload
      return {
        ...task,
        payload: {
          ...p,
          items: [...(p.items ?? []), ...additions.map((d) => ({ device_id: d.id }))],
        },
      }
    }
    default:
      return task
  }
}

export function buildExecutionTargets(
  task: WorkOrderTask,
  deviceContext?: Record<string, MountDeviceOption>,
): ExecutionTargetItem[] {
  if(task.task_type==="cabling.change"){
    const p=task.payload as CableWork
    return [{subjectKey:"line",deviceId:null,title:cableActions[p.operation],subtitle:p.label||p.end_id,required:true}]
  }
  if (task.task_type === "generic.manual") {
    const p = task.payload as unknown as ManualTaskPayload
    return (p.items ?? []).map((item) => ({
      subjectKey: item.item_key,
      deviceId: null,
      title: item.label,
      subtitle: item.description || (item.required ? "必检项" : "可选项"),
      correctionMode: item.correction_mode,
      required: item.required,
    }))
  }
  const p = task.payload as {
    items?: Array<{
      device_id: string
      rack_id?: string
      start_unit?: number
      height_u?: number
      addresses?: MountPlanItem["addresses"]
    }>
  }
  return (p.items ?? []).map((item) => {
    const dev = deviceContext?.[item.device_id]
    return {
      subjectKey: item.device_id,
      deviceId: item.device_id,
      title: dev ? formatDeviceHeadline(dev, item.device_id) : item.device_id,
      subtitle:
        dev?.hardware && dev.hardware.length > 0
          ? hardwareSummary(dev.hardware)
          : (dev?.rack_path || dev?.custody_path || ""),
      rackPath: dev?.rack_path || dev?.custody_path || "",
      startUnit: item.start_unit ?? dev?.start_unit,
      heightU: item.height_u ?? dev?.height_u,
      needsNetwork:
        task.task_type === "device.management_ip" ||
        (item.addresses?.length ?? 0) > 0,
    }
  })
}

export function nextOutcomesForTask(
  task: WorkOrderTask,
  targets: ExecutionTargetItem[],
  factsBySubject: Map<string, MountFact>,
): MountOutcome[] {
  const cfg = taskPluginRegistry[task.task_type]
  if (task.task_type === "device.offboard" && targets.length > 0) {
    const latest = factsBySubject.get(`${task.id}:${targets[0].subjectKey}`)
    const nextMap: Record<string, MountOutcome[]> = {
      "": ["powered_off"],
      powered_off: ["ips_released"],
      ips_released: ["dismounted"],
      dismounted: ["stored"],
      stored: ["stored"],
    }
    return nextMap[latest?.outcome ?? ""] ?? cfg.outcomes
  }
  return cfg.outcomes
}

export function describeTaskItem(
  task: WorkOrderTask,
  subjectKey: string,
  deviceContext?: Record<string, MountDeviceOption>,
): string {
  if(task.task_type==="cabling.change")return String(task.payload.label||task.title)
  if (task.task_type === "generic.manual") {
    const p = task.payload as unknown as ManualTaskPayload
    const item = p.items?.find((i) => i.item_key === subjectKey)
    return item ? `${item.label} (${item.required ? "必检" : "可选"})` : subjectKey
  }
  const dev = deviceContext?.[subjectKey]
  const base = dev ? formatDeviceHeadline(dev, subjectKey) : subjectKey
  if (task.task_type === "device.mount" || task.task_type === "device.relocate") {
    const p = task.payload as { items?: { device_id: string; rack_id?: string; start_unit?: number; height_u?: number }[] }
    const item = p.items?.find((i) => i.device_id === subjectKey)
    if (item?.start_unit && (item.height_u || dev?.height_u)) {
      return `${base} → ${mountUnitRange(item.start_unit, item.height_u || dev?.height_u || 1)}`
    }
  }
  return base
}
