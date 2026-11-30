import { api } from "./api"
import type { AssetLocationInput } from "./receiving-metadata"
import type { Envelope, PageData } from "./types"

export interface StockPolicy {
  id: string
  version: number
  model_id: string
  location_id: string
  minimum: number
}
export interface StockBalance extends StockPolicy {
  model_name: string
  part_no: string
  location_name: string
  available: number
  outstanding: number
  shortage: number
}

const path = "/assets/disk-stock-policies"
export const diskStockPolicies = {
  list: (page: number, size: number, low: boolean, signal?: AbortSignal) =>
    api.get(path, {
      params: { page, page_size: size, state: low ? "low" : undefined },
      signal,
    }) as Promise<Envelope<PageData<StockBalance>>>,
  create: (model_id: string, location: AssetLocationInput, minimum: number, key: string) =>
    api.post(
      path,
      { model_id, location, minimum },
      { headers: { "Idempotency-Key": key } },
    ) as Promise<Envelope<StockPolicy>>,
  update: (row: StockBalance, minimum: number, key: string) =>
    api.put(
      path + "/" + row.id,
      { expected_version: row.version, minimum },
      { headers: { "Idempotency-Key": key } },
    ) as Promise<Envelope<StockPolicy>>,
}
