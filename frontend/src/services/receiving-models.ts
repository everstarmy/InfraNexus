import type { BrocadeOverride } from "@/lib/brocade-models"
import { api } from "./api"
import {
  idempotencyHeaders,
  type AssetActionDTO,
  type AssetSpec,
} from "./receiving-metadata"
import type { Envelope, PageData } from "./types"

export type ModelRevisionState = "draft" | "published"
export type MountingType = "rack" | "blade" | "standalone"

export interface ModelStandardComponentDTO {
  id: string
  version: number
  created_at: string
  updated_at: string
  device_model_revision_id: string
  part_model_revision_id: string
  quantity: number
  required: boolean
}

export interface ModelCompatibilityDTO {
  id: string
  version: number
  created_at: string
  updated_at: string
  device_model_id: string
  part_model_revision_id: string
  status: "confirmed"
  evidence_note: string
  confirmed_by?: string | null
  confirmed_at?: string | null
}

export interface PortTemplate {
  name: string
  protocol: string
  connector: string
  speed_mbps: number
  channels: { number: string; index?: number }[]
}

export interface CatalogRevisionDTO {
  port_templates?: PortTemplate[]
  id: string
  version: number
  created_at: string
  updated_at: string
  model_id: string
  name?: string
  description?: string
  status?: number
  revision_no: number
  state: ModelRevisionState
  tracking_mode?: string
  unit?: string
  spec: AssetSpec
  published_at: string | null
  published_by: string | null
  standard_components?: ModelStandardComponentDTO[]
}

export interface CompatibleComponentOptionDTO {
  part_model_id: string
  part_model_revision_id: string
  manufacturer_id: string
  name: string
  part_no: string
  kind: string
  revision_no: number
  spec: AssetSpec
}

export interface CompatibleComponentListParams {
  page?: number
  page_size?: number
  kind?: string
  search?: string
}

export interface DeviceRevisionListParams {
  page?: number
  page_size?: number
  state?: ModelRevisionState
  status?: number
  selectable?: boolean
}

export interface DevicePhysicalSpec {
  mounting_type: MountingType
  height_u: number | null
  rated_power_w: number | null
  spec: AssetSpec
}

export interface CatalogModelDTO {
  brocade_model?: BrocadeOverride
  physical_spec?: DevicePhysicalSpec | null
  id: string
  version: number
  created_at: string
  updated_at: string
  manufacturer_id: string
  name: string
  part_no?: string
  model_name?: string
  kind?: string
  category?: string
  status: number
  description: string
  latest_published_revision?: CatalogRevisionDTO | null
  published_revision_count?: number
  active_revision_count?: number
}

export interface ComponentModelCreateInput {
  manufacturer_id: string
  name: string
  part_no: string
  kind: string
  description: string
}

export interface DeviceModelCreateInput {
  brocade_model?: BrocadeOverride
  manufacturer_id: string
  name: string
  model_name: string
  category: string
  description: string
}

export interface CatalogModelUpdateInput {
  brocade_model?: BrocadeOverride
  name: string
  description: string
}

export interface ModelStandardComponentInput {
  id?: string
  part_model_revision_id: string
  quantity: number
  required: boolean
}

export interface ModelCompatibilityInput {
  part_model_revision_id: string
  evidence_note: string
}

export interface ComponentRevisionUpdateInput {
  port_templates?: PortTemplate[]
  tracking_mode: "individual"
  unit: "piece"
  spec: AssetSpec
}

export interface DeviceRevisionUpdateInput {
  port_templates?: PortTemplate[]
  name: string
  description: string
  standard_components: ModelStandardComponentInput[]
}

export interface ModelListParams {
  page?: number
  page_size?: number
  search?: string
  manufacturer_id?: string
  kind?: string
  category?: string
  status?: number
  selectable?: boolean
  created_from?: string
  created_to?: string
}

function createCatalogClient<TCreate, TRevUpdate>(basePath: string) {
  return {
    list: (params?: ModelListParams, signal?: AbortSignal) =>
      api.get(basePath, { params, signal }) as Promise<Envelope<PageData<CatalogModelDTO>>>,
    get: (id: string, signal?: AbortSignal) =>
      api.get(`${basePath}/${id}`, { signal }) as Promise<Envelope<CatalogModelDTO>>,
    create: (data: TCreate, idempotencyKey: string) =>
      api.post(basePath, data, { headers: idempotencyHeaders(idempotencyKey) }) as Promise<Envelope<CatalogModelDTO>>,
    update: (id: string, expectedVersion: number, data: CatalogModelUpdateInput) =>
      api.put(`${basePath}/${id}`, { expected_version: expectedVersion, data }) as Promise<Envelope<CatalogModelDTO>>,
    setStatus: (id: string, expectedVersion: number, status: number) =>
      api.patch(`${basePath}/${id}/status`, { expected_version: expectedVersion, status }) as Promise<Envelope<CatalogModelDTO>>,
    remove: (id: string, expectedVersion: number) =>
      api.delete(`${basePath}/${id}`, { params: { expected_version: expectedVersion } }) as Promise<Envelope<{ deleted: boolean }>>,
    history: (id: string, params?: { page?: number; page_size?: number }, signal?: AbortSignal) =>
      api.get(`${basePath}/${id}/history`, { params, signal }) as Promise<Envelope<PageData<AssetActionDTO>>>,
    references: (id: string, signal?: AbortSignal) =>
      api.get(`${basePath}/${id}/references`, { signal }) as Promise<Envelope<{ revisions: number }>>,
    listRevisions: (id: string, params?: { page?: number; page_size?: number; state?: ModelRevisionState }, signal?: AbortSignal) =>
      api.get(`${basePath}/${id}/revisions`, { params, signal }) as Promise<Envelope<PageData<CatalogRevisionDTO>>>,
    getRevision: (id: string, revId: string, signal?: AbortSignal) =>
      api.get(`${basePath}/${id}/revisions/${revId}`, { signal }) as Promise<Envelope<CatalogRevisionDTO>>,
    createRevision: (id: string, fromRevisionId: string | null, idempotencyKey: string) =>
      api.post(
        `${basePath}/${id}/revisions`,
        { from_revision_id: fromRevisionId },
        { headers: idempotencyHeaders(idempotencyKey) },
      ) as Promise<Envelope<CatalogRevisionDTO>>,
    updateRevision: (id: string, revId: string, expectedVersion: number, data: TRevUpdate) =>
      api.put(`${basePath}/${id}/revisions/${revId}`, {
        expected_version: expectedVersion,
        data,
      }) as Promise<Envelope<CatalogRevisionDTO>>,
    deleteRevision: (id: string, revId: string, expectedVersion: number) =>
      api.delete(`${basePath}/${id}/revisions/${revId}`, {
        params: { expected_version: expectedVersion },
      }) as Promise<Envelope<{ deleted: boolean }>>,
    publishRevision: (id: string, revId: string, expectedVersion: number, idempotencyKey: string) =>
      api.post(
        `${basePath}/${id}/revisions/${revId}/publish`,
        { expected_version: expectedVersion },
        { headers: idempotencyHeaders(idempotencyKey) },
      ) as Promise<Envelope<CatalogRevisionDTO>>,
  }
}

export const componentModelsService = createCatalogClient<ComponentModelCreateInput, ComponentRevisionUpdateInput>(
  "/model-management/component-models",
)

const baseDeviceModelsClient = createCatalogClient<DeviceModelCreateInput, DeviceRevisionUpdateInput>(
  "/model-management/device-models",
)

export const deviceModelsService = {
  ...baseDeviceModelsClient,
  updatePhysicalSpec: (id: string, expectedVersion: number, data: DevicePhysicalSpec) =>
    api.put(`/model-management/device-models/${id}/physical-spec`, {
      expected_version: expectedVersion, data,
    }) as Promise<Envelope<CatalogModelDTO>>,
  listCompatibilities: (id: string, page: number, signal?: AbortSignal) =>
    api.get(`/model-management/device-models/${id}/compatibilities`, {
      params: { page, page_size: 100 }, signal,
    }) as Promise<Envelope<PageData<ModelCompatibilityDTO>>>,
  appendCompatibility: (id: string, data: ModelCompatibilityInput, idempotencyKey: string) =>
    api.post(`/model-management/device-models/${id}/compatibilities`, data, {
      headers: idempotencyHeaders(idempotencyKey),
    }) as Promise<Envelope<ModelCompatibilityDTO>>,
  listRevisions: (id: string, params?: DeviceRevisionListParams, signal?: AbortSignal) =>
    api.get(`/model-management/device-models/${id}/revisions`, { params, signal }) as Promise<
      Envelope<PageData<CatalogRevisionDTO>>
    >,
  setRevisionStatus: (id: string, revId: string, expectedVersion: number, status: number) =>
    api.patch(`/model-management/device-models/${id}/revisions/${revId}/status`, {
      expected_version: expectedVersion,
      status,
    }) as Promise<Envelope<CatalogRevisionDTO>>,
  listCompatibleComponents: (
    id: string,
    revId: string,
    params?: CompatibleComponentListParams,
    signal?: AbortSignal,
  ) =>
    api.get(`/model-management/device-models/${id}/revisions/${revId}/compatible-components`, {
      params,
      signal,
    }) as Promise<Envelope<PageData<CompatibleComponentOptionDTO>>>,
}

export function formatRevisionTitle(rev: { name?: string | null; revision_no: number }): string {
  const name = rev.name?.trim()
  return name ? `${name} · v${rev.revision_no}` : `v${rev.revision_no}`
}

export function formatCompatibleComponentLabel(opt: CompatibleComponentOptionDTO): string {
  return `${opt.name} (${opt.part_no || opt.kind}) · v${opt.revision_no}`
}

export interface PublishedRevisionOption {
  model: CatalogModelDTO
  revision: CatalogRevisionDTO
  label: string
}

async function listPublishedRevisionOptions(
  client: ReturnType<typeof createCatalogClient<never, never>>,
  signal?: AbortSignal,
): Promise<PublishedRevisionOption[]> {
  const modelsRes = await client.list({ page: 1, page_size: 100 }, signal)
  const withRev = modelsRes.data.items.filter((m) => Boolean(m.latest_published_revision))
  const revLists = await Promise.all(
    withRev.map(async (model) => {
      const revsRes = await client.listRevisions(model.id, { state: "published", page: 1, page_size: 100 }, signal)
      return revsRes.data.items.map((revision) => {
        const code = model.part_no || model.model_name || model.kind || model.category || ""
        const codePart = code && code !== model.name ? ` (${code})` : ""
        return {
          model,
          revision,
          label: `${model.name}${codePart} · ${formatRevisionTitle(revision)}`,
        }
      })
    }),
  )
  return revLists.flat()
}

export const listPublishedComponentRevisions = (signal?: AbortSignal) =>
  listPublishedRevisionOptions(
    componentModelsService as unknown as ReturnType<typeof createCatalogClient<never, never>>,
    signal,
  )

export const listPublishedDeviceRevisions = (signal?: AbortSignal) =>
  listPublishedRevisionOptions(
    deviceModelsService as unknown as ReturnType<typeof createCatalogClient<never, never>>,
    signal,
  )

export async function listSelectableDeviceRevisions(
  modelId: string,
  signal?: AbortSignal,
): Promise<CatalogRevisionDTO[]> {
  const res = await deviceModelsService.listRevisions(
    modelId,
    { selectable: true, page: 1, page_size: 100 },
    signal,
  )
  return res.data.items
}
