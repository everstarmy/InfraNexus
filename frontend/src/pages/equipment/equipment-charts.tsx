import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Label,
  LabelList,
  Pie,
  PieChart,
  PolarAngleAxis,
  RadialBar,
  RadialBarChart,
  XAxis,
  YAxis,
} from "recharts"
import { labelComponentKind } from "@/components/receiving/receiving-meta"
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart"
import type { EquipmentObservation } from "@/services/assets"
import { computeAlertStats, type Device } from "./equipment-data"

const SERIES_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
]

export function SpecCompletenessRadialChart({
  percent,
  complete,
  total,
}: {
  percent: number
  complete: number
  total: number
}) {
  const data = [{ name: "completeness", value: percent, fill: "var(--color-completeness)" }]
  const config: ChartConfig = {
    completeness: { label: "规格完整度", color: "var(--chart-1)" },
  }
  return (
    <ChartContainer
      config={config}
      initialDimension={{ width: 140, height: 124 }}
      className="mx-auto aspect-square h-[122px] w-[122px] shrink-0"
    >
      <RadialBarChart
        data={data}
        startAngle={90}
        endAngle={-270}
        innerRadius={40}
        outerRadius={56}
      >
        <PolarAngleAxis type="number" domain={[0, 100]} tick={false} />
        <RadialBar dataKey="value" background cornerRadius={8} isAnimationActive={false} />
        <Label
          content={({ viewBox }) => {
            if (!viewBox || !("cx" in viewBox) || !("cy" in viewBox)) return null
            const cx = viewBox.cx ?? 61
            const cy = viewBox.cy ?? 61
            return (
              <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle">
                <tspan x={cx} y={cy - 4} className="fill-foreground text-lg font-semibold tabular-nums">
                  {percent}%
                </tspan>
                <tspan x={cx} y={cy + 14} className="fill-muted-foreground text-[10px]">
                  {complete}/{total} 项
                </tspan>
              </text>
            )
          }}
        />
      </RadialBarChart>
    </ChartContainer>
  )
}

export function HardwareBreakdownChart({
  title,
  rows,
}: {
  title: string
  rows: { label: string; quantity: number }[]
}) {
  const total = rows.reduce((sum, r) => sum + r.quantity, 0)
  const data = rows.map((row, idx) => ({
    key: `item_${idx}`,
    label: row.label,
    quantity: row.quantity,
    fill: SERIES_COLORS[idx % SERIES_COLORS.length],
  }))
  const config: ChartConfig = Object.fromEntries(
    data.map((d) => [d.key, { label: d.label, color: d.fill }]),
  )

  return (
    <section className="flex h-full flex-col justify-between rounded-xl border border-border/80 bg-card p-4 shadow-2xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        <span className="rounded-md bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
          {total} 件
        </span>
      </div>

      {data.length > 0 ? (
        <div className="mt-2 flex flex-1 flex-col justify-between gap-3">
          <ChartContainer
            config={config}
            initialDimension={{ width: 280, height: 170 }}
            className="mx-auto aspect-auto h-[170px] w-full"
          >
            <PieChart>
              <ChartTooltip
                cursor={false}
                content={
                  <ChartTooltipContent
                    nameKey="label"
                    formatter={(value, name) => (
                      <div className="flex w-full items-center justify-between gap-4">
                        <span className="text-muted-foreground">{String(name)}</span>
                        <span className="font-mono font-medium tabular-nums">{String(value)} 件</span>
                      </div>
                    )}
                  />
                }
              />
              <Pie
                data={data}
                dataKey="quantity"
                nameKey="label"
                innerRadius={44}
                outerRadius={68}
                paddingAngle={2}
                strokeWidth={2}
                isAnimationActive={false}
              >
                {data.map((entry) => (
                  <Cell key={entry.key} fill={entry.fill} />
                ))}
                <Label
                  content={({ viewBox }) => {
                    if (!viewBox || !("cx" in viewBox) || !("cy" in viewBox)) return null
                    const cx = viewBox.cx ?? 140
                    const cy = viewBox.cy ?? 85
                    return (
                      <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle">
                        <tspan x={cx} y={cy - 4} className="fill-foreground text-xl font-semibold tabular-nums">
                          {total}
                        </tspan>
                        <tspan x={cx} y={cy + 14} className="fill-muted-foreground text-[10px]">
                          总计
                        </tspan>
                      </text>
                    )
                  }}
                />
              </Pie>
            </PieChart>
          </ChartContainer>

          <ul className="space-y-1.5 border-t border-border/60 pt-2.5 text-xs">
            {data.map((item) => (
              <li key={item.key} className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="size-2.5 shrink-0 rounded-xs"
                    style={{ background: item.fill }}
                  />
                  <span className="truncate text-foreground">{item.label}</span>
                </span>
                <span className="shrink-0 font-mono font-medium text-muted-foreground tabular-nums">
                  {item.quantity} ({total > 0 ? Math.round((item.quantity / total) * 100) : 0}%)
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="my-auto flex h-[170px] items-center justify-center rounded-lg border border-dashed text-xs text-muted-foreground">
          暂无可统计的组件。
        </div>
      )}
    </section>
  )
}

const SHORT_KIND_LABELS: Record<string, string> = {
  cpu: "处理器",
  memory: "内存",
  disk: "硬盘",
  nic: "网卡",
  hba: "HBA 卡",
  power_supply: "电源",
  fan: "风扇",
  controller: "控制器",
  optical_module: "光模块",
  other: "其他",
}

export function HardwareCategoryBarChart({ device }: { device: Device }) {
  const byKind = new Map<string, number>()
  for (const g of device.hardware ?? []) {
    byKind.set(g.kind, (byKind.get(g.kind) ?? 0) + g.quantity)
  }
  const data = Array.from(byKind.entries()).map(([kind, quantity], idx) => ({
    kind,
    label: SHORT_KIND_LABELS[kind] ?? labelComponentKind(kind),
    quantity,
    fill: SERIES_COLORS[idx % SERIES_COLORS.length],
  }))
  const config: ChartConfig = {
    quantity: { label: "在位数量", color: "var(--chart-2)" },
  }
  const chartHeight = Math.max(195, data.length * 28 + 20)

  return (
    <section className="flex h-full flex-col justify-between rounded-xl border border-border/80 bg-card p-4 shadow-2xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">在位硬件品类构成</h2>
        <span className="rounded-md bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
          {data.length} 类
        </span>
      </div>
      {data.length > 0 ? (
        <ChartContainer
          config={config}
          initialDimension={{ width: 280, height: chartHeight }}
          className="mt-2 aspect-auto w-full"
          style={{ height: chartHeight }}
        >
          <BarChart data={data} layout="vertical" margin={{ left: 4, right: 28, top: 4, bottom: 4 }}>
            <CartesianGrid horizontal={false} strokeDasharray="3 3" />
            <XAxis type="number" allowDecimals={false} hide />
            <YAxis
              dataKey="label"
              type="category"
              width={66}
              interval={0}
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11 }}
            />
            <ChartTooltip content={<ChartTooltipContent hideLabel />} />
            <Bar
              dataKey="quantity"
              radius={[0, 5, 5, 0]}
              barSize={16}
              maxBarSize={18}
              isAnimationActive={false}
            >
              {data.map((entry) => (
                <Cell key={entry.kind} fill={entry.fill} />
              ))}
              <LabelList
                dataKey="quantity"
                position="right"
                className="fill-muted-foreground font-mono text-[11px]"
              />
            </Bar>
          </BarChart>
        </ChartContainer>
      ) : (
        <div className="my-auto flex h-[195px] items-center justify-center rounded-lg border border-dashed text-xs text-muted-foreground">
          尚未登记在位硬件
        </div>
      )}
    </section>
  )
}

export function BaselineComparisonChart({
  rows,
}: {
  rows: { kind: string; baseline: number; current: number }[]
}) {
  const data = rows.map((r) => ({
    label: labelComponentKind(r.kind),
    baseline: r.baseline,
    current: r.current,
  }))
  const config: ChartConfig = {
    baseline: { label: "验收基线", color: "var(--chart-4)" },
    current: { label: "当前在位", color: "var(--chart-1)" },
  }

  return (
    <section className="rounded-xl border border-border/80 bg-card p-4 shadow-2xs">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">基线 vs 当前品类数量对比</h3>
        <span className="text-xs text-muted-foreground">按组件品类对照</span>
      </div>
      {data.length > 0 ? (
        <ChartContainer
          config={config}
          initialDimension={{ width: 420, height: 210 }}
          className="aspect-auto h-[210px] w-full"
        >
          <BarChart data={data} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
            <CartesianGrid vertical={false} strokeDasharray="3 3" />
            <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11 }} />
            <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 11 }} />
            <ChartTooltip content={<ChartTooltipContent />} />
            <ChartLegend content={<ChartLegendContent />} />
            <Bar
              dataKey="baseline"
              fill="var(--color-baseline)"
              radius={[4, 4, 0, 0]}
              maxBarSize={28}
              isAnimationActive={false}
            />
            <Bar
              dataKey="current"
              fill="var(--color-current)"
              radius={[4, 4, 0, 0]}
              maxBarSize={28}
              isAnimationActive={false}
            />
          </BarChart>
        </ChartContainer>
      ) : (
        <div className="flex h-[180px] items-center justify-center rounded-lg border border-dashed text-xs text-muted-foreground">
          暂无基线对照数据
        </div>
      )}
    </section>
  )
}

export function LogicalDistributionChart({
  rows,
  labels,
}: {
  rows: NonNullable<EquipmentObservation["logical_config"]>
  labels: Record<string, string>
}) {
  const counts = new Map<string, number>()
  for (const r of rows) counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1)
  const data = Array.from(counts.entries()).map(([kind, count], idx) => ({
    kind,
    label: labels[kind] || kind,
    count,
    fill: SERIES_COLORS[idx % SERIES_COLORS.length],
  }))
  const config: ChartConfig = {
    count: { label: "对象数", color: "var(--chart-1)" },
  }
  if (!data.length) return null

  return (
    <div className="rounded-xl border border-border/80 bg-background p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-muted-foreground">逻辑对象类型分布图</h3>
        <span className="font-mono text-xs text-muted-foreground">{rows.length} 个对象</span>
      </div>
      <ChartContainer
        config={config}
        initialDimension={{ width: 420, height: 170 }}
        className="aspect-auto h-[170px] w-full"
      >
        <BarChart data={data} margin={{ top: 6, right: 12, left: -16, bottom: 0 }}>
          <CartesianGrid vertical={false} strokeDasharray="3 3" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11 }} />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 11 }} />
          <ChartTooltip content={<ChartTooltipContent hideLabel />} />
          <Bar
            dataKey="count"
            radius={[5, 5, 0, 0]}
            maxBarSize={28}
            isAnimationActive={false}
          >
            {data.map((entry) => (
              <Cell key={entry.kind} fill={entry.fill} />
            ))}
          </Bar>
        </BarChart>
      </ChartContainer>
    </div>
  )
}

export function AlertBreakdownChart({ device }: { device: Device }) {
  const stats = computeAlertStats(device)
  const total = stats.activeCount + stats.history.length
  if (total === 0) return null

  const severityData = [
    { name: "严重", count: stats.critical, fill: "var(--destructive)" },
    { name: "警告", count: stats.warning, fill: "var(--warning)" },
    { name: "提示", count: stats.info, fill: "var(--chart-2)" },
    {
      name: "历史归档",
      count: stats.history.length,
      fill: "var(--chart-3)",
    },
  ].filter((d) => d.count > 0)

  const config: ChartConfig = {
    count: { label: "告警条数", color: "var(--chart-1)" },
  }

  return (
    <div className="rounded-xl border border-border/80 bg-card p-4 shadow-2xs">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">告警级别与归档分布</h3>
        <span className="font-mono text-xs text-muted-foreground">共 {total} 条</span>
      </div>
      <ChartContainer
        config={config}
        initialDimension={{ width: 420, height: 150 }}
        className="aspect-auto h-[150px] w-full"
      >
        <BarChart data={severityData} layout="vertical" margin={{ left: 6, right: 16, top: 4, bottom: 4 }}>
          <CartesianGrid horizontal={false} strokeDasharray="3 3" />
          <XAxis type="number" allowDecimals={false} hide />
          <YAxis dataKey="name" type="category" width={64} tickLine={false} axisLine={false} tick={{ fontSize: 11 }} />
          <ChartTooltip content={<ChartTooltipContent hideLabel />} />
          <Bar
            dataKey="count"
            radius={[0, 5, 5, 0]}
            barSize={18}
            maxBarSize={20}
            isAnimationActive={false}
          >
            {severityData.map((entry) => (
              <Cell key={entry.name} fill={entry.fill} />
            ))}
          </Bar>
        </BarChart>
      </ChartContainer>
    </div>
  )
}
