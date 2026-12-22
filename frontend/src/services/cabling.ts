import { api } from "./api"
import { createIdempotencyKey, idempotencyHeaders } from "./receiving-metadata"
import type { Envelope, PageData } from "./types"

export type Polarity = "straight" | "reverse" | "unknown"
export interface Frame {
  id: string
  code: string
  name: string
  kind: "panel" | "odf"
  location: string
  trays: number
  ports_per_tray: number
  connector: string
  lanes: number
  mapped: number
  occupied: number
}
export interface Face {
  id: string
  port_id?: string
  frame_id?: string
  device_port_id?: string
  tray_no: number
  port_no: number
  side: "front" | "rear" | "device"
  label: string
  version: number
  connector: string
  lanes: number
  polarity: Polarity
  evidence: string
  connection_id?: string
  end_label: string
}
export interface CableRow {
  id: string
  code: string
  kind: "patch" | "trunk"
  media: string
  length_m: number
  core_count: number
  connector_a: string
  connector_b: string
  width_a: number
  width_b: number
  polarity: Polarity
  occupied: number
  version: number
  evidence: string
}
export interface End {
  reserved: number
  in_use: number
  pending_release: number
  id: string
  cable_id: string
  label: string
  side: "A" | "B"
  kind: "patch" | "trunk"
  connector: string
  version: number
  first_lane: number
  lanes: number
  face_label: string
  connection_id?: string
}
export interface Core {
  id: string
  code: string
  core_no: number
  a_channel: number
  b_channel?: number
  pair_no?: number
}
export interface Connection {
  connect_order_id?: string
  disconnect_order_id?: string
  end_id: string
  id: string
  face_label: string
  end_label: string
  evidence: string
  removal_note: string
  connected_at: string
  disconnected_at?: string
  device_port_id?: string
}
export interface CabRows {
  frames: Frame
  faces: Face
  cables: CableRow
  ends: End
  cores: Core
  connections: Connection
  locations: { id: string; label: string; room_id?: string }
}
export type CabParams = {
  frame_id?: string
  cable_id?: string
  side?: string
  connector?: string
  available?: boolean
  search?: string
  page?: number
  page_size?: number
}
const base = "/assets/cabling/"
export async function cabList<K extends keyof CabRows>(
  kind: K,
  params: CabParams,
  signal: AbortSignal,
) {
  const response = (await api.get(base + kind, { params, signal })) as Envelope<
    PageData<CabRows[K]>
  >
  return response.data
}
export type CabCommand =
  | {
      path: "frames"
      body: {
        code: string
        name: string
        kind: string
        room_id: string
        rack_id?: string
        trays: number
        ports_per_tray: number
        connector: string
      }
    }
  | {
      path: "cables"
      body: {
        code: string
        kind: string
        media: string
        length_m: number
        core_count: number
        connector_a: string
        connector_b: string
        polarity: string
      }
    }
  | {
      path: `${"ports" | "cables"}/${string}/mapping`
      body: { expected_version: number; polarity: string; evidence: string }
    }
  | {
      path: `ends/${string}/connect`
      body: { expected_version: number; termination_id: string; evidence: string }
    }
  | {
      path: `ends/${string}/disconnect`
      body: { expected_version: number; connection_id: string; evidence: string }
    }
export function cabWrite(cmd: CabCommand) {
  return api.post(base + cmd.path, cmd.body, {
    headers: idempotencyHeaders(createIdempotencyKey("cabling")),
  }) as Promise<Envelope<{ id: string; version: number }>>
}

export type TraceSource = { kind: "device" | "face" | "end"; id: string; at?: string }
type Stop = "device" | "open" | "unknown" | "loop" | "limit" | "inconsistent"
export interface CabTrace {
  as_of: string
  width: number
  version: string
  left: Stop
  right: Stop
  hops: {
    id: string
    label: string
    kind: "device" | "front" | "rear" | "end"
    lane: number
    core: number
    via: "" | "plug" | "straight" | "reverse" | "copper"
    reference: string
  }[]
}
export async function getTrace(source: TraceSource, lane: number, signal: AbortSignal) {
  const res = (await api.get(base + "trace/" + source.id, {
    params: { kind: source.kind, lane, as_of: source.at },
    signal,
  })) as Envelope<CabTrace>
  return res.data
}

export type BatchMode = "batch" | "wiring"
export interface CableCheck {
  row: number
  error: string
  summary: string
  work?: import("./work-orders").CableWork
}
export type CableBatchResult = {
  hash: string
  ready: boolean
  rows: CableCheck[]
  imported: number
}
export async function cableBatch(
  mode: BatchMode,
  rows: string[][],
  commit?: { hash: string; key: string },
) {
  const response = (await api.post(
    base + (commit ? "batch/import" : mode + "/preview"),
    { rows: rows.map((cells) => ({ cells })), hash: commit?.hash },
    commit ? { headers: idempotencyHeaders(commit.key) } : undefined,
  )) as Envelope<CableBatchResult>
  return response.data
}
export interface PathChoice {
  source: string
  destination: string
  media: string
  lane: number
  paths: CabTrace[]
}
export async function availablePaths(
  params: {
    face_id: string
    connector: string
    media: string
    destination: string
    channels: number
  },
  signal: AbortSignal,
) {
  const response = (await api.post(base + "paths/preview", params, { signal })) as Envelope<{
    items: PathChoice[]
  }>
  return response.data.items
}
