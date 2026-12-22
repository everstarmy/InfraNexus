import type { ConfigVersion, Unit, Part } from "@/services/device-history"

export function configuration(v: ConfigVersion) {
  const result = new Map<string, string>()
  if (v.snapshot) {
    result.set("固件", v.snapshot.firmware)
    for (const o of v.snapshot.objects) {
      const key = [o.context, o.fid === undefined ? "" : "FID " + o.fid, o.kind, o.name]
        .filter(Boolean)
        .join(" / ")
      result.set(
        key,
        [
          ...Object.entries(o.attributes ?? {})
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, val]) => k + "=" + val),
          ...o.members,
        ].join(" · ") || "已配置",
      )
    }
  }
  return result
}
export function differences(left: Map<string, string>, right: Map<string, string>) {
  return [...new Set([...left.keys(), ...right.keys()])]
    .filter((k) => left.get(k) !== right.get(k))
    .map((key) => ({ key, from: left.get(key), to: right.get(key) }))
}
const kinds: Record<string, string> = {
  fan: "风扇",
  "power-supply": "电源",
  cpu: "处理器",
  memory: "内存",
  disk: "磁盘",
  controller: "存储控制器",
  raid: "RAID 控制器",
  nic: "网卡",
}
export function unitLabel(p: Unit) {
  return [kinds[p.kind] ?? p.kind, p.slot, p.model, p.serial || "序列号未知", p.revision]
    .filter(Boolean)
    .join(" · ")
}
export function observed(parts: Unit[]) {
  const map = new Map<string, string>()
  for (const p of parts) {
    const unique =
      p.serial && parts.filter((v) => v.kind === p.kind && v.serial === p.serial).length === 1
    map.set(p.kind + "/" + (unique ? "SN " + p.serial : "槽位 " + p.slot), unitLabel(p))
  }
  return map
}
// Keep PostgreSQL microseconds when two changes occur within one millisecond.
export function instant(t: string) {
  const fraction = t.match(/\.(\d+)/)?.[1] ?? ""
  return Date.parse(t) * 1000 + Number(fraction.padEnd(6, "0").slice(3, 6))
}
export function installed(parts: Part[], at: string) {
  const time = at ? instant(at) : Infinity
  return parts.filter(
    (p) => instant(p.recorded_at) <= time && (!p.ended_at || instant(p.ended_at) > time),
  )
}
