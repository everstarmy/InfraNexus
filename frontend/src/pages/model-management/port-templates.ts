import type { PortTemplate } from "@/services/receiving-models"

const label = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.trim() === value &&
  new TextEncoder().encode(value).length <= 64 &&
  !/\p{Cc}/u.test(value)

function record(value: unknown, fields: string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => fields.includes(key))
  )
}

export function portError(rows: unknown, count?: number | null): string | null {
  if (!Array.isArray(rows) || rows.length > 1024) return "请提供最多 1024 个物理端口的 JSON 数组"
  if (rows.length && count != null && rows.length !== count)
    return `组件规格有 ${count} 个物理端口，当前配置了 ${rows.length} 个`
  const names = new Set<string>(),
    numbers = new Set<string>(),
    indices = new Set<number>()
  for (const [i, p] of rows.entries()) {
    const prefix = `第 ${i + 1} 个端口`
    if (!record(p, ["name", "protocol", "connector", "speed_mbps", "channels"]))
      return prefix + "包含未知字段或格式错误"
    if (!label(p.name) || names.has(p.name.toLowerCase())) return prefix + "名称无效或重复"
    names.add(p.name.toLowerCase())
    if (!label(p.protocol) || !label(p.connector)) return prefix + "需要协议和连接器"
    if (
      typeof p.speed_mbps !== "number" ||
      !Number.isInteger(p.speed_mbps) ||
      p.speed_mbps < 1 ||
      p.speed_mbps > 1e9
    )
      return prefix + "的通道速率应为 1 至 1000000000 的整数"
    if (!Array.isArray(p.channels) || !p.channels.length || p.channels.length > 64)
      return prefix + "需要 1 至 64 个通道"
    for (const c of p.channels) {
      if (
        !record(c, ["number", "index"]) ||
        !label(c.number) ||
        numbers.has(c.number.toLowerCase())
      )
        return prefix + "通道编号无效或重复"
      numbers.add(c.number.toLowerCase())
      if (c.index === undefined) continue
      if (
        typeof c.index !== "number" ||
        !Number.isInteger(c.index) ||
        c.index < 0 ||
        c.index > 2147483647 ||
        indices.has(c.index)
      )
        return prefix + "的 Index 无效或重复"
      indices.add(c.index)
    }
  }
  return null
}

export function parsePorts(text: string): PortTemplate[] {
  const rows: unknown = JSON.parse(text)
  const error = portError(rows)
  if (error) throw new Error(error)
  return rows as PortTemplate[]
}
