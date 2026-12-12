import { components, healthMeta, type Device } from "./equipment-data"

function mediaAccent(media?: string | null) {
  const m = (media ?? "").toUpperCase()
  if (m.includes("NVME")) return "var(--chart-2)"
  if (m.includes("SSD")) return "var(--chart-3)"
  if (m.includes("SAS")) return "var(--chart-1)"
  return "var(--muted-foreground)"
}

export function StorageChassisVisual({ device }: { device: Device }) {
  const health = device.observation?.health ?? "unknown"
  const ledColor = healthMeta[health]?.stroke ?? "var(--muted-foreground)"
  const heightU = device.mounted_height_u ?? device.physical_spec?.height_u ?? 2
  const diskGroups = components(device, "disk")
  const totalDisks = diskGroups.reduce((s, g) => s + g.quantity, 0)
  const alerts = device.observation?.alerts ?? []
  const hasDiskAlert = alerts.some((a) => /盘|disk|drive|nvme|ssd/i.test(a.subject + a.message))
  const totalInstalled = (device.hardware ?? []).reduce((sum, g) => sum + g.quantity, 0)

  const bayCount = 16
  const filledBays = Math.min(bayCount, totalDisks)
  const bayColors = diskGroups.flatMap((g) =>
    Array.from({ length: g.quantity }, () => mediaAccent(g.spec.media_type)),
  )
  const svg = (
    <svg viewBox="0 0 280 110" className="w-full" role="img" aria-hidden="true">
      <rect
        x="4"
        y="6"
        width="272"
        height="98"
        rx="8"
        fill="var(--card)"
        stroke="var(--border)"
        strokeWidth="1.5"
      />
      <rect x="9" y="12" width="9" height="86" rx="2" fill="var(--muted)" />
      <rect x="262" y="12" width="9" height="86" rx="2" fill="var(--muted)" />
      {Array.from({ length: bayCount }, (_, i) => {
        const col = i % 8
        const row = Math.floor(i / 8)
        const x = 25 + col * 29
        const y = 14 + row * 24
        const active = i < filledBays
        const accent =
          hasDiskAlert && i === filledBays - 1 ? "var(--warning)" : bayColors[i] || "var(--chart-3)"
        return (
          <g key={i}>
            <rect
              x={x}
              y={y}
              width="24"
              height="19"
              rx="2.5"
              fill={active ? "var(--muted)" : "var(--background)"}
              stroke={active ? accent : "var(--border)"}
              strokeOpacity={active ? 0.9 : 0.7}
              strokeWidth="1"
            />
            <rect
              x={x + 3}
              y={y + 4}
              width="4"
              height="11"
              rx="1"
              fill={active ? accent : "var(--muted-foreground)"}
              fillOpacity={active ? 0.95 : 0.2}
            />
          </g>
        )
      })}
      <rect
        x="25"
        y="66"
        width="110"
        height="26"
        rx="4"
        fill="var(--muted)"
        fillOpacity="0.65"
        stroke="var(--border)"
      />
      <rect
        x="141"
        y="66"
        width="110"
        height="26"
        rx="4"
        fill="var(--muted)"
        fillOpacity="0.65"
        stroke="var(--border)"
      />
      <text
        x="33"
        y="82"
        fill="var(--foreground)"
        fontSize="8"
        fontFamily="monospace"
        opacity="0.8"
      >
        CTRL-A · CACHE
      </text>
      <text
        x="149"
        y="82"
        fill="var(--foreground)"
        fontSize="8"
        fontFamily="monospace"
        opacity="0.8"
      >
        CTRL-B · CACHE
      </text>
      <circle
        cx="240"
        cy="79"
        r="4"
        fill={ledColor}
        className={device.observation ? "equipment-led-pulse" : undefined}
      />
    </svg>
  )

  return (
    <div className="w-full rounded-xl border border-border/75 bg-muted/35 p-2.5 backdrop-blur-xs">
      {svg}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 px-1 text-[11px] text-muted-foreground">
        <span className="rounded bg-background/80 px-1.5 py-0.5 font-mono border border-border/60">
          {heightU}U 机架
        </span>
        <span className="rounded bg-background/80 px-1.5 py-0.5 font-mono border border-border/60">
          {totalInstalled} 件在位
        </span>
        <span className="rounded bg-background/80 px-1.5 py-0.5 font-mono border border-border/60">
          v{device.configuration_version}
        </span>
      </div>
    </div>
  )
}
