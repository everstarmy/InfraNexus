import type { RackUnit } from "@/services/locations"
import type { SubnetDTO } from "@/services/ipam"
import type { MountPlanItem, MountRackOption, MountRole } from "@/services/work-orders"

export interface RackPlanTarget {
  rack: Pick<MountRackOption, "id" | "path" | "height_u">
  units: RackUnit[]
  start: number
}

function nextFreeBlock(available: Set<number>, start: number, last: number, height: number) {
  let consecutive = 0
  for (let unit = start; unit <= last; unit++) {
    consecutive = available.has(unit) ? consecutive + 1 : 0
    if (consecutive === height) return unit - height + 1
  }
  return 0
}

export function planRackPositions(
  items: MountPlanItem[],
  selected: ReadonlySet<string>,
  targets: RackPlanTarget[],
  allowSelfOverlap = false,
) {
  const racks = targets.map(({ rack, units, start }) => ({
    rack,
    start,
    available: new Set(
      units
        .filter(
          (unit) =>
            unit.available ||
            (allowSelfOverlap &&
              unit.state === "in_use" &&
              Boolean(unit.subject_id) &&
              selected.has(unit.subject_id!)),
        )
        .map((unit) => unit.unit),
    ),
    assigned: [] as MountPlanItem[],
  }))
  const availability = new Map(racks.map(({ rack, available }) => [rack.id, available]))
  for (const item of items) {
    if (!item.rack_id || selected.has(item.device_id)) continue
    const available = availability.get(item.rack_id)
    if (!available) continue
    for (let u = item.start_unit; u < item.start_unit + item.height_u; u++) available.delete(u)
  }
  const unplaced: MountPlanItem[] = []
  const planned = items.map((item) => {
    if (!selected.has(item.device_id)) return item
    for (const { rack, start, available, assigned } of racks) {
      const last =
        selected.size === 1 ? Math.min(rack.height_u, start + item.height_u - 1) : rack.height_u
      const at = nextFreeBlock(available, start, last, item.height_u)
      if (!at) continue
      for (let u = at; u < at + item.height_u; u++) available.delete(u)
      const updated = { ...item, rack_id: rack.id, rack_path: rack.path, start_unit: at }
      assigned.push(updated)
      return updated
    }
    unplaced.push(item)
    return item
  })
  return { items: planned, racks, unplaced }
}

export function subnetMatchesRole(role: MountRole, usage: string) {
  if (role === "business") return usage === "production" || usage === "other"
  if (role === "heartbeat") return usage === "heartbeat"
  return ["bmc", "storage_management", "business_management"].includes(usage)
}

function ipv4(value: string): number {
  const parts = value.trim().split(".")
  if (
    parts.length !== 4 ||
    parts.some((part) => !/^(0|[1-9][0-9]{0,2})$/.test(part) || Number(part) > 255)
  ) {
    throw new Error("请输入正确的 IPv4 地址")
  }
  return parts.reduce((total, part) => total * 256 + Number(part), 0)
}

function dotted(number: number) {
  return [24, 16, 8, 0].map((shift) => (number >>> shift) & 255).join(".")
}

export function planConsecutiveAddresses(
  items: MountPlanItem[],
  selected: ReadonlySet<string>,
  subnet: SubnetDTO,
  role: MountRole,
  start: string,
  port: string,
): MountPlanItem[] {
  if (!subnetMatchesRole(role, subnet.usage_type)) throw new Error("地址用途与子网用途不匹配")
  let next = ipv4(start)
  const [network, prefixText] = subnet.cidr.split("/")
  const prefix = Number(prefixText)
  const lower = ipv4(network)
  const upper = lower + 2 ** (32 - prefix) - 1
  return items.map((item) => {
    if (!selected.has(item.device_id)) return item
    const address = dotted(next)
    if (
      next < lower ||
      next > upper ||
      (prefix <= 30 && (next === lower || next === upper)) ||
      address === subnet.gateway
    )
      throw new Error("连续地址范围超出子网或包含网络、广播、网关保留地址")
    next++
    const remaining = item.addresses.filter((ip) =>
      role === "primary_management" || role === "backup_management"
        ? ip.role !== role
        : ip.subnet_id !== subnet.id || ip.address !== address,
    )
    if (remaining.length >= 8) throw new Error(item.asset_code + " 已达到每台 8 个地址的上限")
    return {
      ...item,
      addresses: [
        ...remaining,
        {
          subnet_id: subnet.id,
          subnet_name: subnet.name,
          address,
          role,
          port: port.trim() || undefined,
        },
      ],
    }
  })
}

export function mountUnitRange(start: number, height: number) {
  return height === 1 ? "U" + start : "U" + start + "–U" + (start + height - 1)
}

export function mountLocalDateInput(date: Date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 19)
}
