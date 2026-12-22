import { api } from "./api"
import type { Envelope } from "./types"
export type Protocol = "snmp" | "syslog"
export type Variable = {
  oid: string
  type: string
  label?: string
  display?: string
  value: string
  hex?: string
}
export type Analysis = {
  status: string
  steps: string[]
  events: { key: string; text: string; level: string; resource?: string; recovery?: boolean }[]
  variables: Variable[]
}
export type RecordRow = {
  id: string
  source: string
  node: string
  received: string
  status: string
  space: string
  version?: number
  duplicates?: number
  revision: string
  device?: string
  sample: { kind: string; version: string; oid: string }
  analysis: Analysis
}
export type Module = { name: string; entries: { name: string; oid: string }[] }
export type Policy = {
  transports?: string[]
  tls_port?: number
  protocol: Protocol
  node: string
  port: number
  enabled: boolean
  space: string
  credential?: string
  networks: string[]
  sources: unknown[]
  modules: Module[]
  rules: unknown[]
}
export type Revision = {
  id: string
  node: string
  version: number
  created_at: string
  policy: Policy
}
export type Catalog = {
  center: string
  enabled: boolean
  builtins: Module[]
  revisions: Revision[]
}
export const passive = {
  catalog: (p: Protocol, node?: string, version?: number, signal?: AbortSignal) =>
    api.get("/collection/" + p + "/catalog", { params: { node, version }, signal }) as Promise<
      Envelope<Catalog>
    >,
  list: (p: Protocol, params: Record<string, string>, signal: AbortSignal) =>
    api.get("/collection/" + p + "/records", { params, signal }) as Promise<Envelope<RecordRow[]>>,
  trial: (policy: Policy, sample_id: string) =>
    api.post("/collection/" + policy.protocol + "/trial", { policy, sample_id }) as Promise<
      Envelope<Analysis>
    >,
  publish: (policy: Policy, version: number) =>
    api.post("/collection/" + policy.protocol + "/publish", { policy, version }) as Promise<
      Envelope<boolean>
    >,
}
