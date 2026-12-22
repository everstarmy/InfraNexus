import { api } from "./api"
import type { Envelope } from "./types"
export type Incident = {
  id: string
  asset_code: string
  node_id?: string
  title?: string
  summary?: string
  auto_muted?: boolean
  calendar_muted?: boolean
  resource: string
  code: string
  rule: string
  state: string
  level: string
  occurrences: number
  first_at: string
  last_at: string
  ended_at?: string
  pending: number
  required: number
  repair_id?: string
  suppressed: boolean
}
type Page = {
  platform?: { active: number; critical: number; muted: number }
  items: Incident[]
  more: boolean
  steps: {
    id: string
    at: string
    action: string
    source: string
    actor?: string
    note: string
    evidence: string
  }[]
  holds: {
    id: string
    reason: string
    note: string
    parent?: string
    starts: string
    until_at: string
  }[]
}
export const incidents = {
  list: (
    params: {
      scope?: "platform" | "device"
      device?: string
      history?: boolean
      id?: string
      offset: number
    },
    signal: AbortSignal,
  ) => api.get("/collection/incidents", { params, signal }) as Promise<Envelope<Page>>,
  act: (
    id: string,
    input: { action: string; note: string; reference?: string; starts?: string; until?: string },
  ) => api.post("/collection/incidents/" + id + "/actions", input) as Promise<Envelope<boolean>>,
}
