import { api } from "./api"
import type { AssetLocationInput } from "./receiving-metadata"
import type { Envelope, PageData } from "./types"

export interface Disk {
  id: string
  code: string
  serial: string
  kind: "stored" | "quarantined"
}
interface DiskMisplacement {
  part_id: string
  placement_id: string
  version: number
  source_id: string
  source_path: string
  observed: { warehouse_id: string; bin_id: string | null; path: string }
}
export interface Scan {
  misplacement?: DiskMisplacement
  id: string
  part_id: string | null
  label: string
  status: "unknown" | "misplaced" | "present"
  updated_at: string
}
export interface Debt {
  id: string
  vendor: string
  installed_code: string
}
export interface CountReview {
  differences: { label: string; reason: string; misplacement?: DiskMisplacement }[]
  movements: {
    id: string
    label: string
    order_id?: string
    receipt_id?: string
    event_type: string
    incoming: boolean
    recorded_at: string
  }[]
  outstanding: Debt[]
}
export interface StocktakeSummary {
  id: string
  version: number
  number: string
  state: "open" | "counted" | "reviewed"
  location_name: string
  created_at: string
  finished_at?: string | null
  reviewed_at: string | null
  order_id: string | null
}
export interface Stocktake extends StocktakeSummary {
  snapshot: Disk[]
  opening_debt: Debt[]
  review: CountReview
}
const root = "/assets/disk-stocktakes"
function post<T>(path: string, body: unknown, key: string) {
  return api.post(path, body, { headers: { "Idempotency-Key": key } }) as Promise<Envelope<T>>
}
export const stocktakes = {
  list: (page: number, pageSize: number, signal?: AbortSignal) =>
    api.get(root, { params: { page, page_size: pageSize }, signal }) as Promise<
      Envelope<PageData<StocktakeSummary>>
    >,
  detail: (id: string, signal?: AbortSignal) =>
    api.get(root + "/" + id, { signal }) as Promise<Envelope<Stocktake & { scans: Scan[] }>>,
  create: (location: AssetLocationInput, key: string) => post<Stocktake>(root, location, key),
  scan: (id: string, label: string, key: string) =>
    post<Scan>(root + "/" + id + "/scans", { label }, key),
  discard: (id: string, scanId: string, key: string) =>
    post<Scan>(root + "/" + id + "/scans/" + scanId + "/discard", {}, key),
  transition: (id: string, action: "finish" | "review" | "reopen", version: number, key: string) =>
    post<Stocktake>(root + "/" + id + "/" + action, { expected_version: version }, key),
}
