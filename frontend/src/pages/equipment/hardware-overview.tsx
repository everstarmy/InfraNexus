import { useEffect, useState } from "react"
import {
  Boxes,
  Cable,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cpu,
  HardDrive,
  Network,
  Radio,
  Ruler,
  Server,
  SlidersHorizontal,
  Zap,
} from "lucide-react"
import { toneStyles } from "@/components/common/stat-card"
import {
  formatBytes,
  getSpecHighlightTokens,
  MOUNTING_TYPE_LABELS,
  SPEC_FIELD_LABELS,
  labelComponentKind,
} from "@/components/receiving/receiving-meta"
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  type CarouselApi,
} from "@/components/ui/carousel"
import { formatDateTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { HardwareGroup } from "@/services/assets"
import { EquipmentChassisVisual } from "./chassis-visual"
import {
  HardwareBreakdownChart,
  HardwareCategoryBarChart,
  SpecCompletenessRadialChart,
} from "./equipment-charts"
import {
  buildHardwareSubsystems,
  specCompleteness,
  type Device,
  type EquipmentProfile,
  type HardwareSubsystemCard,
} from "./equipment-data"
import { InstalledParts } from "./installed-parts"

function SpecFields({ spec }: { spec: Record<string, unknown> }) {
  const entries = Object.entries(spec).filter(
    ([field, v]) => field !== "schema_version" && v != null && v !== "",
  )
  if (!entries.length) {
    return <p className="mt-2 text-xs text-muted-foreground">暂未登记详细参数</p>
  }
  return (
    <dl className="mt-3 grid grid-cols-12 gap-2.5 text-xs">
      {entries.map(([field, v]) => (
        <div
          key={field}
          className="col-span-6 rounded-lg border border-border/50 bg-muted/35 px-2.5 py-2 sm:col-span-4"
        >
          <dt className="text-[11px] text-muted-foreground">
            {(SPEC_FIELD_LABELS[field] || field).replace(" (GB)", "")}
          </dt>
          <dd className="mt-0.5 font-medium text-foreground wrap-anywhere">
            {field.endsWith("_bytes") && typeof v === "number"
              ? formatBytes(v)
              : typeof v === "boolean"
                ? v
                  ? "是"
                  : "否"
                : String(v)}
          </dd>
        </div>
      ))}
    </dl>
  )
}

const subsystemIcons: Record<HardwareSubsystemCard["icon"], typeof Cpu> = {
  cpu: Cpu,
  memory: Server,
  disk: HardDrive,
  nic: Network,
  hba: Cable,
  controller: SlidersHorizontal,
  optical: Cable,
  power: Zap,
}

const AUTOPLAY_INTERVAL_MS = 4000

function SubsystemItemRow({
  group,
  showKindBadge = false,
}: {
  group: HardwareGroup
  showKindBadge?: boolean
}) {
  const tokens = getSpecHighlightTokens(group.spec)
  return (
    <div className="space-y-1.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate font-medium text-foreground" title={group.name}>
            {group.name}
          </span>
          {showKindBadge && (
            <span className="shrink-0 rounded border border-border/60 bg-muted/50 px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground">
              {labelComponentKind(group.kind)}
            </span>
          )}
        </div>
        <span className="shrink-0 rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-primary">
          × {group.quantity}
        </span>
      </div>
      {tokens.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {tokens.map((tok) => (
            <span
              key={tok}
              className="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
            >
              {tok}
            </span>
          ))}
        </div>
      ) : (
        <p className="text-[11px] leading-5 text-muted-foreground">已登记型号，暂无细分规格</p>
      )}
    </div>
  )
}

function HardwareSubsystem({
  card,
  className,
  autoplayOffsetMs = 0,
}: {
  card: HardwareSubsystemCard
  className?: string
  autoplayOffsetMs?: number
}) {
  const Icon = subsystemIcons[card.icon]
  const tone = toneStyles[card.tone]
  const isUnregistered = card.headline === "未登记"
  const hasMultiple = card.items.length > 1
  const hasMixedKinds = new Set(card.items.map((item) => item.kind)).size > 1
  const [api, setApi] = useState<CarouselApi>()
  const [currentSlide, setCurrentSlide] = useState(0)
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    if (!api) return
    const sync = () => {
      setCurrentSlide(api.selectedScrollSnap())
    }
    sync()
    api.on("select", sync)
    api.on("reInit", sync)
    return () => {
      api.off("select", sync)
      api.off("reInit", sync)
    }
  }, [api])

  useEffect(() => {
    if (!api || !hasMultiple || paused) return
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return
    }
    let intervalId: number | undefined
    const timeoutId = window.setTimeout(() => {
      intervalId = window.setInterval(() => {
        if (document.visibilityState === "visible") {
          api.scrollNext()
        }
      }, AUTOPLAY_INTERVAL_MS)
    }, autoplayOffsetMs)
    return () => {
      window.clearTimeout(timeoutId)
      if (intervalId !== undefined) {
        window.clearInterval(intervalId)
      }
    }
  }, [api, autoplayOffsetMs, hasMultiple, paused])

  const interactionProps = hasMultiple
    ? {
        onMouseEnter: () => setPaused(true),
        onMouseLeave: () => setPaused(false),
        onFocusCapture: () => setPaused(true),
        onBlurCapture: (e: React.FocusEvent<HTMLElement>) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setPaused(false)
          }
        },
      }
    : {}

  return (
    <article
      className={cn(
        "flex h-full min-w-0 flex-col gap-3 rounded-xl border border-border/80 bg-card p-4 shadow-2xs",
        className,
      )}
      {...interactionProps}
    >
      <div className="space-y-2">
        <div className="flex h-6 items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-2 text-xs font-semibold text-muted-foreground">
            <span
              aria-hidden="true"
              className={cn(
                "flex size-6 shrink-0 items-center justify-center rounded-md ring-1 ring-inset",
                tone.iconWell,
              )}
            >
              <Icon className="size-3.5" />
            </span>
            <span className="truncate" title={card.title}>
              {card.title}
            </span>
          </span>
          {hasMultiple ? (
            <div className="flex shrink-0 items-center gap-0.5 rounded-md border border-border/70 bg-muted/40 px-1 py-0.5 text-[11px] text-muted-foreground">
              <button
                type="button"
                onClick={() => api?.scrollPrev()}
                aria-label={`上一项${card.title}`}
                className="flex size-4 items-center justify-center rounded transition-colors hover:bg-background hover:text-foreground"
              >
                <ChevronLeft className="size-3" />
              </button>
              <span className="min-w-8 text-center font-mono text-[10px] tabular-nums text-foreground/80">
                {Math.min(currentSlide, card.items.length - 1) + 1} / {card.items.length}
              </span>
              <button
                type="button"
                onClick={() => api?.scrollNext()}
                aria-label={`下一项${card.title}`}
                className="flex size-4 items-center justify-center rounded transition-colors hover:bg-background hover:text-foreground"
              >
                <ChevronRight className="size-3" />
              </button>
            </div>
          ) : (
            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
              台账
            </span>
          )}
        </div>

        <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <p
            className={cn(
              "text-lg leading-7 font-semibold tabular-nums tracking-tight wrap-anywhere",
              isUnregistered && "text-sm font-normal text-muted-foreground",
            )}
          >
            {card.headline}
          </p>
          {card.subline && (
            <span
              title={card.subline}
              className="inline-flex max-w-full items-center truncate rounded-md border border-border/60 bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
            >
              {card.subline}
            </span>
          )}
        </div>
      </div>

      <div className="border-t border-border/60 pt-2.5">
        {hasMultiple ? (
          <Carousel
            setApi={setApi}
            opts={{ loop: true, align: "start" }}
            orientation="horizontal"
            aria-label={`${card.title}型号轮播`}
            className="w-full"
          >
            <CarouselContent className="-ml-3">
              {card.items.map((group) => (
                <CarouselItem key={group.revision_id} className="pl-3">
                  <SubsystemItemRow group={group} showKindBadge={hasMixedKinds} />
                </CarouselItem>
              ))}
            </CarouselContent>
          </Carousel>
        ) : card.items.length === 1 ? (
          <SubsystemItemRow group={card.items[0]} />
        ) : card.specChips?.length ? (
          <div className="space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-foreground">在位光模块汇总参数</span>
              <span className="shrink-0 rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-primary">
                {card.specChips.length} 项规格
              </span>
            </div>
            <div className="flex flex-wrap gap-1">
              {card.specChips.map(([label, val]) => (
                <span
                  key={label}
                  className="inline-flex items-center gap-1 rounded bg-muted/70 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                >
                  <span>{label}</span>
                  <span className="font-mono text-foreground">{val}</span>
                </span>
              ))}
            </div>
          </div>
        ) : (
          <p className="text-xs leading-5 text-muted-foreground">
            {card.emptyText || "暂未登记组件"}
          </p>
        )}
      </div>
    </article>
  )
}

export function InventorySummary({
  device,
  profile,
}: {
  device: Device
  profile: EquipmentProfile
}) {
  const inventory = device.equipment
  const summary = specCompleteness(device, profile)
  const subsystems = buildHardwareSubsystems(device)
  const rows = inventory?.breakdown ?? []
  const groups = profile.groups(device).filter(([, items]) => items.length)
  const included = new Set(groups.flatMap(([, items]) => items.map((g) => g.revision_id)))
  const other = (device.hardware ?? []).filter((g) => !included.has(g.revision_id))
  if (other.length) groups.push(["其他在位组件", other])

  const totalHardwareUnits = (device.hardware ?? []).reduce((s, g) => s + g.quantity, 0)
  const sysEntries = Object.entries(device.observation?.system_info ?? {})
  const cardColClass =
    profile.category === "server"
      ? "col-span-12 md:col-span-6 xl:col-span-4"
      : "col-span-12 md:col-span-6"

  return (
    <div className="w-full min-w-0 space-y-4 animate-in fade-in-0 duration-200">
      <section aria-label="硬件装机配置摘要" className="grid grid-cols-12 items-stretch gap-3.5">
        {subsystems.map((card, index) => (
          <HardwareSubsystem
            key={card.id}
            card={card}
            className={cardColClass}
            autoplayOffsetMs={(index % 3) * 650}
          />
        ))}
      </section>

      {/* Visual Analytics Bento: Provenance & Completeness + Breakdown Donut + Category Bar */}
      <section aria-label="硬件结构与采集分析" className="grid grid-cols-12 gap-4">
        <div className="col-span-12 flex min-w-0 flex-col gap-4 lg:col-span-4">
          <div className="rounded-xl border border-border/80 bg-card p-4 shadow-2xs">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-sm font-semibold">
                <CheckCircle2 size={15} className="shrink-0 text-primary" />
                <span className="truncate">手工台账与规格完整度</span>
              </span>
              <span className="shrink-0 whitespace-nowrap rounded-full border bg-muted/60 px-2 py-0.5 font-mono text-[11px]">
                v{device.configuration_version} · {totalHardwareUnits} 件
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-4">
              <SpecCompletenessRadialChart
                percent={summary.percent}
                complete={summary.complete}
                total={summary.total}
              />
              <div className="min-w-0 flex-1 space-y-1.5 text-xs">
                <p className="text-muted-foreground">
                  已确认基线与实装配置共{" "}
                  <strong className="font-mono text-foreground">{totalHardwareUnits}</strong>{" "}
                  件在位组件
                </p>
                {summary.missing.length > 0 ? (
                  <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
                    待补齐：{summary.missing.join("、")}
                  </p>
                ) : (
                  <p className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                    核心硬件规格参数已完整登记
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="flex-1 rounded-xl border border-border/80 bg-card p-4 shadow-2xs">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
                <Radio size={15} className="text-primary" />
                自动化采集与运行态
              </span>
              <span
                className={cn(
                  "rounded-full border px-2 py-0.5 text-[11px] font-medium",
                  device.observation
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-border bg-muted text-muted-foreground",
                )}
              >
                {device.observation ? "已上报运行快照" : "待接入采集"}
              </span>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {device.observation
                ? `来源：${device.observation.source} · 最近采集：${formatDateTime(device.observation.observed_at)}`
                : `计划协议：${device.monitoring?.planned_source || "只读接口"}（未接入前展示手工台账与实物记录）`}
            </p>
            {sysEntries.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {sysEntries.map(([k, v]) => (
                  <span key={k} className="rounded border bg-muted/40 px-2 py-0.5 text-[11px]">
                    <span className="text-muted-foreground">{k}：</span>
                    <span className="font-mono">{v}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="col-span-12 min-w-0 md:col-span-6 lg:col-span-4">
          <HardwareBreakdownChart title={inventory?.breakdown_title || "组件分布"} rows={rows} />
        </div>

        <div className="col-span-12 min-w-0 md:col-span-6 lg:col-span-4">
          <HardwareCategoryBarChart device={device} />
        </div>
      </section>

      {/* Installed Parts DataTable (bounded container prevents horizontal overflow) */}
      <div className="w-full min-w-0 overflow-hidden">
        <InstalledParts device={device} key={device.id + ":" + device.configuration_version} />
      </div>

      {/* Chassis Schematic + Physical Specs */}
      <div className="grid grid-cols-12 items-stretch gap-4">
        <div className="col-span-12 min-w-0 lg:col-span-6">
          <EquipmentChassisVisual category={profile.category} device={device} />
        </div>
        <section className="col-span-12 min-w-0 rounded-xl border border-border/80 bg-card p-5 shadow-2xs lg:col-span-6">
          <h2 className="flex items-center gap-2 font-semibold">
            <Ruler size={16} className="text-primary" />
            整机物理规格
          </h2>
          {device.physical_spec ? (
            <SpecFields
              spec={{
                ...device.physical_spec.spec,
                安装形式:
                  MOUNTING_TYPE_LABELS[device.physical_spec.mounting_type] ||
                  device.physical_spec.mounting_type,
                "高度（U）": device.physical_spec.height_u,
                rated_power_w:
                  device.physical_spec.rated_power_w ?? device.physical_spec.spec.rated_power_w,
              }}
            />
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">尚未登记整机规格</p>
          )}
        </section>
      </div>

      {/* Collapsible Component Specs */}
      <details className="group rounded-xl border border-border/80 bg-card shadow-2xs">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 p-4 font-semibold [&::-webkit-details-marker]:hidden">
          <span className="flex items-center gap-2 text-sm">
            <Boxes size={17} className="text-primary" />
            组件型号与完整规格
            <span className="rounded-full border bg-muted/60 px-2 py-0.5 font-mono text-[11px] font-normal text-muted-foreground">
              {groups.length} 组 · {totalHardwareUnits} 件
            </span>
          </span>
          <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
            <span className="group-open:hidden">展开查看完整参数</span>
            <span className="hidden group-open:inline">收起</span>
            <ChevronRight className="size-4 transition-transform group-open:rotate-90" />
          </span>
        </summary>
        <div className="border-t border-border/60 p-5">
          {groups.map(([title, items]) => (
            <div key={title} className="mb-5 last:mb-0">
              <div className="flex items-center justify-between rounded-lg bg-muted/70 px-3 py-2 text-xs font-semibold text-muted-foreground">
                <span>{title}</span>
                <span>{items.reduce((s, item) => s + item.quantity, 0)} 件</span>
              </div>
              <ul className="divide-y">
                {items.map((group) => (
                  <li key={group.revision_id} className="px-2 py-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 wrap-anywhere">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong className="font-medium text-foreground">{group.name}</strong>
                          <span className="rounded border bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            {labelComponentKind(group.kind)}
                          </span>
                        </div>
                        <SpecFields spec={group.spec} />
                      </div>
                      <span className="shrink-0 rounded-full border border-primary/20 bg-primary/10 px-2.5 py-0.5 font-mono text-xs font-semibold text-primary">
                        × {group.quantity}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {!groups.length && (
            <p className="py-2 text-sm text-muted-foreground">尚未登记在位组件。</p>
          )}
        </div>
      </details>
    </div>
  )
}
