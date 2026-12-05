import { components, healthMeta, type Device, type EquipmentProfile } from "./equipment-data"

function mediaAccent(media?: string | null) {
  const m = (media ?? "").toUpperCase()
  if (m.includes("NVME")) return "var(--chart-2)"
  if (m.includes("SSD")) return "var(--chart-3)"
  if (m.includes("SAS")) return "var(--chart-1)"
  return "var(--muted-foreground)"
}

function speedAccent(speedMbps?: number | null) {
  if (!speedMbps) return "var(--chart-1)"
  if (speedMbps >= 64000) return "var(--chart-3)"
  if (speedMbps >= 32000) return "var(--chart-2)"
  return "var(--chart-4)"
}

export function EquipmentChassisVisual({
  category,
  device,
}: {
  category: EquipmentProfile["category"]
  device?: Device
}) {
  const health = device?.observation?.health ?? "unknown"
  const ledColor = healthMeta[health]?.stroke ?? "var(--muted-foreground)"
  const heightU =
    device?.mounted_height_u ?? device?.physical_spec?.height_u ?? (category === "fc_switch" ? 1 : 2)
  const diskGroups = device ? components(device, "disk") : []
  const totalDisks = diskGroups.reduce((s, g) => s + g.quantity, 0)
  const cpuQty = device ? components(device, "cpu").reduce((s, g) => s + g.quantity, 0) : 2
  const memQty = device ? components(device, "memory").reduce((s, g) => s + g.quantity, 0) : 8
  const opticGroups = device ? components(device, "optical_module") : []
  const totalOptics = opticGroups.reduce((s, g) => s + g.quantity, 0)
  const psuQty = device
    ? components(device, "power_supply").reduce((s, g) => s + g.quantity, 0)
    : 2
  const alerts = device?.observation?.alerts ?? []
  const hasDiskAlert = alerts.some((a) => /盘|disk|drive|nvme|ssd/i.test(a.subject + a.message))
  const portConfigs =
    device?.observation?.logical_config?.filter((obj) => obj.kind === "port") ?? []
  const totalInstalled = device
    ? (device.hardware ?? []).reduce((sum, g) => sum + g.quantity, 0)
    : 0

  let svg: React.ReactNode
  if (category === "storage") {
    const bayCount = 16
    const filledBays = device ? Math.min(bayCount, totalDisks) : 12
    const bayColors = diskGroups.flatMap((g) =>
      Array.from({ length: g.quantity }, () => mediaAccent(g.spec.media_type)),
    )
    svg = (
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
            hasDiskAlert && i === filledBays - 1
              ? "var(--warning)"
              : bayColors[i] || "var(--chart-3)"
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
        <text x="33" y="82" fill="var(--foreground)" fontSize="8" fontFamily="monospace" opacity="0.8">
          CTRL-A · CACHE
        </text>
        <text x="149" y="82" fill="var(--foreground)" fontSize="8" fontFamily="monospace" opacity="0.8">
          CTRL-B · CACHE
        </text>
        <circle
          cx="240"
          cy="79"
          r="4"
          fill={ledColor}
          className={device?.observation ? "equipment-led-pulse" : undefined}
        />
      </svg>
    )
  } else if (category === "fc_switch") {
    const portCount = 16
    const filledPorts = device ? Math.min(portCount, totalOptics) : 12
    const opticColors = opticGroups.flatMap((g) =>
      Array.from({ length: g.quantity }, () => speedAccent(g.spec.speed_mbps)),
    )
    svg = (
      <svg viewBox="0 0 280 94" className="w-full" role="img" aria-hidden="true">
        <rect
          x="4"
          y="10"
          width="272"
          height="74"
          rx="8"
          fill="var(--card)"
          stroke="var(--border)"
          strokeWidth="1.5"
        />
        <rect x="9" y="16" width="9" height="62" rx="2" fill="var(--muted)" />
        <rect x="262" y="16" width="9" height="62" rx="2" fill="var(--muted)" />
        {Array.from({ length: portCount }, (_, i) => {
          const col = i % 8
          const row = Math.floor(i / 8)
          const x = 26 + col * 24
          const y = 20 + row * 22
          const active = i < filledPorts
          const portObj = portConfigs[i]
          const portColor = portObj
            ? /down|offline|fault/i.test(JSON.stringify(portObj.attributes ?? ""))
              ? "var(--destructive)"
              : "var(--success)"
            : opticColors[i] || "var(--chart-1)"
          return (
            <g key={i}>
              <rect
                x={x}
                y={y}
                width="20"
                height="16"
                rx="2"
                fill={active ? "var(--muted)" : "var(--background)"}
                stroke={active ? portColor : "var(--border)"}
                strokeOpacity={active ? 0.9 : 0.7}
                strokeWidth="1"
              />
              <circle
                cx={x + 15}
                cy={y + 4.5}
                r="1.8"
                fill={active ? portColor : "var(--muted-foreground)"}
                fillOpacity={active ? 1 : 0.25}
              />
            </g>
          )
        })}
        <rect
          x="222"
          y="20"
          width="32"
          height="38"
          rx="3"
          fill="var(--muted)"
          fillOpacity="0.65"
          stroke="var(--border)"
        />
        <text x="227" y="34" fill="var(--muted-foreground)" fontSize="7" fontFamily="monospace">
          PSU
        </text>
        <text x="228" y="46" fill="var(--foreground)" fontSize="8" fontFamily="monospace" fontWeight="600">
          ×{psuQty || 0}
        </text>
        <circle
          cx="244"
          cy="52"
          r="3.2"
          fill={ledColor}
          className={device?.observation ? "equipment-led-pulse" : undefined}
        />
        <text x="26" y="74" fill="var(--muted-foreground)" fontSize="7" fontFamily="monospace">
          {heightU}U SAN FABRIC · {device ? `${totalOptics} OPTICS` : "FC SWITCH"}
        </text>
      </svg>
    )
  } else {
    const bayCount = 8
    const filledDisks = device ? Math.min(bayCount, totalDisks) : 6
    svg = (
      <svg viewBox="0 0 280 98" className="w-full" role="img" aria-hidden="true">
        <rect
          x="4"
          y="8"
          width="272"
          height="82"
          rx="8"
          fill="var(--card)"
          stroke="var(--border)"
          strokeWidth="1.5"
        />
        <rect x="9" y="14" width="9" height="70" rx="2" fill="var(--muted)" />
        <rect x="262" y="14" width="9" height="70" rx="2" fill="var(--muted)" />
        {Array.from({ length: bayCount }, (_, i) => {
          const col = i % 4
          const row = Math.floor(i / 4)
          const x = 25 + col * 33
          const y = 16 + row * 23
          const active = i < filledDisks
          const bayColor =
            hasDiskAlert && i === filledDisks - 1 ? "var(--warning)" : "var(--primary)"
          return (
            <g key={i}>
              <rect
                x={x}
                y={y}
                width="28"
                height="18"
                rx="2.5"
                fill={active ? "var(--muted)" : "var(--background)"}
                stroke={active ? bayColor : "var(--border)"}
                strokeOpacity={active ? 0.9 : 0.7}
                strokeWidth="1"
              />
              <rect
                x={x + 4}
                y={y + 6}
                width="14"
                height="3"
                rx="1"
                fill={active ? bayColor : "var(--muted-foreground)"}
                fillOpacity={active ? 0.85 : 0.2}
              />
            </g>
          )
        })}
        <rect
          x="162"
          y="16"
          width="92"
          height="42"
          rx="4"
          fill="var(--muted)"
          fillOpacity="0.65"
          stroke="var(--border)"
        />
        <text x="170" y="30" fill="var(--foreground)" fontSize="7.5" fontFamily="monospace" fontWeight="600">
          CPU×{cpuQty} · MEM×{memQty}
        </text>
        {Array.from({ length: Math.min(8, Math.max(2, memQty)) }, (_, i) => (
          <rect
            key={i}
            x={170 + i * 9}
            y="38"
            width="5"
            height="12"
            rx="1"
            fill="var(--primary)"
            fillOpacity={device ? 0.85 : 0.45}
          />
        ))}
        <circle
          cx="244"
          cy="74"
          r="4"
          fill={ledColor}
          className={device?.observation ? "equipment-led-pulse" : undefined}
        />
        <text x="25" y="77" fill="var(--muted-foreground)" fontSize="7" fontFamily="monospace">
          {heightU}U COMPUTE · {device ? `${totalDisks} DRIVES` : "SERVER"}
        </text>
      </svg>
    )
  }

  return (
    <div className="w-full rounded-xl border border-border/75 bg-muted/35 p-2.5 backdrop-blur-xs">
      {svg}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 px-1 text-[11px] text-muted-foreground">
        <span className="rounded bg-background/80 px-1.5 py-0.5 font-mono border border-border/60">
          {heightU}U 机架
        </span>
        {device ? (
          <>
            <span className="rounded bg-background/80 px-1.5 py-0.5 font-mono border border-border/60">
              {totalInstalled} 件在位
            </span>
            <span className="rounded bg-background/80 px-1.5 py-0.5 font-mono border border-border/60">
              v{device.configuration_version}
            </span>
          </>
        ) : (
          <span className="rounded bg-background/80 px-1.5 py-0.5 border border-border/60">
            设备硬件拓扑示意
          </span>
        )}
      </div>
    </div>
  )
}
