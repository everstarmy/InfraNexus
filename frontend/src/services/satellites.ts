import { api } from "./api"
import type { Envelope } from "./types"

export type Gap = {
  id: string
  task_id: string
  capability: string
  reason: string
  observed_at: string
}
export type Satellite = {
  lease_hours: number
  lease_until: string | null
  free_bytes: number
  gap_count: number
  recent_gaps: Gap[]
  request_id: string
  node_id: string
  key_fingerprint: string
  state: "pending" | "expired" | "approved"
  online: boolean
  generation: number
  name: string
  group_name: string
  networks: string[]
  backlog_since?: string | null
  queue_delta?: number | null
  clock_offset_ms?: number | null
  devices?: number
  active_tasks?: number
  queue_depth: number
  last_heartbeat_at: string | null
  node_version: string
  expires_at: string
}
const path = "/collection/satellites"
export const satellites = {
  list: (signal: AbortSignal) => api.get(path, { signal }) as Promise<Envelope<Satellite[]>>,
  approve: (
    row: Satellite,
    body: {
      lease_hours?: number
      name: string
      group: string
      pairing_code: string
      networks: string[]
    },
  ) => api.post(path + "/" + row.request_id + "/approve", body),
  reject: (row: Satellite) => api.post(path + "/" + row.request_id + "/reject", {}),
  revoke: (row: Satellite) =>
    api.post(path + "/" + row.node_id + "/revoke", { generation: row.generation }),
}
