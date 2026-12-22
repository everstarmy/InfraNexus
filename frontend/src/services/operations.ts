import { api } from "./api"
import type { Envelope } from "./types"
export type Release = {
  id: string
  version: string
  platform: string
  digest: string
  signature: string
}
export type Operation = {
  id: string
  node_id: string
  generation: number
  batch: string
  action: string
  state: string
  actor: string
  created_at: string
  expires_at: string
  release_id?: string
  report?: {
    platform: string
    level: string
    mode: string
    version: string
    assignments: number
    events?: string[]
  }
}
const path = "/collection/operations"
export const operations = {
  list: (offset: number, signal: AbortSignal) =>
    api.get(path, { params: { offset }, signal }) as Promise<
      Envelope<{ jobs: Operation[]; releases: Release[] }>
    >,
  submit: (
    action: string,
    targets: { node_id: string; generation: number }[],
    canary: number,
    id?: string,
    batch?: string,
  ) =>
    api.post(path, { action, targets, canary, release: id ? { id } : undefined, batch }) as Promise<
      Envelope<boolean>
    >,
  upload: async (file: File, metadata: File, progress: (value: number) => void) => {
    if (!file.size || file.size > 96 * 1024 * 1024 || metadata.size > 4096) throw new Error("size")
    const release = JSON.parse(await metadata.text()) as Release
    for (let offset = 0; offset < file.size; offset += 4194304) {
      const end = Math.min(offset + 4194304, file.size)
      const bytes = new Uint8Array(await file.slice(offset, end).arrayBuffer())
      let raw = ""
      for (let i = 0; i < bytes.length; i += 16384)
        raw += String.fromCharCode(...bytes.subarray(i, i + 16384))
      await api.post(
        path + "/releases",
        { action: "upload", release, offset, final: end === file.size, data: btoa(raw) },
        { timeout: 60000 },
      )
      progress(Math.floor((end * 100) / file.size))
    }
  },
}
