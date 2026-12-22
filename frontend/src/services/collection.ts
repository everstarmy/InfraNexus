import { api } from "./api"
import type { Envelope } from "./types"

export type Credential = {
  id: string
  name: string
  kind: string
  version: number
  revoked: boolean
  references: number
}
export type Catalog = {
  nodes: { id: string; name: string; kind: string }[]
  credentials: { id: string; name: string; kind: string }[]
  adapters: { id: string; code: string; category: string; validation_level: string }[]
}
export type CollectionRow = {
  can_probe?: boolean
  runnable?: Capability[]
  device_id: string
  asset_code: string
  model_id: string
  model_name: string
  category: string
  mapping_version: number
  adapter: string
  validation_level: string
  version: number
  node: string
  credential: string
  enabled: boolean
  block: string
  targets: number
  pause_order_id: string | null
  shared_assets: string[]
  addresses: { id: string; address: string; role: string }[]
  address_ids: string[]
  failback: string
  delay_seconds: number | null
}
export type Batch = {
  devices: { device_id: string; version: number; address_ids?: string[] }[]
  credential_id?: string
  node_id?: string
  enabled?: boolean
  failback?: string
  delay_seconds?: number
}
export type Plan = { ready: boolean; preview: string; items: CollectionRow[] }
const root = "/collection"
export const collection = {
  catalog: (signal?: AbortSignal) =>
    api.get(root + "/catalog", { signal }) as Promise<Envelope<Catalog>>,
  query: (ids: string[], signal?: AbortSignal) =>
    api.post(root + "/devices/query", { ids }, { signal }) as Promise<Envelope<CollectionRow[]>>,
  bind: (row: CollectionRow, adapter_id: string) =>
    api.put(root + "/model", { adapter_id, model_id: row.model_id, version: row.mapping_version }),
  preview: (batch: Batch) => api.post(root + "/devices/preview", batch) as Promise<Envelope<Plan>>,
  apply: (batch: Batch, preview: string) =>
    api.post(root + "/devices/apply", { ...batch, preview }) as Promise<Envelope<Plan>>,
  credentials: (signal?: AbortSignal) =>
    api.get(root + "/credentials", { signal }) as Promise<Envelope<Credential[]>>,
  saveCredential: (
    value: { name: string; kind: string; username: string; secret: string },
    original?: Credential,
  ) =>
    api.post(root + "/credentials" + (original ? "/" + original.id + "/rotate" : ""), {
      ...value,
      version: original?.version,
    }),
  revoke: (credential: Credential) =>
    api.post(root + "/credentials/" + credential.id + "/revoke", { version: credential.version }),
}

export const capabilities = {
  probe: "连通性",
  configuration: "配置",
  health: "健康",
  performance: "性能",
  alerts: "告警",
}
export type Capability = keyof typeof capabilities
export type PollPolicy = {
  scope: string
  capability: Capability
  enabled: boolean
  interval_seconds: number
  timeout_seconds: number
  version: number
}
export type PollRecord = {
  id: string
  state: "queued" | "running" | "succeeded" | "canceled" | "failed" | "expired"
  reason: string
  deadline: string
  capability: Capability
}
export const polls = {
  test: (device: CollectionRow) =>
    api.post(root + "/test", { device_id: device.device_id, version: device.version }) as Promise<
      Envelope<{ failure: string; address_id: string }>
    >,
  policies: (signal?: AbortSignal) =>
    api.get(root + "/policies", { signal }) as Promise<Envelope<PollPolicy[]>>,
  save: (policy: PollPolicy) => api.put(root + "/policies", policy),
  run: (d: CollectionRow, capability: Capability) =>
    api.post(root + "/tasks", {
      device_id: d.device_id,
      version: d.version,
      capability,
    }) as Promise<Envelope<PollRecord>>,
  task: (id: string, signal?: AbortSignal) =>
    api.get(root + "/tasks/" + id, { signal }) as Promise<Envelope<PollRecord>>,
  stream: (id: string) =>
    new EventSource(api.getUri({ url: root + "/tasks/" + id }), { withCredentials: true }),
}

export const reasons: Record<string, string> = {
  identity: "设备身份不匹配",
  transient: "设备暂不可用",
  storage: "观测保存失败",
  stale: "配置已变化",
  older_observation: "观测时间未更新",
  authentication: "认证失败",
  permission: "权限不足",
  timeout: "超时",
  network: "网络不可达",
  parse: "响应解析失败",
  certificate: "证书异常",
  unsupported: "能力不支持",
  rate_limit: "设备限流",
  stale_or_blocked: "任务失效或暂停",
  shutdown: "服务停止",
}
