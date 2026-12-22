import { api } from "./api"
import type { Envelope } from "./types"
import type { PortTemplate } from "./receiving-models"
import { idempotencyHeaders } from "./receiving-metadata"

export interface DevicePort {
  id: string
  device_id: string
  part_item_id?: string
  allocation_id?: string
  slot_key?: string
  device_revision_id?: string
  part_revision_id?: string
  port_name: string
  protocol: string
  connector_type: string
  speed_bps: number
  valid_from: string
  version: number
  created_by: string
  terminations: {
    id: string
    device_port_id: string
    channel: number
    number: string
    port_index?: number
  }[]
}

export interface PortHostPreview {
  host_id: string
  name: string
  slot_key: string
  original_revision_id: string
  revision_id: string
  revision_no: number
  options: { id: string; name: string; revision_no: number; count: number }[]
  existing: number
  missing: PortTemplate[]
  issue?: string
}

export interface PortPreview {
  device_id: string
  configuration_version: number
  hosts: PortHostPreview[]
  create_count: number
  existing_count: number
  conflict_count: number
  unknown_count: number
  preview_hash: string
}

interface BackfillResult {
  device_id: string
  created: number
  terminations: number
  skipped: number
  port_ids: string[]
}

export type PortSelection = { host_id: string; revision_id: string }
const root = (id: string) => `/assets/devices/${id}/ports`
export const devicePorts = {
  list: (id: string, signal: AbortSignal) =>
    api.get(root(id), { signal }) as Promise<Envelope<DevicePort[]>>,
  preview: (id: string, selections: PortSelection[], signal: AbortSignal) =>
    api.post(root(id) + "/preview", { selections }, { signal }) as Promise<Envelope<PortPreview>>,
  backfill: (id: string, selections: PortSelection[], preview_hash: string, key: string) =>
    api.post(
      root(id) + "/backfill",
      { selections, preview_hash },
      { headers: idempotencyHeaders(key) },
    ) as Promise<Envelope<BackfillResult>>,
}
