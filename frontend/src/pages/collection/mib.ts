import type { Module } from "@/services/passive"

// Convert the supported, declarative SMI subset in memory. The server validates
// the resulting entire package again, including imports and OID ownership.
const roots = new Map(
  Object.entries({
    iso: "1",
    org: "1.3",
    dod: "1.3.6",
    internet: "1.3.6.1",
    private: "1.3.6.1.4",
    enterprises: "1.3.6.1.4.1",
    mgmt: "1.3.6.1.2",
    "mib-2": "1.3.6.1.2.1",
    snmpModules: "1.3.6.1.6.3",
  }),
)
type Entry = {
  name: string
  oid: string
  bits?: Record<string, string>
  enum?: Record<string, string>
}
type Group = { name: string; imports: string[]; entries: Entry[] }
export function importMIB(files: string[], existing: Module[]): Group[] {
  if (files.length > 64 || files.reduce((n, v) => n + v.length, 0) > 1048576)
    throw Error("MIB 文件超过限制")
  const names = new Map(roots)
  for (const m of existing) for (const e of m.entries) names.set(e.name, e.oid)
  const pending = new Map<string, { group: Group; path: string[]; entry: Entry }>()
  const groups: Group[] = []
  for (const file of files) {
    const text = file.replace(/"(?:[^"]|"")*"|--[^\n]*/g, " ")
    const header = text.match(/^\s*([\w-]+)\s+DEFINITIONS\s*::=\s*BEGIN\b/)
    if (!header || !/\bEND\s*$/.test(text)) throw Error("无效的 SMI 模块")
    const imports = [...text.matchAll(/\bFROM\s+([\w-]+)/g)]
      .map((m) => m[1])
      .filter(
        (m) =>
          ![
            "SNMPv2-SMI",
            "SNMPv2-TC",
            "SNMPv2-CONF",
            "RFC1155-SMI",
            "RFC-1212",
            "RFC-1215",
          ].includes(m),
      )
    const group: Group = { name: header[1], imports, entries: [] }
    groups.push(group)
    const declarations = [
      ...text.matchAll(
        /([\w-]+)\s+(OBJECT\s+IDENTIFIER|OBJECT-TYPE|MODULE-IDENTITY|OBJECT-IDENTITY|NOTIFICATION-TYPE|TRAP-TYPE)\s+([^:]*?)::=\s*(\{[^{}]*\}|\d+)/g,
      ),
    ]
    if (!declarations.length || declarations.length !== (text.match(/::=/g)?.length ?? 0) - 1)
      throw Error("包含未支持的 SMI 声明，请使用规范化 JSON")
    for (const [, name, kind, body, rhs] of declarations) {
      if (names.has(name) || pending.has(name) || pending.size > 8192)
        throw Error("符号冲突或数量超限")
      const path =
        kind === "TRAP-TYPE"
          ? [body.match(/ENTERPRISE\s+([\w-]+)/)?.[1] ?? "", "0", rhs]
          : rhs.slice(1, -1).trim().split(/\s+/)
      const entry: Entry = { name, oid: "" }
      const fields = body.match(/SYNTAX\s+(BITS|INTEGER)\s*\{([^}]*)\}/)
      if (fields) {
        const values: Record<string, string> = {}
        for (const pair of fields[2].split(",")) {
          const m = pair.trim().match(/^([\w-]+)\s*\((-?\d+)\)$/)
          if (!m || m[2] in values) throw Error("无效枚举或位定义")
          values[m[2]] = m[1]
        }
        if (fields[1] === "BITS") entry.bits = values
        else entry.enum = values
      }
      pending.set(name, { group, path, entry })
    }
  }
  const stack = new Set<string>()
  function resolve(name: string): string {
    const known = names.get(name)
    if (known) return known
    const d = pending.get(name)
    if (!d || stack.has(name) || stack.size >= 128) throw Error("无法解析父 OID 或存在循环")
    stack.add(name)
    const parts = d.path.map((v, i) =>
      /^\d+$/.test(v) ? v : (v.match(/^[\w-]+\((\d+)\)$/)?.[1] ?? (i === 0 ? resolve(v) : "")),
    )
    if (parts.includes("") || parts.length > 128 || parts.join(".").length > 512)
      throw Error("OID 路径无效")
    d.entry.oid = parts.join(".")
    d.group.entries.push(d.entry)
    names.set(name, d.entry.oid)
    stack.delete(name)
    return d.entry.oid
  }
  for (const name of pending.keys()) resolve(name)
  return groups
}
