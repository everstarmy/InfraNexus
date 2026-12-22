import { api } from "./api"
import type { Envelope } from "./types"

export type MetricBucket = {
  time: string
  value: number | null
  count: number
  sum: number | null
  min: number | null
  max: number | null
  min_at: string | null
  max_at: string | null
  first: number | null
  last: number | null
  gap: boolean
  reset: boolean
  period_seconds: number
  coverage: number
}
export type MetricSeries = {
  enabled: boolean
  tier: string
  from: string
  to: string
  points: MetricBucket[]
}
export function getMetricSeries(
  id: string,
  params: { subject: string; key: string; from: string; to: string; tier: string },
  signal: AbortSignal,
) {
  return api.get("/collection/metrics/" + encodeURIComponent(id), { params, signal }) as Promise<
    Envelope<MetricSeries>
  >
}
