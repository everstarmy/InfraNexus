import type { AssetDeviceDTO } from "@/services/assets"

export const tracePermissions = {
  device: "assets:devices:read",
  component: "assets:components:read",
  receipt: "receipts:read",
  order: "arrival-orders:read",
  work: "work-orders:read",
} as const

export type TraceKind = keyof typeof tracePermissions
export type TraceLabel = { search: string } | { kind: TraceKind; id: string }

export function exactDeviceMatches<T extends Pick<AssetDeviceDTO, "asset_code" | "serial_number">>(
  devices: T[],
  search: string,
) {
  const key = search.toUpperCase()
  return devices.filter(
    (d) => d.asset_code.toUpperCase() === key || d.serial_number?.toUpperCase() === key,
  )
}
