import { useMemo, useState } from "react"
import {
  ArrowRight,
  Cable,
  Database,
  HardDrive,
  Layers,
  Network,
  Radio,
  Search,
  Server,
  Shield,
} from "lucide-react"
import { Input } from "@/components/ui/input"
import { formatDateTime } from "@/lib/format"
import type { EquipmentObservation } from "@/services/assets"
import { LogicalDistributionChart } from "./equipment-charts"
import type { Device } from "./equipment-data"

type LogicalObj = NonNullable<EquipmentObservation["logical_config"]>[number]

const STORAGE_KINDS: { kind: string; label: string; icon: typeof Database }[] = [
  { kind: "pool", label: "存储池", icon: Database },
  { kind: "volume", label: "卷 / LUN", icon: HardDrive },
  { kind: "host", label: "主机", icon: Server },
  { kind: "host_group", label: "主机组", icon: Layers },
  { kind: "mapping", label: "主机映射", icon: ArrowRight },
]

const FC_KINDS: { kind: string; label: string; icon: typeof Network }[] = [
  { kind: "fabric", label: "Fabric", icon: Network },
  { kind: "vsan", label: "VSAN", icon: Layers },
  { kind: "zone_set", label: "Zone Set", icon: Shield },
  { kind: "zone", label: "Zone", icon: Network },
  { kind: "alias", label: "别名", icon: Server },
  { kind: "port", label: "交换机端口", icon: Cable },
]

const KIND_LABELS: Record<string, string> = {
  port: "交换机端口",
  fabric: "Fabric",
  vsan: "VSAN",
  zone_set: "Zone Set",
  zone: "Zone",
  alias: "别名",
  pool: "存储池",
  volume: "卷 / LUN",
  host: "主机",
  host_group: "主机组",
  mapping: "主机映射",
}

function LogicalObjectCard({ row }: { row: LogicalObj }) {
  const attrs = Object.entries(row.attributes ?? {})
  return (
    <article className="rounded-xl border bg-background p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border bg-primary/8 px-2 py-0.5 text-[11px] font-medium text-primary">
              {KIND_LABELS[row.kind] || row.kind}
            </span>
            <h3 className="font-semibold text-foreground wrap-anywhere">{row.name}</h3>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            所属范围：{row.context || "未上报"}
          </p>
        </div>
      </div>

      {row.members?.length > 0 && (
        <div className="space-y-1.5">
          <span className="text-[11px] font-medium text-muted-foreground">
            {row.kind === "mapping" ? "映射端点" : "关联成员"}
          </span>
          <div className="flex flex-wrap gap-1.5">
            {row.members.map((member, index) => (
              <span
                key={index}
                className="rounded-md border bg-muted/50 px-2 py-0.5 font-mono text-xs text-foreground"
              >
                {member}
              </span>
            ))}
          </div>
        </div>
      )}

      {attrs.length > 0 && (
        <dl className="grid grid-cols-12 gap-2 border-t pt-2.5 text-xs">
          {attrs.map(([k, v]) => (
            <div key={k} className="col-span-6 rounded bg-muted/30 px-2.5 py-1.5 sm:col-span-4">
              <dt className="text-[11px] text-muted-foreground">{k}</dt>
              <dd className="mt-0.5 font-medium wrap-anywhere">{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </article>
  )
}

function StorageArchitectureFlow({ rows }: { rows: LogicalObj[] }) {
  const pools = rows.filter((r) => r.kind === "pool")
  const volumes = rows.filter((r) => r.kind === "volume")
  const endpoints = rows.filter((r) =>
    ["host", "host_group", "mapping"].includes(r.kind),
  )
  if (!pools.length && !volumes.length && !endpoints.length) return null

  const columns: [string, LogicalObj[]][] = [
    ["存储池 (Pool)", pools],
    ["卷 / LUN (Volume)", volumes],
    ["主机与映射 (Host & Mapping)", endpoints],
  ]

  return (
    <div className="rounded-xl border bg-muted/20 p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold tracking-wide text-muted-foreground">
          逻辑资源分配链路视图
        </h3>
        <span className="text-[11px] text-muted-foreground">池 → 卷 / LUN → 主机映射</span>
      </div>
      <div className="grid grid-cols-12 gap-3">
        {columns.map(([title, items], idx) => (
          <div key={title} className="col-span-12 rounded-lg border bg-card p-3 lg:col-span-4">
            <div className="mb-2.5 flex items-center justify-between text-xs font-semibold">
              <span>{title}</span>
              <span className="rounded-full bg-muted px-2 py-0.5 font-mono text-[11px]">
                {items.length}
              </span>
            </div>
            {items.length ? (
              <ul className="space-y-2">
                {items.slice(0, 6).map((item, i) => (
                  <li key={i} className="rounded-md border bg-background px-2.5 py-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium wrap-anywhere">{item.name}</span>
                      {idx < 2 && <ArrowRight size={12} className="shrink-0 text-muted-foreground" />}
                    </div>
                    {item.context && (
                      <p className="mt-0.5 text-[11px] text-muted-foreground">{item.context}</p>
                    )}
                    {item.members?.length > 0 && (
                      <p className="mt-1 font-mono text-[11px] text-primary wrap-anywhere">
                        {item.members.join(" · ")}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="py-4 text-center text-xs text-muted-foreground">暂无该层对象</p>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

function FCPortMatrix({ ports }: { ports: LogicalObj[] }) {
  if (!ports.length) return null
  return (
    <div className="rounded-xl border bg-muted/20 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
          <Cable size={14} className="text-primary" />
          光纤交换机端口状态矩阵（{ports.length} 口）
        </h3>
        <span className="text-[11px] text-muted-foreground">绿色=在线 · 琥珀/红=降级或离线</span>
      </div>
      <div className="grid grid-cols-12 gap-2.5">
        {ports.map((port, idx) => {
          const attrText = JSON.stringify(port.attributes ?? {})
          const isFault = /down|offline|fault|error|degraded/i.test(attrText)
          return (
            <div
              key={idx}
              className={
                "col-span-6 rounded-lg border bg-card p-2.5 text-xs sm:col-span-4 lg:col-span-3 " +
                (isFault ? "border-amber-500/40" : "border-emerald-500/30")
              }
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-semibold">{port.name}</span>
                <span
                  aria-hidden="true"
                  className={"size-2 rounded-full " + (isFault ? "bg-amber-500" : "bg-emerald-500")}
                />
              </div>
              {port.context && (
                <p className="mt-0.5 text-[11px] text-muted-foreground">{port.context}</p>
              )}
              {Object.entries(port.attributes ?? {}).length > 0 && (
                <div className="mt-1.5 space-y-0.5 border-t pt-1 text-[11px] text-muted-foreground">
                  {Object.entries(port.attributes ?? {})
                    .slice(0, 3)
                    .map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-1">
                        <span>{k}</span>
                        <span className="font-mono text-foreground">{v}</span>
                      </div>
                    ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function LogicalConfiguration({ device }: { device: Device }) {
  const rows = device.observation?.logical_config
  const fc = device.category === "fc_switch"
  const schema = fc ? FC_KINDS : STORAGE_KINDS
  const [selectedKind, setSelectedKind] = useState<string>("all")
  const [search, setSearch] = useState("")

  const counts = useMemo(() => {
    const map = new Map<string, number>()
    for (const r of rows ?? []) {
      map.set(r.kind, (map.get(r.kind) ?? 0) + 1)
    }
    return map
  }, [rows])

  const filtered = useMemo(() => {
    const list = rows ?? []
    const q = search.trim().toLowerCase()
    return list.filter((r) => {
      if (selectedKind !== "all" && r.kind !== selectedKind) return false
      if (q) {
        const hay = `${r.name} ${r.context} ${r.members.join(" ")} ${JSON.stringify(r.attributes ?? {})}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [rows, selectedKind, search])

  const ports = useMemo(() => (rows ?? []).filter((r) => r.kind === "port"), [rows])

  return (
    <section className="w-full min-w-0 space-y-4 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Network size={17} className="text-primary" />
            {fc ? "光纤网络逻辑配置" : "存储阵列逻辑配置"}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {fc
              ? "Fabric、VSAN、Zone Set、Zone、别名与交换机端口状态"
              : "存储池、卷 / LUN、主机组与主机映射关系"}
          </p>
        </div>
        {rows && device.observation && (
          <span className="inline-flex items-center gap-1.5 rounded-full border bg-muted/40 px-2.5 py-1 text-xs">
            <Radio size={12} className="text-emerald-500" />
            {device.observation.source} · {formatDateTime(device.observation.observed_at)}
          </span>
        )}
      </div>

      {/* Category Summary KPI Cards */}
      <div className="grid grid-cols-12 gap-2.5">
        {schema.map(({ kind, label, icon: Icon }) => {
          const count = rows ? counts.get(kind) ?? 0 : "—"
          const active = selectedKind === kind
          return (
            <button
              key={kind}
              type="button"
              disabled={!rows?.length}
              onClick={() => setSelectedKind((prev) => (prev === kind ? "all" : kind))}
              className={
                "col-span-6 rounded-xl border p-3 text-left transition sm:col-span-4 " +
                (fc ? "lg:col-span-2 " : "lg:col-span-2 ") +
                (active ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "bg-background hover:bg-muted/40")
              }
            >
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span className="flex items-center gap-1">
                  <Icon size={12} className="text-primary" />
                  {label}
                </span>
              </div>
              <p className="mt-1.5 text-xl font-semibold tabular-nums">{count}</p>
            </button>
          )
        })}
      </div>

      {rows?.length ? (
        <>
          <LogicalDistributionChart rows={rows} labels={KIND_LABELS} />
          {fc ? <FCPortMatrix ports={ports} /> : <StorageArchitectureFlow rows={rows} />}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="relative min-w-52 flex-1 sm:max-w-80">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="筛选对象名称、范围、成员或属性"
                className="pl-8"
              />
            </div>
            {selectedKind !== "all" && (
              <button
                type="button"
                className="text-xs text-primary hover:underline"
                onClick={() => setSelectedKind("all")}
              >
                显示全部对象类型
              </button>
            )}
          </div>

          <div className="grid grid-cols-12 gap-3">
            {filtered.map((row, i) => (
              <div key={i} className="col-span-12 lg:col-span-6">
                <LogicalObjectCard row={row} />
              </div>
            ))}
          </div>
          {filtered.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              当前筛选条件下无匹配的逻辑对象
            </p>
          )}
        </>
      ) : (
        <div className="rounded-xl border border-dashed bg-muted/20 p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium text-muted-foreground">
              {rows ? "本次采集未发现逻辑对象" : "尚未采集逻辑配置"}
            </p>
            <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              计划来源：{device.monitoring?.planned_source || (fc ? "SNMP / 只读接口" : "阵列只读接口")}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {schema.map((item, idx) => (
              <div key={item.kind} className="flex items-center gap-2">
                <span className="rounded-lg border bg-card px-3 py-1.5 font-medium text-foreground">
                  {item.label}
                </span>
                {idx < schema.length - 1 && <ArrowRight size={13} />}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
