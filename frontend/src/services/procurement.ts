import { api } from "./api"
import { idempotencyHeaders } from "./receiving-metadata"
import type { ArrivalOrderDTO } from "./arrival-orders"
import type { Envelope, PageData } from "./types"

export interface Warranty {
  months?: number
  start_date?: string | null
  end_date?: string | null
  provider?: string
}
export interface OrderContract {
  id: string
  revision: number
  filename: string
  kind: "original" | "supplement"
}
export interface SupplierSpend {
  supplier_id: string
  supplier_name: string
  order_count: number
  unpriced_lines: number
  ordered_cents: string
  accepted_cents: string
  pending_cents: string
  closed_cents: string
}
interface Pricing {
  total_cents: number | null
  lines: {
    line_id: string
    line_no: number
    quantity: number
    unit_price_cents: number | null
    amount_cents: number | null
  }[]
}
export const procurement = {
  contracts: (id: string, page: number, signal: AbortSignal) =>
    api.get(`/arrival-orders/${id}/contracts`, {
      params: { page, page_size: 10 },
      signal,
    }) as Promise<Envelope<PageData<OrderContract>>>,
  upload: (id: string, form: FormData, key: string) =>
    api.post(`/arrival-orders/${id}/contracts`, form, {
      headers: { ...idempotencyHeaders(key), "Content-Type": "multipart/form-data" },
    }) as Promise<Envelope<{ contract: OrderContract; order_version: number }>>,
  downloadUrl: (id: string, fileId: string) =>
    api.getUri({ url: `/arrival-orders/${id}/contracts/${fileId}/content` }),
  submit: (
    id: string,
    version: number,
    prices: { line_id: string; unit_price_cents: number }[],
    key: string,
  ) =>
    api.post(
      `/arrival-orders/${id}/submit`,
      { expected_version: version, prices },
      { headers: idempotencyHeaders(key) },
    ) as Promise<Envelope<ArrivalOrderDTO>>,
  pricing: (id: string, signal: AbortSignal) =>
    api.get(`/arrival-orders/${id}/pricing`, { signal }) as Promise<Envelope<Pricing>>,
  cost: (id: string, signal: AbortSignal) =>
    api.get(`/assets/devices/${id}/acquisition-cost`, { signal }) as Promise<
      Envelope<{ acquisition_cents: number | null }>
    >,
  spend: (
    params: {
      page: number
      page_size: number
      supplier_id?: string
      created_from?: string
      created_to?: string
    },
    signal: AbortSignal,
  ) =>
    api.get("/reports/supplier-procurement", { params, signal }) as Promise<
      Envelope<PageData<SupplierSpend>>
    >,
}
