import { useState } from "react"
import { Network, Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { formatDateTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { Device } from "./equipment-data"
import { kinds, scope, scopeName, wwpn, type Kind } from "./san"
import { attributeLabel, SANAction } from "./san-editor"
import { PortTrace } from "./san-trace"

const filters: Kind[] = [
  "defined_config",
  "active_config",
  "zone",
  "alias",
  "port",
  "endpoint",
  "mapping",
]
export function SANConfiguration({ device }: { device: Device }) {
  const [selected, setSelected] = useState<Kind>()
  const [search, setSearch] = useState("")
  const [fabric, setFabric] = useState("")
  const [source, setSource] = useState("")
  const observation = device.observation
  const manual = source ? source === "manual" : !!device.san || !observation?.logical_config
  const records = manual ? device.san?.objects : observation?.logical_config
  const rows = records ?? []
  const scopes = new Map(rows.map((r) => [scope(r), scopeName(r)]))
  const current = scopes.has(fabric) ? fabric : ""
  const group = rows.filter((r) => !current || scope(r) === current)
  const base = group[0]
  const term = search.trim().toLowerCase()
  const id = wwpn(term)
  const [expanded, setExpanded] = useState("")
  const [limit, setLimit] = useState(40)
  const filtered = group
    .filter(
      (r) =>
        r.kind !== "effective_zone" &&
        (!selected || r.kind === selected) &&
        (!term ||
          [
            r.name,
            scopeName(r),
            ...(r.members ?? []),
            ...Object.values(r.attributes ?? {}),
            ...(r.kind === "active_config"
              ? group
                  .filter(
                    (z) =>
                      z.kind === "effective_zone" &&
                      scope(z) === scope(r) &&
                      r.members.includes(z.name),
                  )
                  .flatMap((z) => z.members)
              : []),
          ].some((value) => value.toLowerCase().includes(term) || (!!id && wwpn(value) === id))),
    )
    .sort(
      (a, b) =>
        Number(b.kind === "active_config") - Number(a.kind === "active_config") ||
        filters.indexOf(a.kind as Kind) - filters.indexOf(b.kind as Kind),
    )
  return (
    <section className="min-w-0 space-y-4 rounded-xl border bg-card p-3 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-semibold">
            <Network size={17} className="text-primary" />
            Brocade 逻辑配置
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {manual
              ? device.san
                ? "手工台账 · v" +
                  device.san.version +
                  " · " +
                  formatDateTime(device.san.updated_at)
                : "手工台账 · 尚未登记"
              : observation?.source + " · " + formatDateTime(observation?.sample_times?.configuration ?? observation?.observed_at)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {observation?.logical_config && (
            <Select
              items={{ manual: "手工台账", snapshot: "运行快照" }}
              value={manual ? "manual" : "snapshot"}
              onValueChange={(next) => {
                if (!next) return
                setSource(next)
                setFabric("")
                setSearch("")
                setSelected(undefined)
              }}
            >
              <SelectTrigger aria-label="数据来源" className="min-w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="manual">手工台账</SelectItem>
                <SelectItem value="snapshot">运行快照</SelectItem>
              </SelectContent>
            </Select>
          )}
          {manual && (
            <SANAction
              device={device}
              initial={{
                kind: selected,
                context: current ? base?.context : undefined,
                fid: current ? base?.fid : undefined,
              }}
              label={selected ? "新增" + kinds[selected] : "新增记录"}
            />
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {filters.map((kind) => (
          <button
            type="button"
            key={kind}
            aria-pressed={selected === kind}
            onClick={() => setSelected(selected === kind ? undefined : kind)}
            className={cn(
              "flex grow items-center justify-between gap-2 rounded-lg border bg-background px-3 py-2.5 text-xs font-medium hover:bg-muted",
              kind === selected && "border-primary bg-primary/5 text-primary",
            )}
          >
            {kinds[kind]}
            <span className="font-mono font-semibold">
              {records ? group.filter((r) => r.kind === kind).length : "—"}
            </span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          items={[
            { value: "__all__", label: "全部 Fabric / FID" },
            ...Array.from(scopes).map(([value, label]) => ({ value, label })),
          ]}
          value={current === "" ? "__all__" : current}
          onValueChange={(next) => setFabric(!next || next === "__all__" ? "" : next)}
        >
          <SelectTrigger aria-label="Fabric 与 FID" className="max-w-full min-w-36">
            <SelectValue placeholder="全部 Fabric / FID" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">全部 Fabric / FID</SelectItem>
            {Array.from(scopes).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="relative min-w-0 grow">
          <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="搜索 SAN 记录"
            placeholder="搜索名称、WWPN、端口或成员"
          />
        </div>
        {(selected || current || search) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSelected(undefined)
              setSearch("")
              setFabric("")
            }}
          >
            清除筛选
          </Button>
        )}
      </div>
      {!filtered.length && (
        <div className="space-y-2 rounded-lg border border-dashed bg-muted/20 p-6 text-sm">
          <p>
            {rows.length
              ? "当前筛选条件下无匹配记录"
              : manual
                ? "尚未登记 SAN 配置"
                : "本次快照未提供逻辑对象"}
          </p>
          {manual && !rows.length && (
            <p className="text-xs leading-relaxed text-muted-foreground">
              先登记端口和对端 WWPN，再用 Alias 组织 Zone。Defined Config 保存定义，Active Config
              单独登记已核对的生效成员。
            </p>
          )}
        </div>
      )}
      <div className="grid grid-cols-12 gap-3">
        {filtered.slice(0, limit).map((r) => {
          const key = JSON.stringify([
            manual,
            scope(r),
            r.name,
            r.kind,
            r.kind === "mapping" ? r.members : null,
          ])
          const active = r.kind === "active_config"
          const port = r.kind === "port"
          const effective = active
            ? group.filter((z) => z.kind === "effective_zone" && scope(z) === scope(r))
            : []
          return (
            <article
              key={key}
              className={cn(
                "col-span-12 min-w-0 space-y-2 rounded-xl border bg-background p-3 text-xs wrap-anywhere",
                !port && !active && "lg:col-span-6",
              )}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={cn(
                    "rounded-md bg-muted px-2 py-1 font-medium",
                    active && "bg-primary/10 text-primary",
                  )}
                >
                  {kinds[r.kind as Kind] ?? r.kind}
                </span>
                <h3 className="font-semibold text-sm">{r.name}</h3>
                <span className="mr-auto text-muted-foreground">{scopeName(r)}</span>
                {port && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-expanded={expanded === key}
                    onClick={() => setExpanded(expanded === key ? "" : key)}
                  >
                    {expanded === key ? "收起" : "连接与分区"}
                  </Button>
                )}
                {manual && !port && <SANAction device={device} row={r} />}
              </div>
              {!!r.members?.length && (
                <div className="flex flex-wrap gap-1.5">
                  {r.members.map((m, j) => (
                    <div key={j} className="rounded-md border bg-muted/30 px-2 py-1 font-mono">
                      {m}
                      {active && (
                        <span>
                          {" "}
                          →{" "}
                          {effective.find((z) => z.name === m)?.members.join(" · ") || "成员待核对"}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {r.attributes && (
                <dl className="flex flex-wrap gap-x-4 gap-y-1">
                  {Object.entries(r.attributes).map(([k, v]) => (
                    <div className="flex min-w-0 gap-2" key={k}>
                      <dt className="shrink-0 text-muted-foreground">{attributeLabel(k)}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {port && expanded === key && <PortTrace device={device} port={r} manual={manual} />}
            </article>
          )
        })}
      </div>
      {filtered.length > limit && (
        <Button variant="outline" onClick={() => setLimit(limit + 40)}>
          继续显示（剩余 {filtered.length - limit} 条）
        </Button>
      )}
    </section>
  )
}
