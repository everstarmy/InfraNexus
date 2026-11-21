import { ChevronDown } from "lucide-react"
import { formatSpecSummary, labelComponentKind } from "@/components/receiving/receiving-meta"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import type { HardwareGroup } from "@/services/assets"

const priority = [
  "cpu",
  "memory",
  "disk",
  "nic",
  "hba",
  "controller",
  "power_supply",
  "optical_module",
  "fan",
]

function label(kind: string) {
  return kind === "cpu" ? "CPU" : labelComponentKind(kind).split(" (")[0]
}

function modelLabel(group: HardwareGroup) {
  return `${group.quantity} x ${group.name}`
}

export function HardwareCell({ hardware }: { hardware?: HardwareGroup[] }) {
  if (!hardware?.length)
    return <span className="text-xs text-muted-foreground">暂无在位组件记录</span>
  const byKind = new Map<string, HardwareGroup[]>()
  for (const group of hardware) {
    const entries = byKind.get(group.kind)
    if (entries) entries.push(group)
    else byKind.set(group.kind, [group])
  }
  const kinds = [...new Set([...priority, ...byKind.keys()])].filter((kind) => byKind.has(kind))
  return (
    <Popover>
      <PopoverTrigger
        aria-label="查看完整装机配置"
        className="group flex w-full max-w-full items-center justify-between gap-3 rounded px-1 py-1 text-left hover:bg-muted focus-visible:outline-primary"
      >
        <span className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs leading-4">
          {kinds
            .flatMap((kind) => byKind.get(kind)!)
            .slice(0, 3)
            .map((group) => (
              <span key={group.revision_id} className="col-span-2 grid min-w-0 grid-cols-subgrid">
                <span className="text-muted-foreground">{label(group.kind)}</span>
                <span className="truncate font-medium tabular-nums">{modelLabel(group)}</span>
              </span>
            ))}
          {hardware.length > 3 && (
            <span className="col-span-2 text-muted-foreground">
              另有 {hardware.length - 3} 项配置
            </span>
          )}
        </span>
        <ChevronDown
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground group-hover:text-primary"
        />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 max-w-[calc(100vw-2rem)] gap-0 p-0">
        <PopoverTitle className="border-b px-4 py-3">当前装机配置</PopoverTitle>
        <div className="max-h-[min(55svh,var(--available-height))] divide-y overflow-y-auto px-4">
          {kinds.map((kind) => (
            <section key={kind} className="space-y-2 py-3">
              <h3 className="text-xs font-semibold text-muted-foreground">{label(kind)}</h3>
              {byKind.get(kind)!.map((g) => (
                <div key={g.revision_id} className="grid gap-0.5">
                  <span className="break-words text-sm tabular-nums">{modelLabel(g)}</span>
                  <span className="text-xs text-muted-foreground">{formatSpecSummary(g.spec)}</span>
                </div>
              ))}
            </section>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
