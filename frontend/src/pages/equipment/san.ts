import type { LogicalObject as Row } from "@/services/assets"

export const kinds = {
  port: "交换机端口",
  endpoint: "对端 WWPN",
  defined_config: "Defined Config",
  active_config: "Active Config",
  zone: "Zone",
  alias: "Alias",
  mapping: "存储映射",
  fabric: "Fabric",
  effective_zone: "生效 Zone",
}
export type Kind = keyof typeof kinds
export function scope(row: Row) {
  return JSON.stringify([row.context || "", row.fid ?? null])
}
export function scopeName(row: Row) {
  return (row.context || "Fabric 未登记") + (row.fid ? " · FID " + row.fid : "")
}
export function wwpn(value: string) {
  if (
    !/^(?:[0-9a-f]{16}|(?:[0-9a-f]{2}:){7}[0-9a-f]{2}|(?:[0-9a-f]{2}-){7}[0-9a-f]{2})$/i.test(value)
  )
    return ""
  return value.replace(/[:-]/g, "").toLowerCase()
}
export function endpointLabel(row: Row) {
  const a = row.attributes ?? {}
  return (
    [
      a.role === "target" ? a.storage : a.server,
      a.role === "target" ? a.controller : a.hba,
      a.connector,
    ]
      .filter(Boolean)
      .join(" · ") || "归属待确认"
  )
}
export function expandZone(zone: Row, rows: Row[]) {
  const aliases = new Map(
    rows
      .filter((r) => r.kind === "alias" && scope(r) === scope(zone))
      .map((r) => [r.name, r.members]),
  )
  return [...new Set(zone.members.flatMap((m) => aliases.get(m) ?? [m]))]
}

// A defined Alias can change after activation. Only expanded effective members are evidence.
export function tracePort(port: Row, all: Row[]) {
  const rows = port.context
    ? all.filter((r) => r.context === port.context && r.fid === port.fid)
    : []
  const endpoints = rows.filter((r) => r.kind === "endpoint")
  const ports = new Map(rows.filter((r) => r.kind === "port").map((r) => [r.name, r]))
  const active = rows.find((r) => r.kind === "active_config")
  const zones = rows.filter((r) => r.kind === "effective_zone" && active?.members.includes(r.name))
  const mappings = rows.filter((r) => r.kind === "mapping")
  function matches(member: string, ep: Row) {
    const id = wwpn(member)
    if (id) return id === wwpn(ep.name)
    const attrs = ports.get(ep.attributes?.port ?? "")?.attributes
    return !!attrs?.domain && !!attrs.index && member === attrs.domain + "," + attrs.index
  }
  const attached = endpoints.filter((ep) => ep.attributes?.port === port.name)
  const paths = attached.map((ep) => {
    const has = (r: Row) => r.members.some((m) => matches(m, ep))
    const aliases = rows.filter((r) => r.kind === "alias" && has(r))
    const defined = rows.filter(
      (r) =>
        r.kind === "zone" &&
        r.members.some((m) => matches(m, ep) || aliases.some((a) => a.name === m)),
    )
    const effective = zones.filter(has)
    const target = ep.attributes?.role === "target"
    const peers = endpoints
      .filter(
        (r) =>
          r.attributes?.role === (target ? "initiator" : "target") &&
          (target || ep.attributes?.role === "initiator"),
      )
      .flatMap((peer) => {
        const shared = effective.filter((z) => z.members.some((m) => matches(m, peer)))
        const volumes = mappings.filter(
          (m) =>
            wwpn(m.members[target ? 1 : 0]) === wwpn(ep.name) &&
            wwpn(m.members[target ? 0 : 1]) === wwpn(peer.name),
        )
        return shared.length || volumes.length ? [{ peer, shared, volumes }] : []
      })
    return { ep, aliases, defined, effective, peers }
  })
  return {
    paths,
    active,
    incomplete: active?.members.some((m) => !zones.some((z) => z.name === m)),
  }
}

export function activeText(active: Row, rows: Row[]) {
  return active.members
    .map(
      (name) =>
        name +
        " = " +
        (
          rows.find(
            (r) => r.kind === "effective_zone" && r.name === name && scope(r) === scope(active),
          )?.members ?? []
        ).join("; "),
    )
    .join("\n")
}
export function parseActive(row: Row, text: string) {
  const zones: Row[] = []
  for (const line of text.split("\n").filter((l) => l.trim())) {
    const [name, values, ...rest] = line.split("=")
    const members = values?.split(/[;；\s]+/).filter(Boolean)
    if (
      !name.trim() ||
      rest.length ||
      !members?.length ||
      members.some((m) => !wwpn(m) && !/^\d{1,3},\d{1,6}$/.test(m))
    )
      throw new Error("每行填写 Zone 名 = WWPN; WWPN，生效成员需展开 Alias。")
    zones.push({
      kind: "effective_zone",
      name: name.trim(),
      context: row.context,
      fid: row.fid,
      members,
    })
  }
  if (!zones.length) throw new Error("请填写已核对的生效 Zone。")
  return [{ ...row, members: zones.map((z) => z.name) }, ...zones]
}
