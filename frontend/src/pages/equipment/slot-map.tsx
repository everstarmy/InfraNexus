import { brocadeModel } from "@/lib/brocade-models"
import { BrocadePanel } from "./brocade-panel"
import { useEffect, useMemo, useRef, useState } from "react"
import { Cable, Cpu, HardDrive, MemoryStick, Network, Package, PanelsTopLeft } from "lucide-react"
import { Link } from "react-router-dom"
import { getSpecHighlightTokens, labelComponentKind } from "@/components/receiving/receiving-meta"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useAuth } from "@/stores/auth-context"
import type { Device } from "./equipment-data"
import { useInstalledItems } from "./use-installed-items"

const kinds: Record<string, typeof Cpu> = {
  cpu: Cpu,
  memory: MemoryStick,
  disk: HardDrive,
  nic: Network,
  hba: Network,
  optical_module: Cable,
}
const collator = new Intl.Collator("zh-CN", { numeric: true })
const normalize = (s: string) => s.trim().toUpperCase()

export function SlotMap({ device, target }: { device: Device; target: string }) {
  const { can } = useAuth()
  const query = useInstalledItems(device)
  const [selected, select] = useState("")
  const fc = device.category === "fc_switch"
  const slots = useMemo(() => {
    const models = new Map(device.hardware?.map((model) => [model.revision_id, model]))
    const items = (query.data ?? [])
      .map((row) => {
        const model = models.get(row.part.part_model_revision_id)
        return { row, model, slot: row.slot_key?.trim(), kind: model?.kind || "other" }
      })
      .sort(
        (a, b) =>
          collator.compare(a.slot || "", b.slot || "") ||
          collator.compare(a.row.part.internal_code, b.row.part.internal_code),
      )
    const byKind = new Map<string, typeof items>()
    const unknown = []
    for (const item of items) {
      if (!item.slot) {
        unknown.push(item)
        continue
      }
      const group = byKind.get(item.kind) ?? []
      group.push(item)
      byKind.set(item.kind, group)
    }
    if (unknown.length) byKind.set("unassigned", unknown)
    return {
      items,
      groups: Array.from(byKind),
      known: items.length - unknown.length,
      total: items.length,
    }
  }, [query.data, device.hardware])

  const targetRef = useRef<HTMLButtonElement>(null)
  const targetItem = target ? slots.items.find((item) => item.row.part.id === target) : undefined
  useEffect(() => {
    if (!targetRef.current) return
    const frame = requestAnimationFrame(() =>
      targetRef.current?.scrollIntoView({ block: "center" }),
    )
    return () => cancelAnimationFrame(frame)
  }, [targetItem?.row.id])
  const active =
    slots.items.find((item) => item.row.id === selected) ?? targetItem ?? slots.groups[0]?.[1][0]
  const slotName = normalize(active?.slot ?? "")
  const ports =
    fc && active?.kind === "optical_module" && slotName
      ? (device.observation?.logical_config?.filter(
          (p) => p.kind === "port" && normalize(p.name) === slotName,
        ) ?? [])
      : []
  const port = ports.length === 1 ? ports[0] : null
  const model = fc ? brocadeModel(device.model_name ?? "", device.brocade_model) : undefined
  if (model && query.isSuccess) {
    return <BrocadePanel key={model} model={model} device={device} items={slots.items} target={target} />
  }
  const title = fc ? "端口与光模块" : "装机槽位"
  const tokens = getSpecHighlightTokens(active?.model?.spec, active?.kind)
  return (
    <section aria-label={title} className="min-w-0 rounded-xl border bg-card p-4 shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <PanelsTopLeft className="size-4 text-primary" />
          {title}
        </h2>
        {query.isSuccess && (
          <span className="text-xs text-muted-foreground">
            位置已登记 {slots.known} / {slots.total} 件
          </span>
        )}
      </div>
      {target && query.isSuccess && !targetItem && (
        <p role="status" className="mt-2 text-sm text-destructive">
          该组件已不在本机，以下展示当前装机记录。
        </p>
      )}
      {query.isError ? (
        <p role="alert" className="text-sm">
          装机配置读取失败
          <Button variant="link" onClick={() => void query.refetch()}>
            重试
          </Button>
        </p>
      ) : query.isPending ? (
        <p className="mt-2 text-xs">正在读取装机配置…</p>
      ) : !active ? (
        <p className="mt-2 text-xs text-muted-foreground">暂无在位组件记录</p>
      ) : (
        <div className="mt-3 grid grid-cols-12 gap-3">
          <div className="col-span-12 min-w-0 space-y-3 lg:col-span-8">
            <p className="text-xs text-muted-foreground">
              按实物标识排列，点击查看组件。未登记的位置不代表空闲。
            </p>
            <div className="max-h-[35dvh] space-y-4 overflow-y-auto p-1">
              {slots.groups.map(([kind, group]) => (
                <div key={kind}>
                  <div className="mb-2 text-xs font-medium">
                    {kind === "unassigned" ? "位置未登记" : labelComponentKind(kind)} ·{" "}
                    {group.length} 件
                  </div>
                  <div className="grid grid-cols-12 gap-2">
                    {group.map(({ row, slot, kind: partKind }) => {
                      const Icon = kinds[partKind] ?? Package
                      const chosen = row.id === active.row.id
                      return (
                        <button
                          key={row.id}
                          ref={row.part.id === target ? targetRef : undefined}
                          type="button"
                          aria-pressed={chosen}
                          onClick={() => select(row.id)}
                          title={row.part.internal_code}
                          className={cn(
                            "col-span-6 flex min-w-0 items-center gap-2 rounded-lg border p-2 text-left text-xs transition-colors hover:border-primary focus-visible:outline-primary sm:col-span-4 xl:col-span-3",
                            !slot && "border-dashed",
                            chosen
                              ? "border-primary bg-primary/5 text-primary ring-1 ring-primary"
                              : "bg-muted/30",
                          )}
                        >
                          <Icon className="size-4 shrink-0" />
                          <span className="min-w-0">
                            <span className="block truncate font-mono font-semibold">
                              {slot || row.part.internal_code}
                            </span>
                            <span className="block truncate text-muted-foreground">
                              {row.part.serial_number || "待补 SN"}
                            </span>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div
            aria-live="polite"
            className="col-span-12 min-w-0 space-y-2 rounded-lg bg-muted/40 p-3 text-xs wrap-anywhere lg:col-span-4"
          >
            <div className="flex items-center justify-between gap-2">
              <strong className="font-mono text-sm text-primary">
                {active.slot || "位置未登记"}
              </strong>
              {can("assets:components:read") && (
                <Link
                  className="shrink-0 text-primary hover:underline"
                  to={`/assets/components/${active.row.part.id}`}
                >
                  组件详情 →
                </Link>
              )}
            </div>
            <p className="font-medium">{active.model?.name || "型号未登记"}</p>
            {tokens.length > 0 && <p className="text-muted-foreground">{tokens.join(" · ")}</p>}
            <p className="font-mono">SN · {active.row.part.serial_number || "待补录"}</p>
            <p className="font-mono text-muted-foreground">{active.row.part.internal_code}</p>
            {fc && active.kind === "optical_module" && (
              <p className="border-t pt-2">
                {port
                  ? [
                      `采集端口 ${port.name}`,
                      port.context,
                      ...Object.entries(port.attributes ?? {}).map(([k, v]) => k + " " + v),
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : ports.length > 1
                    ? "多个同名采集端口，需核对"
                    : "暂无对应端口采集数据"}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
