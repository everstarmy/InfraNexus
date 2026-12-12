import { parseTraceLabel } from "@/components/receiving/trace-label"
export { exactDeviceMatches } from "@/lib/asset-label"

export function parseDeviceLabel(raw: string, origin: string) {
  const label = parseTraceLabel(raw, origin)
  if (!label) return null
  if ("search" in label) return { search: label.search }
  return label.kind === "device" ? { id: label.id } : null
}
