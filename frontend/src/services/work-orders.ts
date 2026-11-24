import { api } from "./api"
import type { SubnetDTO } from "./ipam"
import type { RackUnit } from "./locations"
import { idempotencyHeaders, type AssetLocation } from "./receiving-metadata"
import type { Warranty } from "./procurement"
import type { Envelope, PageData } from "./types"

export const mountOrderLimit = 100

export const workOrderKinds = {
  mount: "设备上架",
  management_ip: "修改管理地址",
  configuration: "调整主机配置",
  warranty: "批量更新维保",
  offboard: "设备下线",
} as const
export type WorkOrderKind = keyof typeof workOrderKinds

export const offboardSteps = ["powered_off", "ips_released", "dismounted", "stored"] as const

export const mountStates = {
  draft: "草稿",
  submitted: "待审批",
  approved: "已预占",
  executing: "执行中",
  acceptance_pending: "待验收",
  completed: "已归档",
  canceled: "已撤销",
} as const
export type MountState = keyof typeof mountStates

export const mountRoles = {
  primary_management: "主管理",
  backup_management: "备用管理",
  business: "业务",
  heartbeat: "心跳",
} as const
export type MountRole = keyof typeof mountRoles

export const mountOutcomes = {
  installed: "已上架",
  failed: "执行异常",
  restored: "已复原或未实施",
  verified: "已完成并核验",
  powered_off: "已确认下电",
  ips_released: "管理地址已回收",
  dismounted: "已下架",
  stored: "已入库",
} as const
export type MountOutcome = keyof typeof mountOutcomes

export function executionOutcomes(kind: WorkOrderKind): readonly MountOutcome[] {
  if (kind === "offboard") return offboardSteps
  return [kind === "mount" ? "installed" : "verified", "failed", "restored"]
}

export interface MountAddress {
  subnet_id: string
  subnet_name?: string
  address: string
  role: MountRole
  port?: string
}

export interface MountTarget {
  device_id: string
  rack_id: string | null
  start_unit: number
  addresses: MountAddress[]
  parts?: WorkPartChange[]
}

export interface WorkPartChange {
  part_id: string
  operation: "install" | "remove"
  slot_key?: string
  label?: string
}

export interface WorkPartOption {
  id: string
  name: string
  internal_code: string
  serial_number: string | null
  slot_key?: string
}

export interface WorkOrderOptions {
  warranty?: Warranty
  destination?: AssetLocation
}

export interface MountPlanItem extends MountTarget {
  asset_code: string
  serial_number: string
  model_name: string
  source_location: string
  height_u: number
  rack_path: string
}

export interface MountDeviceOption {
  device_id: string
  asset_code: string
  serial_number: string
  model_name: string
  location_path: string
  height_u: number
}

export interface MountRackOption {
  id: string
  path: string
  height_u: number
  security_zone_id: string | null
}

export interface MountSummary {
  id: string
  kind?: WorkOrderKind
  version: number
  number: string
  title: string
  notes: string
  state: MountState
  item_count: number
  applicant_id: string
  applicant_name: string
  reservation_expires_at: string | null
  started_at: string | null
  completed_at: string | null
  created_at: string
  updated_at: string
}

export interface MountOrder extends MountSummary {
  items: MountPlanItem[]
  change_options?: WorkOrderOptions
}

export interface MountFactInput {
  device_id: string
  outcome: MountOutcome
  effective_at: string
  evidence: string
  network_verified: boolean
}

export interface MountFact extends MountFactInput {
  id: string
  action_id: string
  order_version: number
  recorded_at: string
}

export interface MountDetail extends MountOrder {
  latest_facts: MountFact[]
}

export interface MountIssue {
  device_id: string
  field: string
  message: string
}

export interface MountEvent {
  id: string
  version: number
  action: string
  reason: string
  state: MountState
  actor_id: string | null
  actor_name: string
  recorded_at: string
  request_id: string
}

export interface MountPositionEvent {
  id: string
  order_id: string
  rack_path: string
  start_unit: number
  height_u: number
  state: "reserved" | "released" | "in_use"
  effective_at: string
  field_at: string | null
}

export interface MountIPEvent {
  id: string
  order_id: string
  address: string
  cidr: string
  role: MountRole
  port: string
  from_state: "free" | "reserved" | "in_use"
  to_state: "free" | "reserved" | "in_use"
  effective_at: string
  field_at: string | null
}

export type MountAction =
  | "submit"
  | "withdraw"
  | "approve"
  | "reject"
  | "renew"
  | "start"
  | "execution"
  | "submit-acceptance"
  | "return"
  | "accept"
  | "cancel"

export interface MountChange {
  kind?: WorkOrderKind
  change_options?: WorkOrderOptions
  expected_version?: number
  title?: string
  notes?: string
  items?: MountTarget[]
  reason?: string
  reservation_expires_at?: string
  facts?: MountFactInput[]
}

interface PageParams {
  page?: number
  page_size?: number
  search?: string
}

const root = "/work-orders"

export const mountsService = {
  list: (params: PageParams & { state?: MountState }, signal?: AbortSignal) =>
    api.get(root, { params, signal }) as Promise<Envelope<PageData<MountSummary>>>,
  detail: (id: string, signal?: AbortSignal) =>
    api.get(root + "/" + id, { signal }) as Promise<Envelope<MountDetail>>,
  devices: (params: PageParams, signal?: AbortSignal) =>
    api.get(root + "/options/devices", { params, signal }) as Promise<
      Envelope<PageData<MountDeviceOption>>
    >,
  racks: (params: PageParams, signal?: AbortSignal) =>
    api.get(root + "/options/racks", { params, signal }) as Promise<
      Envelope<PageData<MountRackOption>>
    >,
  units: (rack: string, signal?: AbortSignal) =>
    api.get(root + "/options/racks/" + rack + "/units", { signal }) as Promise<
      Envelope<{ rack_id: string; units: RackUnit[] }>
    >,
  subnets: (params: PageParams, signal?: AbortSignal) =>
    api.get(root + "/options/subnets", { params, signal }) as Promise<
      Envelope<PageData<SubnetDTO>>
    >,
  parts: (device: string | null, params: PageParams, signal?: AbortSignal) =>
    api.get(root + "/options/parts" + (device ? "/" + device : ""), { params, signal }) as Promise<
      Envelope<PageData<WorkPartOption>>
    >,
  preview: (id: string, signal?: AbortSignal) =>
    api.get(root + "/" + id + "/preview", { signal }) as Promise<Envelope<MountIssue[]>>,
  history: (id: string, params: PageParams, signal?: AbortSignal) =>
    api.get(root + "/" + id + "/history", { params, signal }) as Promise<
      Envelope<PageData<MountEvent>>
    >,
  facts: (id: string, params: PageParams, signal?: AbortSignal) =>
    api.get(root + "/" + id + "/execution", { params, signal }) as Promise<
      Envelope<PageData<MountFact>>
    >,
  positions: (device: string, params: PageParams, signal?: AbortSignal) =>
    api.get(root + "/devices/" + device + "/position-history", { params, signal }) as Promise<
      Envelope<PageData<MountPositionEvent>>
    >,
  ipHistory: (device: string, params: PageParams, signal?: AbortSignal) =>
    api.get(root + "/devices/" + device + "/ip-history", { params, signal }) as Promise<
      Envelope<PageData<MountIPEvent>>
    >,
  create: (data: MountChange, key: string) =>
    api.post(root, data, { headers: idempotencyHeaders(key) }) as Promise<Envelope<MountOrder>>,
  update: (id: string, data: MountChange, key: string) =>
    api.put(root + "/" + id, data, { headers: idempotencyHeaders(key) }) as Promise<
      Envelope<MountOrder>
    >,
  act: (id: string, action: MountAction, data: MountChange, key: string) =>
    api.post(root + "/" + id + "/" + action, data, { headers: idempotencyHeaders(key) }) as Promise<
      Envelope<MountOrder>
    >,
}
