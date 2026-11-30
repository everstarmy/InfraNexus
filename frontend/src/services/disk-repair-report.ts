import { api } from "./api"
import type { Envelope, PageData } from "./types"
export interface RepairGroup {
  id: string
  model_id: string
  model_name: string
  part_no: string
  warehouse_key: string
  warehouse_name: string
  vendor: string
  failures: number
  advances: number
  replenished_count: number
  average_hours: number | null
}
export interface RepairDetail {
  id: string
  order_id: string
  order_number: string
  failed_label: string
  supply: "stock" | "vendor"
  replenished: boolean
  hours: number | null
}
const path = "/assets/disk-repair-report"
export const repairReport = {
  groups: (month: string, page: number, page_size: number, signal?: AbortSignal) =>
    api.get(path, { params: { month, page, page_size }, signal }) as Promise<
      Envelope<PageData<RepairGroup>>
    >,
  details: (month: string, g: RepairGroup, page: number, page_size: number, signal?: AbortSignal) =>
    api.get(path + "/details", {
      params: {
        month,
        part_model_id: g.model_id,
        warehouse_id: g.warehouse_key,
        vendor: g.vendor,
        page,
        page_size,
      },
      signal,
    }) as Promise<Envelope<PageData<RepairDetail>>>,
}
