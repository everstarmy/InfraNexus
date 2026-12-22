import { api } from "./api"
import type { Envelope } from "./types"

export type ConfigVersion = {
  version: number
  observed_at: string
  last_seen_at: string
  source: string
  snapshot?: {
    firmware: string
    objects: Array<{
      name: string
      kind: string
      fid?: number
      context: string
      members: string[]
      attributes?: Record<string, string>
    }>
  }
}
export type Part = {
  spec: import("./receiving-metadata").AssetSpec
  start_order: string
  end_order: string
  id: string
  kind: string
  model: string
  revision_id: string
  quantity: number
  slot: string
  serial: string
  placement: string
  required: boolean
  recorded_at: string
  ended_at: string | null
  start_action_id: string | null
  end_action_id: string | null
}
export type Unit = { kind: string; slot: string; serial: string; model: string; revision: string }
export type Evidence = {
  id: string
  version: number
  observed_at: string
  last_seen_at: string
  source: string
  parts: Unit[]
  reviewed_at: string | null
  note: string
  action_id: string | null
}
export type Ledger = {
  purchase: string
  device_model: string
  accepted_at: string | null
  purchased: Part[]
  accepted: Part[]
  allocations: Part[]
  observations: Evidence[]
}
const historyPath = (id: string) => "/collection/hardware-history/" + encodeURIComponent(id)
export function getLedger(id: string, at: string, signal: AbortSignal, version?: number) {
  return api.get(historyPath(id), { params: { at: at || undefined, version }, signal }) as Promise<
    Envelope<Ledger>
  >
}
export function reviewHardware(id: string, evidence_id: string, action_id: string, note: string) {
  return api.post(historyPath(id) + "/review", {
    evidence_id,
    action_id: action_id || null,
    note,
  }) as Promise<Envelope<boolean>>
}
export function getConfigVersions(
  id: string,
  params: { at?: string; version?: number; before?: number },
  signal: AbortSignal,
) {
  return api.get("/collection/config-history/" + encodeURIComponent(id), {
    params,
    signal,
  }) as Promise<Envelope<ConfigVersion[]>>
}
