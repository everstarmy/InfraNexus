import { api } from "./api"
import type { Envelope } from "./types"
import type { Capability, PollRecord } from "./collection"

export type Check = {
  capability: Capability
  sample: string | null
  attempt: string | null
  interval: number
  state: string
  reason: string
  freshness: "stale" | "missing" | "fresh"
}
export type Device = {
  id: string
  asset: string
  category: string
  model: string
  node: string
  node_id: string
  enabled: boolean
  status: string
  block: string
  checks: Check[]
}
export type Runtime = {
  cpu_percent: number | null
  heap_bytes: number
  goroutines: number
  free_bytes: number | null
  lag_ms: number
  skipped: number
  merged: number
  at: string
  since: string
}
export type Durations = {
  count: number
  p50_ms: number
  p95_ms: number
  p99_ms: number
  under_second: number
  under_five: number
  under_thirty: number
  over_thirty: number
}
export type Task = Pick<PollRecord, "id" | "state" | "reason"> & {
  asset: string
  category: string
  duration_ms: number | null
  device_id: string
  capability: Capability
  node: string
  manual: boolean
  queued: string
  started: string | null
  finished: string | null
}
export type Satellite = {
  runtime: Runtime | null
  durations: Durations
  queue: { at: string; depth: number }[]
  per_minute: number | null
  drain_seconds: number | null
  id: string
  name: string
  group: string
  online: boolean
  heartbeat: string | null
  depth: number
  delta: number | null
  since: string | null
  devices: number
}
export type TaskCapacity = {
  recent: { day: string; moved: number; failures: number; removed_at: string | null }[] | null
  at: string
  database_bytes: number
  hot_bytes: number
  archive_bytes: number
  index_bytes: number
  budget_bytes: number
  daily_bytes: number | null
  forecast_bytes: number | null
  days_left: number | null
  days: number
  enabled: boolean
  archived: number
  expired: number
  last_move: string | null
  last_cleanup: string | null
}
export type MetricStorage = {
  unavailable: boolean
  checked_at: string | null
  pending: number
  oldest: string | null
  refresh_failed: boolean
  maintenance_at: string | null
  maintenance_failed: boolean
  failure_stage: "" | "compression" | "cleanup" | "deferred"
  sample_failed: boolean
  cleaned_at: string | null
  bytes: number
  daily_bytes: number | null
  forecast_bytes: number | null
  tiers: {
    tier: "raw" | "5m" | "1h" | "1d"
    at: string
    bytes: number
    before_bytes: number
    after_bytes: number
    chunks: number
    compressed: number
    cutoff: string | null
    removed_chunks: number
  }[] | null
}
export type Overview = {
  metric_storage?: MetricStorage
  capacity?: TaskCapacity
  center: Runtime | null
  center_enabled: boolean
  durations: Durations
  center_durations: Durations
  at: string
  from: string
  eligible: number
  enabled: number
  expected: number
  fresh: number
  stale: number
  missing: number
  abnormal: number
  states: Partial<Record<Task["state"], number>>
  trend: { at: string; succeeded: number; failed: number }[]
  nodes: Satellite[]
  devices: Device[]
  tasks: Task[]
  total: number
  page_size: number
}
export type OverviewParams = {
  minutes: number
  view: "devices" | "tasks"
  filter: string
  device: string
  search: string
  capability: Capability | ""
  node: string
  page: number
  size: number
}

export async function getOverview(params: OverviewParams, signal: AbortSignal) {
  const result = await (api.get("/collection/overview", { params, signal }) as Promise<
    Envelope<Overview>
  >)
  return result.data
}
