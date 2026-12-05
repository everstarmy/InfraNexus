import {
  Boxes,
  Cable,
  CheckCircle2,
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
import { formatDateTime } from "@/lib/format"
import { cn } from "@/lib/utils"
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

function HardwareSubsystem({ card }: { card: HardwareSubsystemCard }) {
  const Icon = subsystemIcons[card.icon]
  const tone = toneStyles[card.tone]
  const isUnregistered = card.headline === "未登记"
  return (
    <article className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/80 bg-card p-4 shadow-2xs">
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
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
            <span className="wrap-anywhere">{card.title}</span>
          </span>
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
            台账
          </span>
        </div>

        <div>
          <p
            className={cn(
              "text-lg font-semibold tabular-nums tracking-tight wrap-anywhere",
              isUnregistered && "text-sm font-normal text-muted-foreground",
            )}
          >
            {card.headline}
          </p>
          {card.subline && <p className="mt-0.5 text-xs text-muted-foreground">{card.subline}</p>}
        </div>
      </div>

      {card.items.length > 0 ? (
        <ul className="space-y-2 border-t border-border/60 pt-2.5">
          {card.items.map((group) => {
            const tokens = getSpecHighlightTokens(group.spec)
            return (
              <li key={group.revision_id} className="space-y-1 text-xs">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0 font-medium text-foreground wrap-anywhere">
                    {group.name}
                  </span>
                  <span className="shrink-0 rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-primary">
                    × {group.quantity}
                  </span>
                </div>
                {tokens.length > 0 && (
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
                )}
              </li>
            )
          })}
        </ul>
      ) : card.specChips?.length ? (
        <dl className="grid grid-cols-1 gap-1.5 border-t border-border/60 pt-2.5 text-xs">
          {card.specChips.map(([label, val]) => (
            <div key={label} className="flex items-center justify-between gap-2">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-mono font-medium text-foreground">{val}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
          {card.emptyText || "暂未登记组件"}
        </p>
      )}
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
  const isServer = profile.category === "server"
  const columnCount = isServer ? 3 : 2
  const columnClass = isServer ? "lg:col-span-4" : "md:col-span-6"
  // Each column stacks independently so a long component list does not stretch adjacent cards.
  const subsystemColumns = subsystems
    .slice(0, columnCount)
    .map((_, columnIndex) =>
      subsystems.filter((_, cardIndex) => cardIndex % columnCount === columnIndex),
    )

  return (
    <div className="w-full min-w-0 space-y-4 animate-in fade-in-0 duration-200">
      <section aria-label="硬件装机配置摘要" className="grid grid-cols-12 items-start gap-3.5">
        {subsystemColumns.map((cards) => (
          <div
            key={cards[0].id}
            className={cn("col-span-12 flex min-w-0 flex-col gap-3.5", columnClass)}
          >
            {cards.map((card) => (
              <HardwareSubsystem key={card.id} card={card} />
            ))}
          </div>
        ))}
      </section>

      {/* Visual Analytics Bento: Provenance & Completeness + Breakdown Donut + Category Bar */}
      <section aria-label="硬件结构与采集分析" className="grid grid-cols-12 gap-4">
        <div className="col-span-12 flex min-w-0 flex-col gap-4 lg:col-span-4">
          <div className="rounded-xl border border-border/80 bg-card p-4 shadow-2xs">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
                <CheckCircle2 size={15} className="text-primary" />
                手工台账与规格完整度
              </span>
              <span className="rounded-full border bg-muted/60 px-2 py-0.5 font-mono text-[11px]">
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

      {/* Component Specs + Chassis Schematic + Physical Specs */}
      <div className="grid grid-cols-12 gap-4">
        <section className="col-span-12 min-w-0 rounded-xl border border-border/80 bg-card p-5 shadow-2xs lg:col-span-8">
          <h2 className="mb-4 flex items-center gap-2 font-semibold">
            <Boxes size={17} className="text-primary" />
            组件型号与完整规格
          </h2>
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
            <p className="py-4 text-sm text-muted-foreground">尚未登记在位组件。</p>
          )}
        </section>

        <div className="col-span-12 space-y-4 lg:col-span-4">
          <EquipmentChassisVisual category={profile.category} device={device} />
          <section className="rounded-xl border border-border/80 bg-card p-5 shadow-2xs">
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
      </div>
    </div>
  )
}
