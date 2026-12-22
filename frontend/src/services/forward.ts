import { api } from "./api"
import type { Envelope } from "./types"

export type Route = {
  id: string
  name: string
  kind: string
  enabled: boolean
  critical: boolean
  device_id?: string
  rate: number
}
export type Job = {
  id: string
  route_id: string
  incident_id: string
  event: string
  state: string
  attempts: number
  created_at: string
}
export const forward = {
  list: (offset: number, signal: AbortSignal) =>
    api.get("/collection/forward", { params: { offset }, signal }) as Promise<
      Envelope<{ routes: Route[]; jobs: Job[] }>
    >,
  change: (route: string, action: string, job?: string, note?: string) =>
    api.post("/collection/forward", { route, action, job, note }) as Promise<Envelope<boolean>>,
}
