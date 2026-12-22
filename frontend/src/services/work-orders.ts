import { api } from "./api"
import type { HardwareGroup } from "./assets"
import type { RackUnitView } from "./locations"
import type { SubnetDTO } from "./ipam"
import type { Warranty as WarrantyTerms } from "./procurement"
import type { AssetLocation as AssetLocationDTO, AssetSpec } from "./receiving-metadata"
import type { Envelope, PageData } from "./types"

export const mountOrderLimit = 64

export type MountRole = "primary_management" | "backup_management" | "business" | "heartbeat"

export const mountRoles: Record<MountRole, string> = {
  primary_management: "主管理 IP",
  backup_management: "备管理 IP",
  business: "业务 IP",
  heartbeat: "心跳 IP",
}

export type WorkOrderTaskType =
  | "device.mount"
  | "device.relocate"
  | "device.management_ip"
  | "device.configuration"
  | "device.warranty"
  | "device.offboard"
  | "generic.manual"
  | "cabling.change"

export type WorkOrderKind = WorkOrderTaskType

export const workOrderKinds: Record<WorkOrderTaskType, string> = {
  "device.mount": "设备上架",
  "device.relocate": "调整主机位置",
  "device.management_ip": "修改管理地址",
  "device.configuration": "硬件配置变更",
  "device.warranty": "批量更新维保",
  "device.offboard": "设备下线",
  "generic.manual": "通用人工检查",
  "cabling.change": "线路变更",
}

export type MountState =
  | "draft"
  | "submitted"
  | "approved"
  | "executing"
  | "acceptance_pending"
  | "completed"
  | "rejected"
  | "canceled"

export const mountStates: Record<MountState, string> = {
  draft: "草稿",
  submitted: "待审批",
  approved: "已预占",
  executing: "执行中",
  acceptance_pending: "待验收",
  completed: "已完成",
  rejected: "已驳回",
  canceled: "已撤销",
}

export type TaskState = "pending" | "ready" | "executing" | "completed" | "canceled"
export type ExecutionMode = "manual" | "auto"

export const taskStates: Record<TaskState, string> = {
  pending: "待前序波次",
  ready: "可执行",
  executing: "执行中",
  completed: "已完成",
  canceled: "已撤销",
}

export type MountOutcome =
  | "failed"
  | "installed"
  | "relocated"
  | "verified"
  | "powered_off"
  | "ips_released"
  | "dismounted"
  | "stored"
  | "completed"
  | "skipped"
  | "restored"

export const mountOutcomes: Record<MountOutcome, string> = {
  installed: "现场安装完成",
  relocated: "现场迁柜完成",
  verified: "现场变更核验通过",
  powered_off: "已断电停机",
  ips_released: "已释放网络地址",
  dismounted: "已拆机出柜",
  stored: "已回库交接",
  completed: "已完成确认",
  skipped: "已按非必检跳过",
  failed: "执行失败，待重试",
  restored: "已恢复原状 / 未实施",
}

export interface MountAddressPlan {
  subnet_id: string
  subnet_name?: string
  address: string
  role: MountRole
  port?: string
}

export interface MountTarget {
  device_id: string
  rack_id: string
  start_unit: number
  height_u?: number
  addresses?: MountAddressPlan[]
}

export interface MountTaskPayload {
  items: MountTarget[]
}

export interface RelocateTarget {
  device_id: string
  rack_id: string
  start_unit: number
  height_u?: number
}

export interface RelocateTaskPayload {
  items: RelocateTarget[]
}

export interface ManagementIPTarget {
  device_id: string
  addresses?: MountAddressPlan[]
  release_address_ids?: string[]
}

export interface ManagementIPTaskPayload {
  items: ManagementIPTarget[]
}

export interface WorkPartChange {
  repair?: { source: "vendor" | "stock"; vendor: string; fault: string; disposition: "vendor" | "quarantined"; serial?: string; stock_part_id?: string }
  part_id: string
  operation: "install" | "remove"
  slot_key?: string
  label?: string
}

export interface ConfigurationTarget {
  device_id: string
  parts: WorkPartChange[]
}

export interface ConfigurationTaskPayload {
  destination?: AssetLocationDTO
  items: ConfigurationTarget[]
}

export interface WarrantyTarget {
  device_id: string
}

export interface WarrantyTaskPayload {
  warranty: WarrantyTerms
  items: WarrantyTarget[]
}

export interface OffboardTarget {
  device_id: string
}

export interface OffboardTaskPayload {
  destination: AssetLocationDTO
  items: OffboardTarget[]
}

export interface ManualChecklistItem {
  correction_mode?: "return" | "return_or_transfer"
  item_key: string
  label: string
  description?: string
  required: boolean
}

export interface ManualTaskPayload {
  instructions?: string
  items: ManualChecklistItem[]
}

export type TaskPayloadMap = {
  "device.mount": MountTaskPayload
  "device.relocate": RelocateTaskPayload
  "device.management_ip": ManagementIPTaskPayload
  "device.configuration": ConfigurationTaskPayload
  "device.warranty": WarrantyTaskPayload
  "device.offboard": OffboardTaskPayload
  "generic.manual": ManualTaskPayload
  "cabling.change": CableWork
}

export interface MountPlanItem {
  device_id: string
  asset_code: string
  serial_number: string
  manufacturer_name?: string
  model_name: string
  configuration_name?: string
  hardware?: HardwareGroup[]
  source_location: string
  rack_id: string | null
  rack_path: string
  start_unit: number
  height_u: number
  addresses: MountAddressPlan[]
  release_address_ids?: string[]
  parts?: WorkPartChange[]
  current_ips?: WorkDeviceIP[]
}

export interface TaskTypeDescriptor {
  task_type: WorkOrderTaskType
  name: string
  category: string
  description: string
  requires_reservation: boolean
  supports_auto_execute?: boolean
  default_execution_mode?: ExecutionMode
  allowed_device_states: string[]
  supported_outcomes: MountOutcome[]
  default_stage_order: number
  supports_device_reuse: boolean
}

export interface WorkflowStepDefinition {
  step_order: number
  step_name: string
  mode: "single" | "any" | "all"
  approver_roles: string[]
}

export interface WorkflowDefaultTask {
  task_type: WorkOrderTaskType
  stage_order: number
  title: string
  instructions?: string
  items?: ManualChecklistItem[]
  executor_roles?: string[]
  execution_mode?: ExecutionMode
}

export interface WorkflowTemplate {
  id: string
  code: string
  name: string
  description: string
  task_types: WorkOrderTaskType[]
  approval_mode: "none" | "single" | "any" | "all"
  approval_steps: WorkflowStepDefinition[]
  default_tasks?: WorkflowDefaultTask[]
  acceptor_roles?: string[]
  auto_execute: boolean
  auto_accept: boolean
  is_builtin: boolean
  is_enabled: boolean
  version?: number
  order_count?: number
  created_at: string
  updated_at: string
}

export interface WorkflowTemplateCommand {
  expected_version?: number
  code?: string
  name: string
  description: string
  task_types: WorkOrderTaskType[]
  approval_mode: "none" | "single" | "any" | "all"
  approval_steps: WorkflowStepDefinition[]
  default_tasks: WorkflowDefaultTask[]
  acceptor_roles?: string[]
  auto_execute: boolean
  auto_accept: boolean
  is_enabled?: boolean
}

export interface WorkflowTemplateStatusCommand {
  expected_version: number
  is_enabled: boolean
}

export interface WorkOrderExecutorOption {
  id: string
  username: string
  nickname: string
  email: string
  roles: string[]
}

export interface WorkOrderTaskAssignmentInput {
  task_id: string
  assignee_id?: string | null
  executor_roles?: string[]
}

export type WorkOrderScope =
  | "all"
  | "my_approval"
  | "my_execution"
  | "my_acceptance"
  | "expiring_reservations"
  | "my_created"

export interface WorkOrderTask<T = Record<string, unknown>> {
  id: string
  order_id: string
  task_type: WorkOrderTaskType
  stage_order: number
  sequence: number
  title: string
  payload: T
  state: TaskState
  execution_mode?: ExecutionMode
  auto_exec_status?: "" | "succeeded" | "failed"
  auto_exec_error?: string
  executor_roles?: string[]
  assignee_id?: string | null
  assignee_name?: string
  assigned_by?: string | null
  assigned_at?: string | null
  started_at?: string | null
  completed_at?: string | null
  canceled_at?: string | null
  canceled_by?: string | null
  cancel_reason?: string
  created_at: string
  updated_at: string
}

export interface WorkOrderTaskInput<T = Record<string, unknown>> {
  id?: string
  task_type: WorkOrderTaskType
  stage_order: number
  sequence: number
  title: string
  execution_mode?: ExecutionMode
  executor_roles?: string[]
  assignee_id?: string | null
  payload: T
}

export interface WorkOrderApprovalDecision {
  id: string
  order_id: string
  step_id: string
  step_order: number
  actor_id: string
  role_code?: string
  decision: "approved" | "rejected"
  comment?: string
  created_at: string
  actor_name?: string
}

export interface WorkOrderApprovalStep {
  id: string
  order_id: string
  step_order: number
  step_name: string
  mode: string
  approver_roles: string[]
  state: string
  acted_by?: string | null
  acted_by_name?: string
  acted_at?: string | null
  comment?: string
  created_at: string
  decisions?: WorkOrderApprovalDecision[]
}

export interface MountOrder {
  stocktake_id?: string
  id: string
  number: string
  order_kind: string
  title: string
  notes: string
  workflow_template_id: string
  workflow_snapshot?: WorkflowTemplate
  state: MountState
  reserved_at?: string | null
  reservation_expires_at?: string | null
  created_by: string
  submitted_by?: string | null
  submitted_at?: string | null
  approved_by?: string | null
  approved_at?: string | null
  started_by?: string | null
  started_at?: string | null
  acceptance_submitted_by?: string | null
  acceptance_submitted_at?: string | null
  completed_by?: string | null
  completed_at?: string | null
  rejected_by?: string | null
  rejected_at?: string | null
  rejected_reason?: string
  returned_reason?: string
  canceled_by?: string | null
  canceled_at?: string | null
  cancel_reason?: string
  version: number
  created_at: string
  updated_at: string
  tasks: WorkOrderTask[]
}

export interface MountIssue {
  task_id?: string | null
  task_type?: WorkOrderTaskType
  device_id?: string | null
  field: string
  code: string
  message: string
}

export interface WorkOrderTaskPreview {
  task_id: string
  task_type: WorkOrderTaskType
  stage_order: number
  sequence: number
  title: string
  state: TaskState
  item_count: number
  ready: boolean
  issues: MountIssue[]
  summary_lines: string[]
  wave_locked: boolean
  can_cancel: boolean
  cross_zone_moved?: boolean
}

export interface WorkOrderPreview {
  ready: boolean
  issues: MountIssue[]
  tasks: WorkOrderTaskPreview[]
}

export interface WorkDeviceIP {
  allocation_id: string
  order_id: string
  task_id: string
  address_id: string
  subnet_id: string
  network_scope_id: string
  security_zone_id?: string | null
  ip_integer: number
  address: string
  cidr: string
  vlan_id?: number | null
  usage_type: string
  role: MountRole
  port: string
}

export interface MountDeviceOption {
  id: string
  asset_code: string
  serial_number: string
  manufacturer_name?: string
  model_name: string
  configuration_name?: string
  height_u: number
  lifecycle_state: string
  custody_path?: string
  warehouse_id?: string | null
  warehouse_name?: string
  rack_id?: string | null
  rack_name?: string
  rack_path?: string
  start_unit?: number | null
  security_zone_id?: string | null
  security_zone_name?: string
  claimed_by_order_id?: string | null
  claimed_order_number?: string
  allocated_ips?: WorkDeviceIP[]
  hardware?: HardwareGroup[]
  warranty?: WarrantyTerms
  version: number
  configuration_version?: number
}

export interface MountRackOption {
  id: string
  name: string
  path: string
  type?: "datacenter" | "building" | "room" | "rack"
  parent_id?: string | null
  datacenter_id?: string | null
  datacenter_name?: string
  building_id?: string | null
  building_name?: string
  room_id?: string | null
  room_name?: string
  height_u: number
  free_units: number
  security_zone_id?: string | null
  security_zone_name?: string
  active: boolean
}

export interface WorkPartOption {
  id: string
  internal_code: string
  serial_number?: string | null
  part_model_revision_id: string
  model_name: string
  manufacturer_name?: string
  kind: string
  spec: AssetSpec
  placement: "stored" | "installed"
  device_id?: string | null
  slot_key?: string | null
  custody_path?: string
  claimed_by_order_id?: string | null
}

export interface CompatiblePartModelOption {
  part_model_revision_id: string
  model_name: string
  manufacturer_name?: string
  kind: string
  spec: AssetSpec
  available_stock: number
  stock_parts: WorkPartOption[]
}

export interface WorkPartCatalog {
  coverage?: {status:"active"|"expired"|"pending"|"unknown";checked_on:string;terms:WarrantyTerms}
  warranty?: WarrantyTerms
  device_id: string
  installed_parts: WorkPartOption[]
  compatible_models: CompatiblePartModelOption[]
}

export interface MountEvent {
  id: string
  order_id: string
  task_id?: string | null
  action_type: string
  actor_id: string
  from_state: string
  to_state: string
  comment?: string
  created_at: string
  actor_name?: string
}

export interface MountFact {
  payload?: { decision?: string; rescan?: string }
  id: string
  order_id: string
  task_id: string
  device_id?: string | null
  subject_key: string
  outcome: MountOutcome
  evidence: string
  network_verified: boolean
  effective_at: string
  recorded_by: string
  recorded_at: string
  is_latest: boolean
}

export interface MountPositionEvent {
  id: string
  order_id: string
  task_id: string
  action_id: string
  device_id: string
  rack_id: string
  rack_path: string
  start_unit: number
  height_u: number
  state: "reserved" | "in_use" | "released"
  field_at?: string | null
  effective_at: string
  order_number?: string
  rack_name?: string
  task_type?: WorkOrderTaskType
  task_title?: string
  actor_name?: string
}

export interface MountIPEvent {
  id: string
  order_id: string
  task_id: string
  action_id: string
  address_id: string
  subnet_id: string
  device_id: string
  address: string
  cidr: string
  role: MountRole
  port: string
  from_state: "free" | "reserved" | "in_use"
  to_state: "free" | "reserved" | "in_use"
  field_at?: string | null
  effective_at: string
  order_number?: string
  task_type?: WorkOrderTaskType
  task_title?: string
  actor_name?: string
}

export type CableWork = {
 operation:"connect"|"move"|"disconnect"|"activate"|"release"
 end_id:string
 expected_version:number
 target?:string
 lane?:number
 pair?:boolean
 versions?:string[]
 label?:string
}
export const cableActions={connect:"布线",move:"改线",disconnect:"拆线",activate:"占用业务通道",release:"释放业务通道"}
export interface MountOrderDetail extends MountOrder {
 cable_paths?: Record<string,import("./cabling").CabTrace[]>
  creator_name?: string
  submitted_by_name?: string
  approved_by_name?: string
  started_by_name?: string
  acceptance_submitted_by_name?: string
  completed_by_name?: string
  recommended_view?: "creator" | "approver" | "executor" | "overview"
  approval_steps: WorkOrderApprovalStep[]
  actions: MountEvent[]
  latest_facts: MountFact[]
  preview: WorkOrderPreview
  device_context?: Record<string, MountDeviceOption>
  rack_context?: Record<string, MountRackOption>
  subnet_context?: Record<string, SubnetDTO>
  part_context?: Record<string, WorkPartOption>
  address_context?: Record<string, string>
  warehouse_context?: Record<string, string>
  bin_context?: Record<string, string>
}

export interface WorkOrderFactInput {
  payload?: { decision: string; rescan: string }
  task_id: string
  device_id?: string | null
  subject_key: string
  outcome: MountOutcome
  evidence: string
  network_verified: boolean
  effective_at: string
}

export interface WorkOrderCommand {
  stocktake_id?: string
  expected_version?: number
  workflow_template_id?: string
  title?: string
  notes?: string
  reason?: string
  role_code?: string
  assignee_id?: string | null
  clear_assignee?: boolean
  assignments?: WorkOrderTaskAssignmentInput[]
  tasks?: WorkOrderTaskInput[]
  facts?: WorkOrderFactInput[]
}

const root = "/work-orders"

function headers(key?: string) {
  return { "Idempotency-Key": key ?? crypto.randomUUID() }
}

export const mountsService = {
  taskTypes: (signal?: AbortSignal) =>
    api.get(root + "/task-types", { signal }) as Promise<Envelope<TaskTypeDescriptor[]>>,
  workflows: (signal?: AbortSignal) =>
    api.get(root + "/workflows", { signal }) as Promise<Envelope<WorkflowTemplate[]>>,
  workflowTemplates: {
    list: (
      params?: { page?: number; page_size?: number; search?: string; include_disabled?: boolean },
      signal?: AbortSignal,
    ) =>
      api.get(root + "/workflow-templates", { params, signal }) as Promise<
        Envelope<PageData<WorkflowTemplate>>
      >,
    get: (id: string, signal?: AbortSignal) =>
      api.get(root + "/workflow-templates/" + id, { signal }) as Promise<
        Envelope<WorkflowTemplate>
      >,
    create: (body: WorkflowTemplateCommand, key?: string) =>
      api.post(root + "/workflow-templates", body, { headers: headers(key) }) as Promise<
        Envelope<WorkflowTemplate>
      >,
    update: (id: string, body: WorkflowTemplateCommand, key?: string) =>
      api.put(root + "/workflow-templates/" + id, body, { headers: headers(key) }) as Promise<
        Envelope<WorkflowTemplate>
      >,
    setStatus: (id: string, body: WorkflowTemplateStatusCommand, key?: string) =>
      api.patch(root + "/workflow-templates/" + id + "/status", body, {
        headers: headers(key),
      }) as Promise<Envelope<WorkflowTemplate>>,
    remove: (id: string, key?: string) =>
      api.delete(root + "/workflow-templates/" + id, { headers: headers(key) }) as Promise<
        Envelope<{ deleted: boolean }>
      >,
  },
  list: (
    params?: {
      page?: number
      page_size?: number
      search?: string
      state?: string
      task_type?: string
      scope?: WorkOrderScope
    },
    signal?: AbortSignal,
  ) => api.get(root, { params, signal }) as Promise<Envelope<PageData<MountOrder>>>,
  detail: (id: string, signal?: AbortSignal) =>
    api.get(root + "/" + id, { signal }) as Promise<Envelope<MountOrderDetail>>,
  preview: (id: string, signal?: AbortSignal) =>
    api.get(root + "/" + id + "/preview", { signal }) as Promise<Envelope<WorkOrderPreview>>,
  history: (id: string, params?: { page?: number; page_size?: number }, signal?: AbortSignal) =>
    api.get(root + "/" + id + "/history", { params, signal }) as Promise<
      Envelope<PageData<MountEvent>>
    >,
  facts: (id: string, params?: { page?: number; page_size?: number }, signal?: AbortSignal) =>
    api.get(root + "/" + id + "/execution", { params, signal }) as Promise<
      Envelope<PageData<MountFact>>
    >,
  create: (body: WorkOrderCommand, key?: string) =>
    api.post(root, body, { headers: headers(key) }) as Promise<Envelope<MountOrder>>,
  update: (id: string, body: WorkOrderCommand, key?: string) =>
    api.put(root + "/" + id, body, { headers: headers(key) }) as Promise<Envelope<MountOrder>>,
  act: (
    id: string,
    action:
      | "submit"
      | "withdraw"
      | "approve"
      | "reject"
      | "renew"
      | "assign"
      | "start"
      | "execution"
      | "submit-acceptance"
      | "return"
      | "accept"
      | "cancel",
    body: WorkOrderCommand,
    key?: string,
  ) =>
    api.post(root + "/" + id + "/" + action, body, { headers: headers(key) }) as Promise<
      Envelope<MountOrder>
    >,
  claimTask: (id: string, taskId: string, body: WorkOrderCommand, key?: string) =>
    api.post(root + "/" + id + "/tasks/" + taskId + "/claim", body, {
      headers: headers(key),
    }) as Promise<Envelope<MountOrder>>,
  cancelTask: (id: string, taskId: string, body: WorkOrderCommand, key?: string) =>
    api.post(root + "/" + id + "/tasks/" + taskId + "/cancel", body, {
      headers: headers(key),
    }) as Promise<Envelope<MountOrder>>,
  executors: (
    params?: { page?: number; page_size?: number; search?: string; roles?: string },
    signal?: AbortSignal,
  ) =>
    api.get(root + "/options/executors", { params, signal }) as Promise<
      Envelope<PageData<WorkOrderExecutorOption>>
    >,
  devices: (
    params?: {
      page?: number
      page_size?: number
      search?: string
      task_type?: string
      rack_id?: string
      warehouse_id?: string
      security_zone_id?: string
    },
    signal?: AbortSignal,
  ) =>
    api.get(root + "/options/devices", { params, signal }) as Promise<
      Envelope<PageData<MountDeviceOption>>
    >,
  parts: (
    device?: string,
    params?: { page?: number; page_size?: number; search?: string },
    signal?: AbortSignal,
  ) =>
    api.get(device ? root + "/options/parts/" + device : root + "/options/parts", {
      params,
      signal,
    }) as Promise<Envelope<PageData<WorkPartOption>>>,
  partCatalog: (deviceId: string, signal?: AbortSignal) =>
    api.get(root + "/options/parts/" + deviceId, {
      params: { mode: "catalog" },
      signal,
    }) as Promise<Envelope<WorkPartCatalog>>,
  racks: (
    params?: {
      page?: number
      page_size?: number
      search?: string
      level?: "datacenter" | "building" | "room" | "rack"
      parent_id?: string
      room_id?: string
      rack_id?: string
    },
    signal?: AbortSignal,
  ) =>
    api.get(root + "/options/racks", { params, signal }) as Promise<
      Envelope<PageData<MountRackOption>>
    >,
  units: async (rackId: string, signal?: AbortSignal): Promise<Envelope<RackUnitView>> => {
    const res = (await api.get(root + "/options/racks/" + rackId + "/units", {
      signal,
    })) as unknown as Envelope<RackUnitView | RackUnitView["units"]>
    const normalized = Array.isArray(res.data)
      ? { rack_id: rackId, units: res.data }
      : res.data
    return { ...res, data: normalized }
  },
  subnets: (
    params?: {
      page?: number
      page_size?: number
      search?: string
      security_zone_id?: string
      usage_type?: string
    },
    signal?: AbortSignal,
  ) =>
    api.get(root + "/options/subnets", { params, signal }) as Promise<
      Envelope<PageData<SubnetDTO>>
    >,
  positions: (device: string, params?: { page?: number; page_size?: number }, signal?: AbortSignal) =>
    api.get(root + "/devices/" + device + "/position-history", { params, signal }) as Promise<
      Envelope<PageData<MountPositionEvent>>
    >,
  ipHistory: (device: string, params?: { page?: number; page_size?: number }, signal?: AbortSignal) =>
    api.get(root + "/devices/" + device + "/ip-history", { params, signal }) as Promise<
      Envelope<PageData<MountIPEvent>>
    >,
}
