import { api } from "./api"
import { idempotencyHeaders } from "./receiving-metadata"
import type { Envelope, PageData } from "./types"

export const supplyReadPermission = "model-management:device-models:supply-read"
export const supplyManagePermission = "model-management:device-models:supply-manage"
export const supplyModelsKey = ["receiving", "supply-models"] as const

export type SupplySide = "model" | "supplier"

export interface SupplyRelation {
  id: string
  supplier_id: string
  device_model_id: string
  status: number
  version: number
  note: string
}

export interface SupplyView extends SupplyRelation {
  supplier_name: string
  supplier_type: number
  supplier_status: number
  device_model_name: string
  device_model_number: string
  device_model_status: number
}

function base(side: SupplySide, id: string) {
  return side === "model"
    ? `/model-management/device-models/${id}/suppliers`
    : `/vendor-management/companies/${id}/supply-models`
}

export const supplyModelsService = {
  list: (side: SupplySide, id: string, params: { page: number; page_size: number; search: string; status?: number; counterpart_ids?: string }, signal?: AbortSignal) =>
    api.get(base(side, id), { params, signal }) as Promise<Envelope<PageData<SupplyView>>>,
  add: (side: SupplySide, id: string, ids: string[], key: string) =>
    api.post(base(side, id), side === "model" ? { supplier_ids: ids } : { device_model_ids: ids }, { headers: idempotencyHeaders(key) }) as Promise<Envelope<SupplyRelation[]>>,
  update: (side: SupplySide, id: string, relation: SupplyRelation, changes: { status?: number; note?: string }) =>
    api.patch(`${base(side, id)}/${relation.id}`, { expected_version: relation.version, ...changes }) as Promise<Envelope<SupplyRelation>>,
}
