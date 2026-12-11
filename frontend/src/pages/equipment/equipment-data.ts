import type { LucideIcon } from "lucide-react"
import type {
  AssetDeviceDTO,
  EquipmentAlertStatus,
  EquipmentObservation,
  EquipmentObservationAlert,
  HardwareGroup,
} from "@/services/assets"
import { formatBytes } from "@/components/receiving/receiving-meta"

export type Device = AssetDeviceDTO

export interface EquipmentProfile {
  title: string
  description: string
  category: "server" | "storage" | "fc_switch"
  path: string
  icon: LucideIcon
  metrics: (device: Device) => [string, string | number][]
  groups: (device: Device) => [string, HardwareGroup[]][]
}

export function formatEquipmentValue(value: number | null, unit: string) {
  if (value == null) return "规格未登记完整"
  return unit === "B"
    ? formatBytes(value).split(" (")[0]
    : value.toLocaleString("zh-CN") + " " + unit
}

export function equipmentValue(d: Device, key: string) {
  const fact = d.equipment?.facts.find((f) => f.key === key)
  return fact ? formatEquipmentValue(fact.value, fact.unit) : "未登记"
}

export function components(device: Device, ...kinds: string[]) {
  return (device.hardware ?? []).filter((group) => kinds.includes(group.kind))
}

export function quantity(groups: HardwareGroup[]) {
  return groups.length ? groups.reduce((sum, group) => sum + group.quantity, 0) : "未登记"
}

export function capacity(groups: HardwareGroup[]) {
  if (!groups.length || groups.some((g) => g.spec.capacity_bytes == null)) return "未登记完整"
  return formatBytes(groups.reduce((sum, g) => sum + g.quantity * g.spec.capacity_bytes!, 0)).split(
    " (",
  )[0]
}

export function addresses(d: Device) {
  return (
    d.management_ips
      ?.map((ip) => (ip.role === "primary_management" ? "主 " : "备 ") + ip.address)
      .join(" / ") || "未登记"
  )
}

export interface HardwareSubsystemCard {
  id: string
  title: string
  headline: string
  subline?: string
  icon: "cpu" | "memory" | "disk" | "nic" | "hba" | "controller" | "optical" | "power"
  tone: "primary" | "info" | "success" | "violet" | "warning" | "default"
  items: HardwareGroup[]
  specChips?: [string, string][]
  emptyText?: string
}

function factText(d: Device, key: string): string | null {
  const fact = d.equipment?.facts.find((f) => f.key === key)
  if (!fact || fact.value == null) return null
  return formatEquipmentValue(fact.value, fact.unit)
}

function totalCount(groups: HardwareGroup[]): number {
  return groups.reduce((sum, g) => sum + g.quantity, 0)
}

function sumIntField(groups: HardwareGroup[], pick: (g: HardwareGroup) => number | null | undefined): number | null {
  if (!groups.length) return null
  let total = 0
  for (const g of groups) {
    const v = pick(g)
    if (v == null) return null
    total += v * g.quantity
  }
  return total
}

function opticFieldSummary(optics: HardwareGroup[], field: "speed_mbps" | "connector" | "protocol") {
  const values = optics
    .map((g) => g.spec[field])
    .filter((v): v is string | number => v != null && v !== "")
  return (
    [...new Set(values)].map((v) => (field === "speed_mbps" ? v + " Mbps" : String(v))).join(" / ") ||
    "未登记"
  )
}

export function buildHardwareSubsystems(device: Device): HardwareSubsystemCard[] {
  const category = device.category
  if (category === "storage") {
    const disks = components(device, "disk")
    const controllers = components(device, "controller")
    const hostCards = components(device, "hba", "nic")
    const psus = components(device, "power_supply")
    const fans = components(device, "fan")
    const optics = components(device, "optical_module")
    const others = components(device, "other")
    const diskQty = totalCount(disks)
    const rawCap = factText(device, "disk_raw_bytes") ?? capacity(disks)
    const ctrlQty = totalCount(controllers)
    const cacheCap = factText(device, "controller_cache_bytes")
    const cardQty = totalCount(hostCards)
    const cardPorts = sumIntField(hostCards, (g) => g.spec.port_count)
    const psuQty = totalCount(psus)
    const fanQty = totalCount(fans)
    const opticQty = totalCount(optics)
    const storagePowerSublineParts = [`配置版本 v${device.configuration_version}`]
    if ((psuQty || fanQty) && opticQty > 0) {
      storagePowerSublineParts.push(`含光模块 ×${opticQty}`)
    }
    if (device.physical_spec?.rated_power_w) {
      storagePowerSublineParts.push(`额定 ${device.physical_spec.rated_power_w} W`)
    }

    return [
      {
        id: "storage-disks",
        title: "在位磁盘与原始容量",
        headline: diskQty > 0 ? `${rawCap === "未登记完整" ? "容量待补齐" : rawCap} · ${diskQty} 块` : "未登记",
        subline: diskQty > 0 && rawCap === "未登记完整" ? "部分硬盘缺少单盘容量参数" : undefined,
        icon: "disk",
        tone: "success",
        items: disks,
        emptyText: "尚未登记在位磁盘",
      },
      {
        id: "storage-controllers",
        title: "阵列控制器与缓存",
        headline: ctrlQty > 0 ? `${ctrlQty} 控${cacheCap ? ` · 缓存 ${cacheCap}` : ""}` : "未登记",
        subline: ctrlQty > 0 && !cacheCap ? "控制器缓存规格未登记完整" : undefined,
        icon: "controller",
        tone: "primary",
        items: controllers,
        emptyText: "尚未登记阵列控制器",
      },
      {
        id: "storage-host-io",
        title: "前端主机接口卡 (HBA / NIC)",
        headline: cardQty > 0 ? `${cardQty} 张${cardPorts != null ? ` · ${cardPorts} 口` : ""}` : "未登记",
        icon: "hba",
        tone: "violet",
        items: hostCards,
        emptyText: "尚未登记前端接口卡",
      },
      {
        id: "storage-power",
        title: "电源与散热 / 其他",
        headline:
          psuQty || fanQty
            ? `电源 ×${psuQty} · 风扇 ×${fanQty}`
            : opticQty > 0
              ? `光模块 ×${opticQty}`
              : others.length
                ? `${totalCount(others)} 件其他组件`
                : "未登记",
        subline: storagePowerSublineParts.join(" · "),
        icon: "power",
        tone: "info",
        items: [...psus, ...fans, ...optics, ...others],
        emptyText: "尚未登记电源与风扇组件",
      },
    ]
  }

  if (category === "fc_switch") {
    const optics = components(device, "optical_module")
    const psus = components(device, "power_supply")
    const fans = components(device, "fan")
    const others = components(device, "other")
    const opticQty = totalCount(optics)
    const speeds = opticFieldSummary(optics, "speed_mbps")
    const connectors = opticFieldSummary(optics, "connector")
    const protocols = opticFieldSummary(optics, "protocol")
    const psuQty = totalCount(psus)
    const fanQty = totalCount(fans)

    return [
      {
        id: "fc-optics",
        title: "在位光模块",
        headline: opticQty > 0 ? `${opticQty} 个${speeds !== "未登记" ? ` · ${speeds}` : ""}` : "未登记",
        icon: "optical",
        tone: "primary",
        items: optics,
        emptyText: "尚未登记在位光模块",
      },
      {
        id: "fc-interface",
        title: "光接口与协议规格",
        headline: connectors !== "未登记" ? `${connectors}${protocols !== "未登记" ? ` · ${protocols}` : ""}` : protocols,
        subline: speeds !== "未登记" ? `标称速率：${speeds}` : undefined,
        icon: "nic",
        tone: "violet",
        items: [],
        specChips: [
          ["模块标称速率", speeds],
          ["光接口类型", connectors],
          ["模块协议", protocols],
        ],
      },
      {
        id: "fc-psu",
        title: "在位电源模块",
        headline: psuQty > 0 ? `${psuQty} 个` : "未登记",
        subline: device.physical_spec?.rated_power_w
          ? `整机额定功耗 ${device.physical_spec.rated_power_w} W`
          : undefined,
        icon: "power",
        tone: "info",
        items: psus,
        emptyText: "尚未登记在位电源",
      },
      {
        id: "fc-cooling",
        title: "散热风扇与其他组件",
        headline: fanQty > 0 ? `${fanQty} 个风扇` : others.length ? `${totalCount(others)} 件` : "未登记",
        icon: "controller",
        tone: "success",
        items: [...fans, ...others],
        emptyText: "尚未登记散热风扇",
      },
    ]
  }

  // Server (default)
  const cpus = components(device, "cpu")
  const mems = components(device, "memory")
  const disks = components(device, "disk")
  const controllers = components(device, "controller")
  const nics = components(device, "nic")
  const hbas = components(device, "hba")
  const psus = components(device, "power_supply")
  const fans = components(device, "fan")
  const optics = components(device, "optical_module")
  const others = components(device, "other")

  const cpuQty = totalCount(cpus)
  const cores = sumIntField(cpus, (g) => g.spec.cores)
  const threads = sumIntField(cpus, (g) => g.spec.threads)
  const cpuCoresText = factText(device, "cpu_cores") ?? (cores != null ? `${cores} 核` : null)
  const cpuThreadsText = factText(device, "cpu_threads") ?? (threads != null ? `${threads} 线程` : null)

  const memQty = totalCount(mems)
  const memCap = capacity(mems)

  const diskQty = totalCount(disks)
  const diskCap = capacity(disks)
  const ctrlQty = totalCount(controllers)

  const nicQty = totalCount(nics)
  const nicPorts = sumIntField(nics, (g) => g.spec.port_count)

  const hbaQty = totalCount(hbas)
  const hbaPorts = sumIntField(hbas, (g) => g.spec.port_count)

  const psuQty = totalCount(psus)
  const fanQty = totalCount(fans)
  const opticQty = totalCount(optics)
  const serverPowerSublineParts: string[] = []
  if ((psuQty || fanQty) && opticQty > 0) {
    serverPowerSublineParts.push(`含光模块 ×${opticQty}`)
  }
  if (device.physical_spec?.rated_power_w) {
    serverPowerSublineParts.push(`额定 ${device.physical_spec.rated_power_w} W`)
  }

  return [
    {
      id: "server-cpu",
      title: "处理器 (CPU)",
      headline:
        cpuQty > 0
          ? `${cpuQty} 颗${cpuCoresText ? ` · ${cpuCoresText}` : ""}${cpuThreadsText ? ` / ${cpuThreadsText}` : ""}`
          : "未登记",
      icon: "cpu",
      tone: "primary",
      items: cpus,
      emptyText: "尚未登记处理器",
    },
    {
      id: "server-memory",
      title: "装机内存 (Memory)",
      headline:
        memQty > 0
          ? `${memCap !== "未登记完整" ? memCap : "容量待补齐"} · ${memQty} 根`
          : "未登记",
      icon: "memory",
      tone: "info",
      items: mems,
      emptyText: "尚未登记内存条",
    },
    {
      id: "server-storage",
      title: "本地磁盘与阵列卡",
      headline:
        diskQty > 0
          ? `${diskQty} 块${diskCap !== "未登记完整" ? ` · 原始 ${diskCap}` : ""}`
          : ctrlQty > 0
            ? `阵列卡 ×${ctrlQty}`
            : "未登记",
      subline: diskQty > 0 && ctrlQty > 0 ? `含控制器 / 阵列卡 ×${ctrlQty}` : undefined,
      icon: "disk",
      tone: "success",
      items: [...disks, ...controllers],
      emptyText: "尚未登记硬盘或阵列卡",
    },
    {
      id: "server-nic",
      title: "网络适配器 (NIC)",
      headline:
        nicQty > 0
          ? `${nicQty} 张${nicPorts != null ? ` · ${nicPorts} 个物理口` : ""}`
          : "未登记",
      icon: "nic",
      tone: "violet",
      items: nics,
      emptyText: "尚未登记网卡",
    },
    {
      id: "server-hba",
      title: "光纤通道卡 (HBA)",
      headline:
        hbaQty > 0
          ? `${hbaQty} 张${hbaPorts != null ? ` · ${hbaPorts} 个物理口` : ""}`
          : "未登记",
      icon: "hba",
      tone: "warning",
      items: hbas,
      emptyText: "尚未登记 HBA 卡",
    },
    {
      id: "server-power",
      title: "电源与散热 / 其他",
      headline:
        psuQty || fanQty
          ? `电源 ×${psuQty} · 风扇 ×${fanQty}`
          : opticQty > 0
            ? `光模块 ×${opticQty}`
            : others.length
              ? `${totalCount(others)} 件其他组件`
              : "未登记",
      subline: serverPowerSublineParts.length ? serverPowerSublineParts.join(" · ") : undefined,
      icon: "power",
      tone: "default",
      items: [...psus, ...fans, ...optics, ...others],
      emptyText: "尚未登记电源或风扇",
    },
  ]
}

export type HealthKind = EquipmentObservation["health"]

export const healthMeta: Record<
  HealthKind,
  { label: string; dotClass: string; badgeClass: string; stroke: string }
> = {
  healthy: {
    label: "正常",
    dotClass: "bg-emerald-500",
    badgeClass:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    stroke: "#10b981",
  },
  degraded: {
    label: "降级",
    dotClass: "bg-amber-500",
    badgeClass: "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300",
    stroke: "#f59e0b",
  },
  critical: {
    label: "严重故障",
    dotClass: "bg-destructive",
    badgeClass: "border-destructive/30 bg-destructive/10 text-destructive",
    stroke: "#ef4444",
  },
  offline: {
    label: "离线",
    dotClass: "bg-destructive",
    badgeClass: "border-destructive/30 bg-destructive/10 text-destructive",
    stroke: "#ef4444",
  },
  unknown: {
    label: "未知",
    dotClass: "bg-muted-foreground",
    badgeClass: "border-border bg-muted text-muted-foreground",
    stroke: "#94a3b8",
  },
}

export const alertSeverityMeta: Record<
  EquipmentObservationAlert["level"],
  { label: string; stripeClass: string; badgeClass: string; priority: number }
> = {
  critical: {
    label: "严重",
    stripeClass: "bg-destructive",
    badgeClass: "border-destructive/30 bg-destructive/10 text-destructive",
    priority: 0,
  },
  warning: {
    label: "警告",
    stripeClass: "bg-amber-500",
    badgeClass: "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300",
    priority: 1,
  },
  info: {
    label: "提示",
    stripeClass: "bg-sky-500",
    badgeClass: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
    priority: 2,
  },
}

export const alertStatusMeta: Record<
  EquipmentAlertStatus,
  { label: string; badgeClass: string }
> = {
  open: {
    label: "待处理",
    badgeClass: "border-destructive/30 bg-destructive/10 text-destructive",
  },
  acknowledged: {
    label: "已确认",
    badgeClass: "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300",
  },
  in_progress: {
    label: "处理中",
    badgeClass: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  },
  resolved: {
    label: "已解决",
    badgeClass:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  suppressed: {
    label: "已静默",
    badgeClass: "border-border bg-muted text-muted-foreground",
  },
}

export function isAlertHandled(status?: EquipmentAlertStatus) {
  return status === "resolved" || status === "suppressed"
}

export function computeAlertStats(device: Device) {
  const alerts = device.observation?.alerts ?? []
  const history = device.alert_history ?? []
  const sorted = alerts
    .slice()
    .sort((a, b) => alertSeverityMeta[a.level].priority - alertSeverityMeta[b.level].priority)
  const unhandledActive = sorted.filter((a) => !isAlertHandled(a.handling?.status)).length
  const unhandledManual = history.filter((h) => !isAlertHandled(h.status)).length
  const critical = sorted.filter((a) => a.level === "critical").length
  const warning = sorted.filter((a) => a.level === "warning").length
  const info = sorted.filter((a) => a.level === "info").length
  return {
    alerts: sorted,
    history,
    activeCount: sorted.length,
    unhandledCount: unhandledActive + unhandledManual,
    critical,
    warning,
    info,
  }
}

export function specCompleteness(device: Device, profile: EquipmentProfile) {
  const seen = new Set<string>()
  const combined: [string, string | number][] = []
  const omitOptionalHba =
    profile.category === "server" && components(device, "hba").length === 0
  const isOptionalHba = (label: string) =>
    omitOptionalHba && (label === "HBA 卡" || label === "HBA 物理端口")

  for (const [label, value] of profile.metrics(device)) {
    if (!seen.has(label) && !isOptionalHba(label)) {
      seen.add(label)
      combined.push([label, value])
    }
  }
  for (const fact of device.equipment?.facts ?? []) {
    if (!seen.has(fact.label) && !isOptionalHba(fact.label)) {
      seen.add(fact.label)
      combined.push([fact.label, formatEquipmentValue(fact.value, fact.unit)])
    }
  }
  const missing = combined
    .filter(([, value]) => String(value).includes("未登记"))
    .map(([label]) => label)
  const total = combined.length
  const complete = Math.max(0, total - missing.length)
  const percent = total > 0 ? Math.round((complete / total) * 100) : 100
  return { combined, complete, total, missing, percent }
}
