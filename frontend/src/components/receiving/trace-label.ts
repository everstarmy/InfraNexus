import type { TraceKind, TraceLabel } from "@/lib/asset-label"
import { serialFromLabel, validateSerialLabel } from "./serial-label"

const paths: Record<string, TraceKind> = {
  "/assets/devices": "device",
  "/assets/servers": "device",
  "/assets/fc-switches": "device",
  "/assets/storage": "device",
  "/assets/components": "component",
  "/arrival-orders": "order",
  "/receipts": "receipt",
  "/work-orders": "work",
}
const detail = /^(\/.+)\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\/?$/i

export function parseTraceLabel(raw: string, origin: string): TraceLabel | null {
  const text = raw.trim()
  if (/^(?:https?:|\/)/i.test(text)) {
    try {
      const url = new URL(text, origin)
      if (url.origin !== origin || url.username || url.password) return null
      const match = detail.exec(url.pathname)
      const kind = match && paths[match[1].toLowerCase()]
      return kind ? { kind, id: match[2] } : null
    } catch {
      return null
    }
  }
  if (validateSerialLabel(text) || /^[a-z][\w+.-]*:\/\//i.test(text)) return null
  return { search: serialFromLabel(text) }
}
