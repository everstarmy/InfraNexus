import { useMemo } from "react"
import { useQueries, useQuery } from "@tanstack/react-query"
import { Badge } from "@/components/ui/badge"
import { queryKeys } from "@/lib/query-keys"
import {
  receivingMetadataService,
  type AssetSpec,
  type SpecSchemaFieldDTO,
} from "@/services/receiving-metadata"
import { companiesService } from "@/services/vendor-management"

export function useReceivingMetadata(enabled = true) {
  return useQuery({
    queryKey: queryKeys.receivingMetadata,
    queryFn: ({ signal }) => receivingMetadataService.get(signal),
    enabled,
    staleTime: 5 * 60 * 1000,
  })
}

export function useCompanyName(companyId?: string | null, enabled = true) {
  return useQuery({
    queryKey: queryKeys.company(companyId ?? ""),
    queryFn: ({ signal }) => companiesService.get(companyId!, signal),
    enabled: enabled && Boolean(companyId),
    staleTime: 60 * 1000,
    retry: false,
  })
}

export function useCompanyNameDirectory(
  companyIds: ReadonlyArray<string | null | undefined>,
  enabled = true,
) {
  const key = Array.from(
    new Set(companyIds.filter((id): id is string => Boolean(id && id.trim()))),
  )
    .sort()
    .join(",")
  const stableIds = useMemo(() => (key ? key.split(",") : []), [key])

  return useQueries({
    queries: stableIds.map((id) => ({
      queryKey: queryKeys.company(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => companiesService.get(id, signal),
      enabled,
      staleTime: 60 * 1000,
      retry: false,
    })),
    combine: (results) => {
      const names = new Map<string, string>()
      const pendingIds = new Set<string>()
      stableIds.forEach((id, index) => {
        const result = results[index]
        const name = result?.data?.data.name
        if (name) {
          names.set(id, name)
        } else if (enabled && result?.isPending) {
          pendingIds.add(id)
        }
      })
      return { names, pendingIds }
    },
  })
}

export function CompanyNameCell({
  id,
  names,
  pendingIds,
}: {
  id?: string | null
  names: Map<string, string>
  pendingIds: Set<string>
}) {
  if (!id) {
    return <span className="text-xs text-muted-foreground">—</span>
  }
  const name = names.get(id)
  if (name) {
    return <span className="text-xs">{name}</span>
  }
  if (pendingIds.has(id)) {
    return (
      <span
        aria-label="加载中"
        className="inline-block h-3.5 w-24 animate-pulse rounded bg-muted align-middle"
      />
    )
  }
  return (
    <span title={id} className="text-xs text-muted-foreground">
      未知企业
    </span>
  )
}

export function useCompanyNames(companyIds: ReadonlyArray<string | null | undefined>, enabled = true) {
  const key = Array.from(
    new Set(companyIds.filter((id): id is string => Boolean(id && id.trim()))),
  )
    .sort()
    .join(",")
  const stableIds = useMemo(() => (key ? key.split(",") : []), [key])

  return useQueries({
    queries: stableIds.map((id) => ({
      queryKey: queryKeys.company(id),
      queryFn: ({ signal }: { signal: AbortSignal }) => companiesService.get(id, signal),
      enabled,
      staleTime: 60 * 1000,
      retry: false,
    })),
    combine: (results) => {
      const map = new Map<string, string>()
      stableIds.forEach((id, index) => {
        const name = results[index]?.data?.data.name
        if (name) {
          map.set(id, name)
        }
      })
      return map
    },
  })
}

export function hasAllowedAction(
  allowedActions: string[] | undefined,
  action: string,
  hasPermission: boolean,
): boolean {
  return hasPermission && Boolean(allowedActions?.includes(action))
}

export const COMPONENT_KIND_LABELS: Record<string, string> = {
  cpu: "处理器 (CPU)",
  memory: "内存 (Memory)",
  disk: "硬盘 (Disk)",
  nic: "网卡 (NIC)",
  hba: "HBA 卡",
  power_supply: "电源 (PSU)",
  fan: "风扇 (Fan)",
  controller: "控制器 / 阵列卡",
  optical_module: "光模块",
  other: "其他组件",
}

export const DEVICE_CATEGORY_LABELS: Record<string, string> = {
  server: "服务器",
  storage: "存储设备",
  fc_switch: "光纤交换机 (FC)",
  network_switch: "网络交换机",
  other: "其他设备",
}

export const MOUNTING_TYPE_LABELS: Record<string, string> = {
  rack: "机架式 (Rack)",
  blade: "刀片式 (Blade)",
  standalone: "独立式 (Standalone)",
}

export const SPEC_FIELD_LABELS: Record<string, string> = {
  schema_version: "规范版本",
  capacity_bytes: "容量 (GB)",
  memory_generation: "内存代数",
  speed_mt_s: "速率 (MT/s)",
  ecc: "ECC 校验",
  interface: "接口类型",
  media_type: "介质类型",
  form_factor: "物理规格 / 尺寸",
  socket: "插槽接口 (Socket)",
  cores: "核心数",
  threads: "线程数",
  base_frequency_mhz: "基础频率 (MHz)",
  protocol: "协议",
  port_count: "端口数量",
  speed_mbps: "速率 (Mbps)",
  rated_power_w: "额定功率 (W)",
  input_type: "输入类型",
  cache_bytes: "缓存容量 (GB)",
  has_nonvolatile_cache: "掉电保护缓存",
  connector: "接口连接器",
  wavelength_nm: "波长 (nm)",
  width_mm: "宽度 (mm)",
  depth_mm: "深度 (mm)",
  weight_kg: "重量 (kg)",
  description: "补充规格说明",
}

export function labelComponentKind(kind?: string): string {
  if (!kind) return "—"
  return COMPONENT_KIND_LABELS[kind] ?? kind
}

export function labelDeviceCategory(category?: string): string {
  if (!category) return "—"
  return DEVICE_CATEGORY_LABELS[category] ?? category
}

export function labelSpecField(field: SpecSchemaFieldDTO): string {
  const base = SPEC_FIELD_LABELS[field.name] ?? field.name
  if (field.unit === "bytes") return base
  return field.unit && !base.includes(field.unit) ? `${base} (${field.unit})` : base
}

export function formatBytes(bytes?: number | null): string {
  if (bytes === undefined || bytes === null || !Number.isFinite(bytes)) return "—"
  if (bytes === 0) return "0 B"
  const units = ["B", "KB", "MB", "GB", "TB", "PB"]
  let value = bytes
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx++
  }
  const formatted = Number.isInteger(value) ? String(value) : value.toFixed(2)
  return `${formatted} ${units[idx]} (${bytes.toLocaleString("zh-CN")} B)`
}

export function formatOpticalSpeed(mbps: number): string {
  return `${mbps / 1000} Gbps`
}

function formatSpeedMbps(mbps: number): string {
  if (mbps >= 1000 && mbps % 1000 === 0) {
    return `${mbps / 1000} Gbps`
  }
  return `${mbps} Mbps`
}

export function getSpecHighlightTokens(spec?: AssetSpec | null, kind?: string): string[] {
  if (!spec) return []
  const parts: string[] = []
  if (spec.memory_generation) parts.push(spec.memory_generation)
  if (typeof spec.capacity_bytes === "number") parts.push(formatBytes(spec.capacity_bytes).split(" (")[0])
  if (typeof spec.speed_mt_s === "number") parts.push(`${spec.speed_mt_s} MT/s`)
  if (spec.ecc === true) parts.push("ECC")
  if (spec.media_type) parts.push(spec.media_type)
  if (spec.interface) parts.push(spec.interface)
  if (spec.form_factor) parts.push(spec.form_factor)
  if (typeof spec.cores === "number") parts.push(`${spec.cores}C`)
  if (typeof spec.threads === "number") parts.push(`${spec.threads}T`)
  if (typeof spec.base_frequency_mhz === "number") parts.push(`${spec.base_frequency_mhz} MHz`)
  if (spec.socket) parts.push(spec.socket)
  if (spec.protocol) parts.push(spec.protocol)
  if (spec.connector) parts.push(spec.connector)
  if (typeof spec.wavelength_nm === "number") parts.push(`${spec.wavelength_nm} nm`)
  if (typeof spec.port_count === "number") parts.push(`${spec.port_count} 口`)
  if (typeof spec.speed_mbps === "number") {
    parts.push(kind === "optical_module" ? formatOpticalSpeed(spec.speed_mbps) : formatSpeedMbps(spec.speed_mbps))
  }
  if (typeof spec.rated_power_w === "number") parts.push(`${spec.rated_power_w} W`)
  if (spec.input_type) parts.push(spec.input_type)
  if (typeof spec.cache_bytes === "number" && spec.cache_bytes > 0) {
    parts.push(`缓存 ${formatBytes(spec.cache_bytes).split(" (")[0]}`)
  }
  if (spec.has_nonvolatile_cache === true) parts.push("掉电保护")
  if (parts.length === 0 && spec.description) parts.push(spec.description)
  return parts
}

export function formatSpecSummary(spec?: AssetSpec | null): string {
  if (!spec) return "—"
  const parts = getSpecHighlightTokens(spec)
  if (parts.length > 0) return parts.join(" · ")
  return "标准规格"
}

export const STATE_BADGE_MAP: Record<
  string,
  { label: string; variant: "default" | "secondary" | "outline" | "destructive" }
> = {
  // Model status
  "1": { label: "启用", variant: "default" },
  "2": { label: "停用", variant: "secondary" },
  // Revision state
  draft: { label: "草稿", variant: "outline" },
  published: { label: "已发布", variant: "default" },
  // Arrival order states
  open: { label: "收货中", variant: "default" },
  completed: { label: "已完成", variant: "secondary" },
  closed: { label: "已关闭", variant: "secondary" },
  canceled: { label: "已取消", variant: "destructive" },
  // Inspection result
  pending: { label: "待检", variant: "outline" },
  pass: { label: "通过", variant: "default" },
  reject: { label: "拒收", variant: "destructive" },
  // Compatibility
  confirmed: { label: "已确认兼容", variant: "default" },
  incompatible: { label: "不兼容", variant: "destructive" },
  // Placement
  installed: { label: "已安装", variant: "default" },
  vendor: { label: "已交厂商", variant: "secondary" },
  quarantined: { label: "隔离留存", variant: "outline" },
  disposed: { label: "已报废", variant: "outline" },
  stored: { label: "库房暂存", variant: "secondary" },
  // Lifecycle / quality
  receiving: { label: "入库/待上架", variant: "secondary" },
  in_stock: { label: "在库", variant: "secondary" },
  pre_mount: { label: "预上架", variant: "outline" },
  in_service: { label: "服役中", variant: "default" },
  usable: { label: "可用", variant: "secondary" },
  healthy: { label: "正常", variant: "default" },
  degraded: { label: "降级", variant: "outline" },
  faulty: { label: "故障", variant: "destructive" },
  good: { label: "良品", variant: "default" },
  defective: { label: "故障", variant: "destructive" },
  // Diff change
  added: { label: "新增", variant: "default" },
  removed: { label: "移除", variant: "destructive" },
  moved: { label: "槽位变更", variant: "secondary" },
  unchanged: { label: "一致", variant: "outline" },
}

export function AssetStatusBadge({ state, customLabel }: { state: string | number; customLabel?: string }) {
  const key = String(state)
  const meta = STATE_BADGE_MAP[key] ?? { label: key || "—", variant: "outline" as const }
  return (
    <Badge variant={meta.variant} className="font-normal whitespace-nowrap">
      {customLabel ?? meta.label}
    </Badge>
  )
}
