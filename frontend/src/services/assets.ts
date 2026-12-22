import type { BrocadeOverride } from "@/lib/brocade-models"
import type { Warranty, DeviceContract } from "./procurement"
import { api } from "./api"
import {
  idempotencyHeaders,
  type AssetActionDTO,
  type AssetLocation,
  type AssetSnapshotDTO,
  type AssetSpec,
} from "./receiving-metadata"
import type { AssetAttachmentDTO, PlacementKind } from "./receipts"
import type { DevicePhysicalSpec } from "./receiving-models"
import type { Envelope, PageData } from "./types"

export type AssetDeviceCategory = "server" | "storage" | "fc_switch" | "network_switch" | "other"

export interface HardwareGroup {
  revision_id: string
  kind: string
  name: string
  quantity: number
  spec: AssetSpec
}
export interface EquipmentFact {
  key: string
  label: string
  value: number | null
  unit: string
}
export interface EquipmentInventory {
  facts: EquipmentFact[]
  breakdown_title: string
  breakdown: { label: string; quantity: number }[]
}
export interface EquipmentMonitoring {
  status: "not_connected" | "connected"
  planned_source: string
  metrics: {
    key: string
    label: string
    unit: string
    scope: "device" | "sensor" | "fan" | "port" | "pool" | "array"
    readings: { subject: string; value: number; observed_at: string; source: string }[]
  }[]
}
export type EquipmentAlertStatus =
  "open" | "acknowledged" | "in_progress" | "resolved" | "suppressed"

export interface EquipmentAlertHistoryEntry {
  status: EquipmentAlertStatus
  note?: string
  work_order_id?: string | null
  actor_id: string
  actor_name: string
  at: string
}

export interface EquipmentAlertHandling {
  id: string
  device_id: string
  fingerprint: string
  level: "critical" | "warning" | "info"
  subject: string
  message: string
  status: EquipmentAlertStatus
  note: string
  work_order_id?: string | null
  handled_by: string
  handled_by_name: string
  handled_at: string
  updated_at: string
  history: EquipmentAlertHistoryEntry[]
}

export interface EquipmentObservationAlert {
  fingerprint?: string
  code?: string
  level: "critical" | "warning" | "info"
  subject: string
  message: string
  occurred_at?: string
  handling?: EquipmentAlertHandling
}

export interface ObservedMetricReading {
  key: string
  subject: string
  value: number
  observed_at?: string
}

export interface ObservationSummary {
  observed_at?: string
  source?: string
  health: "healthy" | "degraded" | "critical" | "offline" | "unknown"
  active_alert_count: number
  unhandled_alert_count: number
  critical_alert_count: number
  logical_object_count: number
}

export interface LogicalObject {
  fid?: number
  attributes?: Record<string, string>
  kind: string
  name: string
  context: string
  members: string[]
}
export interface SANLedger {
  version: number
  updated_at: string
  updated_by: string
  objects: LogicalObject[]
}

export interface EquipmentObservation {
  sample_times?: Partial<Record<"configuration" | "health" | "performance", string>>
  source: string
  observed_at: string
  health: "healthy" | "degraded" | "critical" | "offline" | "unknown"
  firmware?: string
  system_info?: Record<string, string>
  alerts?: EquipmentObservationAlert[]
  logical_config?: LogicalObject[]
  metrics?: ObservedMetricReading[]
}
export interface AssetDeviceDTO {
 automatic_attempts?: { capability: import("./collection").Capability; started_at:string; state:"succeeded"|"failed"|"expired"; reason?:string; priority?:number }[]
 panel_samples?: {task_id:string; capability:"configuration"|"performance"|"probe"; state:"succeeded"|"failed"; at:string; priority?:number}[]
  san?: SANLedger
  brocade_model?: BrocadeOverride
  observation?: EquipmentObservation
  observation_summary?: ObservationSummary
  alert_history?: EquipmentAlertHandling[]
  equipment?: EquipmentInventory
  monitoring?: EquipmentMonitoring
  renewal?: { state: import("./work-orders").MountState; order_id?: string; number?: string }
  contracts?: DeviceContract[]
  category?: AssetDeviceCategory
  physical_spec?: DevicePhysicalSpec
  management_ips?: { address: string; role: "primary_management" | "backup_management" }[]
  manufacturer_name: string
  supplier_name: string
  model_name: string
  configuration_name: string
  location_path: string
  receipt_id: string
  receipt_number: string
  purchase_batch_id?: string
  order_number: string
  contract_number: string
  accepted_at: string | null
  hardware: HardwareGroup[]
  purchase_price_cents?: number
  warranty?: Warranty
  id: string
  version: number
  created_at: string
  updated_at: string
  sn_rule_version: number
  asset_code: string
  device_model_revision_id: string
  manufacturer_id: string
  serial_number: string
  supplier_id: string
  source_receipt_item_id: string
  lifecycle_state: string
  current_custody_location_id: string | null
  current_rack_id?: string
  current_start_unit?: number
  mounted_height_u?: number
  configuration_version: number
  location?: AssetLocation | null
  baseline_id?: string
}

export interface OriginalConfigurationDTO {
  hardware: HardwareGroup[]
  id: string
  version: number
  created_at: string
  updated_at: string
  device_id: string
  receipt_item_id: string
  device_model_revision_id: string
  snapshot: AssetSnapshotDTO
  accepted_at: string
  accepted_by: string
  action_id: string
  component_count: number
  photos: AssetAttachmentDTO[]
}

export interface AssetPartDTO {
  id: string
  version: number
  created_at: string
  updated_at: string
  sn_rule_version: number
  internal_code: string
  part_model_revision_id: string
  manufacturer_id: string
  serial_number: string | null
  repair_order_id?: string
  source_receipt_component_id: string | null
  quality_state: string
}

export interface OriginalConfigurationItemDTO {
  id: string
  version: number
  created_at: string
  updated_at: string
  baseline_id: string
  part_item_id: string
  part_model_revision_id: string
  snapshot: AssetSnapshotDTO
  serial_number_at_receipt: string | null
  original_slot_key: string | null
  original_placement: PlacementKind
  current_identity?: AssetPartDTO | null
}

export interface CurrentConfigurationSummaryDTO {
  configuration_version: number
  component_count: number
  unknown_slot_count: number
  confirmed_at: string
}

export interface PartAllocationDTO {
  id: string
  version: number
  created_at: string
  updated_at: string
  part_item_id: string
  device_id: string
  slot_key: string | null
  installed_at: string | null
  recorded_at: string
  removed_at: string | null
  ended_recorded_at: string | null
  start_action_id: string
  end_action_id: string | null
}

export interface CurrentConfigurationItemDTO extends PartAllocationDTO {
  part: AssetPartDTO
}

export type ConfigurationDiffKind = "added" | "removed" | "moved" | "unchanged"

export interface ConfigurationDiffItemDTO {
  part_item_id: string
  change: ConfigurationDiffKind
  original_slot_key: string | null
  current_slot_key: string | null
}

export interface ConfigurationDiffResponseDTO extends PageData<ConfigurationDiffItemDTO> {
  baseline_id: string
  configuration_version: number
}

export interface AssetPartDetailDTO extends AssetPartDTO {
  repairs?: WarrantyRepair[]
  placement: {
    id: string
    part_item_id: string
    kind: PlacementKind | "vendor" | "quarantined" | "disposed"
    allocation_id: string | null
    custody_location_id: string | null
    last_action_id: string
  }
  source_device_id: string | null
  current_device_id: string | null
  slot_key: string | null
  location: AssetLocation | null
  identity_event_id?: string
}

export interface AssetDeviceListParams {
  category?: AssetDeviceCategory
  include_cost?: boolean
  receipt_number?: string
  page?: number
  page_size?: number
  search?: string
  device_model_id?: string
  manufacturer_id?: string
  supplier_id?: string
  warehouse_id?: string
  room_id?: string
  rack_id?: string
  purchase_batch_id?: string
  cpu_model_id?: string
  memory_model_id?: string
  disk_model_id?: string
  nic_model_id?: string
  hba_model_id?: string
  controller_model_id?: string
  management_ip?: string
  warranty_contract_no?: string
  renewal_bucket?: string
  renewal_progress?: string
  renewal_group?: string
  warranty_state?: string
  warranty_months?: string
  warranty_end_from?: string
  warranty_end_to?: string
  lifecycle_state?: string
  source_receipt_id?: string
  created_from?: string
  created_to?: string
}

export interface AssetComponentListParams {
  source_receipt_id?: string
  page?: number
  page_size?: number
  search?: string
  part_model_id?: string
  source_device_id?: string
  current_device_id?: string
  warehouse_id?: string
  placement_kind?: AssetPartDetailDTO["placement"]["kind"]
  serial_status?: "present" | "missing"
  created_from?: string
  created_to?: string
}

export type RepairStep = "send" | "return" | "request" | "approve" | "reject" | "dispose"
export interface WarrantyRepair {
  coverage?: {
    terms: Warranty
    status: "active" | "expired" | "pending" | "unknown"
    checked_on: string
  }
  handling_state?: "open" | "sent" | "returned" | "requested" | "approved" | "disposed"
  handling_events?: {
    step: RepairStep
    reference: string
    at: string
    actor: string
    serial?: string
  }[]
  returned_part_id?: string

  version: number
  promised_date: string | null
  contact_note: string
  contacted_at: string | null
  received_at: string | null
  created_at: string
  id: string
  order_id: string
  device_id: string
  failed_label?: string
  installed_label?: string
  failed_id: string
  installed_id: string
  received_id: string | null
  supply: "vendor" | "stock"
  vendor: string
  fault: string
  disposition: "vendor" | "quarantined"
}

export interface WarrantyRepairListItem extends WarrantyRepair {
  order_number: string
  follower_name: string
  overdue: boolean
  waiting_days: number
}

export const assetsService = {
  repairCertificateUrl: (repair: WarrantyRepair) =>
    api.getUri({ url: `/assets/devices/${repair.device_id}/repairs/${repair.id}/content` }),
  handleRepair: (
    repair: WarrantyRepair,
    step: RepairStep,
    body:
      | FormData
      | {
          expected_version: number
          reference: string
          serial?: string
          location?: AssetLocation | null
        },
    key: string,
  ) =>
    api.post(`/assets/devices/${repair.device_id}/repairs/${repair.id}/${step}`, body, {
      headers:
        body instanceof FormData
          ? { ...idempotencyHeaders(key), "Content-Type": "multipart/form-data" }
          : idempotencyHeaders(key),
    }) as Promise<Envelope<WarrantyRepair>>,

  repairs: (id: string | undefined, page: number, signal?: AbortSignal) =>
    api.get(id ? `/assets/devices/${id}/repairs` : "/assets/warranty-replenishments", {
      params: { page },
      signal,
    }) as Promise<Envelope<PageData<WarrantyRepairListItem>>>,
  followRepair: (
    id: string,
    expected_version: number,
    promised_date: string | null,
    note: string,
    key: string,
  ) =>
    api.post(
      `/assets/warranty-replenishments/${id}/follow`,
      { expected_version, promised_date, note },
      { headers: idempotencyHeaders(key) },
    ) as Promise<Envelope<WarrantyRepair>>,
  receiveRepair: (device: string, repair: string, serial: string, key: string) =>
    api.post(
      `/assets/devices/${device}/repairs/${repair}/receive`,
      { serial },
      { headers: idempotencyHeaders(key) },
    ) as Promise<Envelope<WarrantyRepair>>,
  listDevices: (params?: AssetDeviceListParams, signal?: AbortSignal) =>
    api.get("/assets/devices", { params, signal }) as Promise<Envelope<PageData<AssetDeviceDTO>>>,
  deviceFilterOptions: (
    params: { kind: string; search?: string; option_id?: string; page?: number; room_id?: string },
    signal?: AbortSignal,
  ) =>
    api.get("/assets/devices/filter-options", { params, signal }) as Promise<
      Envelope<PageData<{ id: string; label: string }>>
    >,
  getDevice: (id: string, signal?: AbortSignal) =>
    api.get(`/assets/devices/${id}`, { signal }) as Promise<Envelope<AssetDeviceDTO>>,
  saveSAN: (id: string, expected_version: number, objects: LogicalObject[], key: string) =>
    api.put(
      `/assets/devices/${id}/san`,
      { expected_version, objects },
      { headers: idempotencyHeaders(key) },
    ) as Promise<Envelope<SANLedger>>,
  handleDeviceAlert: (
    deviceId: string,
    body: {
      fingerprint?: string
      level?: "critical" | "warning" | "info"
      subject?: string
      message?: string
      status: EquipmentAlertStatus
      note: string
      work_order_id?: string | null
    },
    idempotencyKey: string,
  ) =>
    api.post(`/assets/devices/${deviceId}/alerts/handle`, body, {
      headers: idempotencyHeaders(idempotencyKey),
    }) as Promise<Envelope<EquipmentAlertHandling>>,
  getDeviceHistory: (
    id: string,
    params?: { page?: number; page_size?: number },
    signal?: AbortSignal,
  ) =>
    api.get(`/assets/devices/${id}/history`, { params, signal }) as Promise<
      Envelope<PageData<AssetActionDTO>>
    >,
  getOriginalConfiguration: (id: string, signal?: AbortSignal) =>
    api.get(`/assets/devices/${id}/original-configuration`, { signal }) as Promise<
      Envelope<OriginalConfigurationDTO>
    >,
  listOriginalConfigurationItems: (
    id: string,
    params?: { page?: number; page_size?: number; include_current_identity?: boolean },
    signal?: AbortSignal,
  ) =>
    api.get(`/assets/devices/${id}/original-configuration/items`, {
      params,
      signal,
    }) as Promise<Envelope<PageData<OriginalConfigurationItemDTO>>>,
  getCurrentConfiguration: (
    id: string,
    expectedConfigurationVersion?: number,
    signal?: AbortSignal,
  ) =>
    api.get(`/assets/devices/${id}/current-configuration`, {
      params: expectedConfigurationVersion
        ? { expected_configuration_version: expectedConfigurationVersion }
        : undefined,
      signal,
    }) as Promise<Envelope<CurrentConfigurationSummaryDTO>>,
  listCurrentConfigurationItems: (
    id: string,
    params?: { page?: number; page_size?: number; expected_configuration_version?: number },
    signal?: AbortSignal,
  ) =>
    api.get(`/assets/devices/${id}/current-configuration/items`, {
      params,
      signal,
    }) as Promise<Envelope<PageData<CurrentConfigurationItemDTO>>>,
  getConfigurationDiff: (
    id: string,
    params?: {
      page?: number
      page_size?: number
      filter?: ConfigurationDiffKind
      expected_configuration_version?: number
    },
    signal?: AbortSignal,
  ) =>
    api.get(`/assets/devices/${id}/configuration-diff`, {
      params,
      signal,
    }) as Promise<Envelope<ConfigurationDiffResponseDTO>>,

  listComponents: (params?: AssetComponentListParams, signal?: AbortSignal) =>
    api.get("/assets/components", { params, signal }) as Promise<
      Envelope<PageData<AssetPartDetailDTO>>
    >,
  getComponent: (id: string, signal?: AbortSignal) =>
    api.get(`/assets/components/${id}`, { signal }) as Promise<Envelope<AssetPartDetailDTO>>,
  getComponentHistory: (
    id: string,
    params?: { page?: number; page_size?: number },
    signal?: AbortSignal,
  ) =>
    api.get(`/assets/components/${id}/history`, { params, signal }) as Promise<
      Envelope<PageData<AssetActionDTO>>
    >,
  fillComponentSerialNumber: (
    id: string,
    expectedVersion: number,
    serialNumber: string,
    reason: string,
    idempotencyKey: string,
  ) =>
    api.patch(
      `/assets/components/${id}/serial-number`,
      {
        expected_version: expectedVersion,
        serial_number: serialNumber,
        reason,
      },
      { headers: idempotencyHeaders(idempotencyKey) },
    ) as Promise<Envelope<AssetPartDetailDTO>>,
}
