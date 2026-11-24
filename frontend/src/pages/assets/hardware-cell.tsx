import {
  ChevronDown,
  CircuitBoard,
  Cpu,
  Fan,
  HardDrive,
  MemoryStick,
  Network,
  Package,
  Zap,
  type LucideIcon,
} from "lucide-react"
import { formatSpecSummary, labelComponentKind } from "@/components/receiving/receiving-meta"
import { Badge } from "@/components/ui/badge"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"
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

const KIND_ICONS: Record<string, LucideIcon> = {
  cpu: Cpu,
  memory: MemoryStick,
  disk: HardDrive,
  nic: Network,
  hba: Network,
  optical_module: Network,
  controller: CircuitBoard,
  power_supply: Zap,
  fan: Fan,
}

function kindIcon(kind: string): LucideIcon {
  return KIND_ICONS[kind] ?? Package
}

function label(kind: string) {
  return kind === "cpu" ? "CPU" : labelComponentKind(kind).split(" (")[0]
}

function modelLabel(group: HardwareGroup) {
  return `${group.quantity} x ${group.name}`
}

export function HardwareCell({ hardware }: { hardware?: HardwareGroup[] }) {
  if (!hardware?.length) {
    return <span className="text-xs italic text-muted-foreground">暂无在位组件记录</span>
  }

  const byKind = new Map<string, HardwareGroup[]>()
  let totalUnits = 0
  for (const group of hardware) {
    totalUnits += group.quantity
    const entries = byKind.get(group.kind)
    if (entries) entries.push(group)
    else byKind.set(group.kind, [group])
  }
  const kinds = [...new Set([...priority, ...byKind.keys()])].filter((kind) => byKind.has(kind))
  const previewGroups = kinds.flatMap((kind) => byKind.get(kind)!).slice(0, 3)

  return (
    <Popover>
      <PopoverTrigger
        aria-label="查看完整装机配置"
        className="group flex w-full max-w-full items-center justify-between gap-2.5 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-muted/80 focus-visible:outline-primary"
      >
        <span className="flex min-w-0 flex-col gap-1.5 text-xs leading-4">
          {previewGroups.map((group) => {
            const Icon = kindIcon(group.kind)
            const kindTitle = label(group.kind)
            return (
              <span
                key={group.revision_id}
                title={`${kindTitle}: ${modelLabel(group)}`}
                className="flex min-w-0 items-center gap-1.5"
              >
                <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/75" />
                <span className="sr-only">{kindTitle}</span>
                <span className="inline-flex min-w-0 max-w-full items-stretch overflow-hidden rounded-md border border-border/65 bg-muted/25 dark:bg-muted/20">
                  <span
                    className={cn(
                      "inline-flex min-w-6 shrink-0 items-center justify-center border-r px-1.5 py-0.5 font-mono text-[11px] leading-4 font-semibold tabular-nums",
                      group.quantity > 1
                        ? "border-primary/15 bg-secondary/90 text-secondary-foreground dark:border-primary/25"
                        : "border-border/65 bg-muted/75 text-muted-foreground",
                    )}
                  >
                    {group.quantity}
                    <span className="sr-only">{" x "}</span>
                  </span>
                  <span className="truncate px-1.5 py-0.5 text-xs leading-4 font-medium text-foreground/90">
                    {group.name}
                  </span>
                </span>
              </span>
            )
          })}
          {hardware.length > 3 && (
            <span className="pt-0.5">
              <Badge
                variant="outline"
                className="h-4.5 rounded-md border-dashed border-border/80 bg-muted/40 px-1.5 text-[10px] font-normal text-muted-foreground group-hover:border-primary/40 group-hover:text-foreground"
              >
                另有 {hardware.length - 3} 项配置
              </Badge>
            </span>
          )}
        </span>
        <ChevronDown
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:text-primary group-aria-expanded:rotate-180"
        />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-84 max-w-[calc(100vw-2rem)] gap-0 p-0">
        <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
          <PopoverTitle>当前装机配置</PopoverTitle>
          <Badge variant="secondary" className="h-5 font-mono text-[11px] font-normal">
            {hardware.length} 类 · {totalUnits} 件
          </Badge>
        </div>
        <div className="max-h-[min(55svh,var(--available-height))] divide-y overflow-y-auto px-4">
          {kinds.map((kind) => {
            const Icon = kindIcon(kind)
            return (
              <section key={kind} className="space-y-2 py-3">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                  <Icon aria-hidden className="size-3.5 text-primary/75" />
                  <span>{label(kind)}</span>
                </h3>
                {byKind.get(kind)!.map((g) => (
                  <div key={g.revision_id} className="grid gap-1 pl-5">
                    <span className="inline-flex w-fit max-w-full items-stretch overflow-hidden rounded-md border border-border/65 bg-muted/25 text-xs font-medium tabular-nums dark:bg-muted/20">
                      <span
                        className={cn(
                          "inline-flex min-w-6 shrink-0 items-center justify-center border-r px-1.5 py-0.5 font-mono text-[11px] leading-4 font-semibold tabular-nums",
                          g.quantity > 1
                            ? "border-primary/15 bg-secondary/90 text-secondary-foreground dark:border-primary/25"
                            : "border-border/65 bg-muted/75 text-muted-foreground",
                        )}
                      >
                        {g.quantity}
                        <span className="sr-only">{" x "}</span>
                      </span>
                      <span className="min-w-0 flex-1 px-2 py-0.5 break-words leading-4 text-foreground">
                        {g.name}
                      </span>
                    </span>
                    <span className="text-xs text-muted-foreground">{formatSpecSummary(g.spec)}</span>
                  </div>
                ))}
              </section>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}
