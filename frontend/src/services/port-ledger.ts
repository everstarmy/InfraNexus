import { api } from "./api"
import type { Envelope, PageData } from "./types"
import { idempotencyHeaders } from "./receiving-metadata"

export interface PortLedgerRow {
  port_id: string
  device_id: string
  asset_code: string
  serial_number: string
  model_name: string
  location_path: string
  part_item_id?: string
  slot_key: string
  port_name: string
  protocol: string
  connector_type: string
  speed_bps: number
  termination_id: string
  channel: number
  number: string
  port_index?: number
  version: number
  wwpn: string
  mac: string
  installed_module_sn: string
  module_item_id?: string
  module_sn: string
  link_state: "unknown" | "up" | "down"
  license_state: "unknown" | "licensed" | "unlicensed"
  occupancy: "unknown" | "occupied" | "free"
  reservation: "unknown" | "reserved" | "unreserved"
  source: string
  observed_at: string | null
  recorded_at?: string
  recorded_by?: string
}

const root = "/assets/ports"
export const ledger = {
  list: (
    params: { page: number; page_size: number; search: string },
    signal?: AbortSignal,
    exporting = false,
  ) =>
    api.get(root + (exporting ? "/export" : ""), { params, signal }) as Promise<
      Envelope<PageData<PortLedgerRow>>
    >,
  detail: (id: string, signal: AbortSignal) =>
    api.get(root + "/" + id, { signal }) as Promise<Envelope<PortLedgerRow[]>>,
  import: (items: unknown[], key: string) =>
    api.post(root + "/import", { items }, { headers: idempotencyHeaders(key) }) as Promise<
      Envelope<{ imported: number }>
    >,
}

export function exportRow(r: PortLedgerRow) {
  return {
    device_id: r.device_id,
    port_id: r.port_id,
    termination_id: r.termination_id,
    number: r.number,
    expected_version: r.version,
    wwpn: r.wwpn,
    mac: r.mac,
    module_sn: r.module_sn,
    link_state: r.link_state,
    license_state: r.license_state,
    occupancy: r.occupancy,
    reservation: r.reservation,
    source: r.source,
    observed_at: r.observed_at,
  }
}

export const portStates = [
  ["link_state", "运行"],
  ["license_state", "授权"],
  ["occupancy", "占用"],
  ["reservation", "预占"],
] as const
export const stateLabels = {
  unknown: "未知",
  up: "在线",
  down: "离线",
  licensed: "已授权",
  unlicensed: "未授权",
  occupied: "已占用",
  free: "空闲",
  reserved: "已预占",
  unreserved: "未预占",
}

export interface PortHistoryRow {
  id: string
  kind: "port" | "module"
  asset_code: string
  device_id: string
  port_id: string
  port_name: string
  slot_key: string
  part_item_id?: string
  allocation_id?: string
  part_code: string
  part_sn: string
  valid_from: string
  valid_until?: string
  start_order_id?: string
  start_order: string
  end_order_id?: string
  end_order: string
  number: string
  wwpn: string
  mac: string
  module_sn: string
  source: string
  observed_at?: string
  record_version: number
}

export function portHistory(
  params: { page: number; page_size: number; search: string; as_of?: string },
  signal: AbortSignal,
) {
  return api.get(root + "/history", { params, signal }) as Promise<
    Envelope<PageData<PortHistoryRow>>
  >
}
