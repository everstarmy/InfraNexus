import { api } from "./api"
import type { Envelope } from "./types"

export type Rules = {
  offline_sec: number
  backlog_min: number
  lag_sec: number
  lag_clear_sec: number
  overload_sec: number
  min_tasks: number
  rate_pct: number
  rate_clear_pct: number
  stale_min: number
  disk_mib: number
  disk_critical_mib: number
  disk_clear_mib: number
  inbox: "warning" | "critical"
  external: "warning" | "critical"
  repeat_min: number
  repeat_limit: number
  escalate_min: number
}
export type Maintenance = { name: string; group: string; start: string; end: string }
export type StorageRules = {
  budget_mib: number
  warn_pct: number
  clear_pct: number
  days: number
  backlog_min: number
  silence_min: number
}
export type Config = {
  storage: StorageRules
  global: Rules
  groups: Record<string, Rules>
  windows: Maintenance[]
}
export type PolicyPage = {
  revision: number
  config: Config
  nodes: Record<string, number>
  history: { at: string; actor: string; revision: number }[]
}
const path = "/collection/alert-policy"
export const policy = {
  read: (signal: AbortSignal) => api.get(path, { signal }) as Promise<Envelope<PolicyPage>>,
  publish: (revision: number, config: Config) =>
    api.put(path, { revision, config }) as Promise<Envelope<number>>,
}
