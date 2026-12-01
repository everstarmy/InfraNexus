import { api } from "./api"
import type { Envelope, PageData } from "./types"

export const buckets = {
  expiring: "30 天内到期",
  expired: "已过保",
  unknown: "期限待核实",
} as const
export type RenewalBucket = keyof typeof buckets
export interface RenewalGroup {
  group_key: string
  category: string
  number: string
  provider: string
  in_progress: number
  devices: number
  first_end: string | null
  last_end: string | null
  remaining_days: number | null
}
export function renewalUrl(bucket: RenewalBucket, group?: string, progress?: string) {
  const params = new URLSearchParams({ bucket })
  if (group) params.set("group", group)
  if (progress) params.set("progress", progress)
  return "/assets/warranty-renewals?" + params
}
export const renewals = {
  counts: (signal: AbortSignal) =>
    api.get("/assets/warranty-renewals/summary", { signal }) as Promise<
      Envelope<Record<RenewalBucket, number>>
    >,
  groups: (bucket: RenewalBucket, page: number, page_size: number, signal: AbortSignal) =>
    api.get("/assets/warranty-renewals", {
      params: { renewal_bucket: bucket, page, page_size },
      signal,
    }) as Promise<Envelope<PageData<RenewalGroup>>>,
}
