import { useState } from "react"
import { Check, Copy, Cpu, MapPin, Server } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { hardwareSummary } from "@/pages/assets/hardware-summary"
import type { HardwareGroup } from "@/services/assets"
import {
  mountRoles,
  type MountDeviceOption,
  type WorkDeviceIP,
} from "@/services/work-orders"
import { mountUnitRange } from "./mount-planning"

export interface DeviceIdentityLike {
  manufacturer_name?: string
  model_name?: string
  configuration_name?: string
  serial_number?: string
  asset_code?: string
  height_u?: number
  hardware?: HardwareGroup[]
}

export function formatDeviceModel(dev?: DeviceIdentityLike | null): string {
  if (!dev) return "未知型号"
  const brand = dev.manufacturer_name?.trim()
  const model = dev.model_name?.trim()
  if (brand && model) {
    return model.toLowerCase().startsWith(brand.toLowerCase()) ? model : `${brand} ${model}`
  }
  return model || brand || "未知型号"
}

export function formatDeviceHeadline(
  dev?: DeviceIdentityLike | null,
  fallback = "未识别设备",
): string {
  if (!dev) return fallback
  const model = formatDeviceModel(dev)
  const sn = dev.serial_number?.trim()
  if (dev.model_name?.trim() && sn) {
    return `${model} · SN: ${sn}`
  }
  if (sn) {
    return `SN: ${sn}`
  }
  if (dev.model_name?.trim()) {
    return model
  }
  return dev.asset_code?.trim() || fallback
}

export function formatLifecycleState(state?: string): string {
  switch (state) {
    case "in_stock":
      return "在库待装"
    case "in_service":
    case "mounted":
      return "在服运行"
    case "retired":
      return "已退网"
    default:
      return state || "未知状态"
  }
}

export function formatDeviceCurrentLocation(
  dev?: Pick<
    MountDeviceOption,
    "rack_path" | "rack_name" | "start_unit" | "height_u" | "custody_path" | "warehouse_name"
  > | null,
): string {
  if (!dev) return "未定位"
  const rack = dev.rack_path || dev.rack_name
  if (rack) {
    return dev.start_unit && dev.start_unit > 0
      ? `${rack} · ${mountUnitRange(dev.start_unit, dev.height_u || 1)}`
      : rack
  }
  return dev.custody_path || dev.warehouse_name || "库房待定位"
}

const uuidPrefixPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-/i

export function formatDestinationLabel(
  dest?: { warehouse_id?: string; bin_id?: string | null } | null,
  warehouseContext?: Record<string, string>,
  binContext?: Record<string, string>,
): string {
  if (!dest?.warehouse_id) return ""
  if (dest.bin_id && binContext?.[dest.bin_id]) {
    return binContext[dest.bin_id]
  }
  const whName = warehouseContext?.[dest.warehouse_id]
  if (whName) return whName
  if (uuidPrefixPattern.test(dest.warehouse_id)) {
    return "指定回库库房"
  }
  return dest.warehouse_id
}

export function SerialNumberBadge({
  serial,
  copyable = false,
  className,
}: {
  serial?: string | null
  copyable?: boolean
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  const value = serial?.trim()
  if (!value) return null

  if (!copyable) {
    return (
      <Badge
        variant="outline"
        className={cn(
          "rounded-md bg-muted/50 font-mono text-xs font-medium tracking-tight text-foreground",
          className,
        )}
      >
        SN: {value}
      </Badge>
    )
  }

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              if (navigator.clipboard?.writeText) {
                void navigator.clipboard.writeText(value)
              }
              setCopied(true)
              window.setTimeout(() => setCopied(false), 1500)
            }}
            className={cn(
              "inline-flex h-5 max-w-full items-center gap-1 rounded-md border border-border bg-muted/50 px-1.5 font-mono text-xs font-medium tracking-tight text-foreground transition-colors hover:border-primary/40 hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
              className,
            )}
          />
        }
      >
        <span className="truncate">SN: {value}</span>
        {copied ? (
          <Check className="size-3 shrink-0 text-success" />
        ) : (
          <Copy className="size-3 shrink-0 text-muted-foreground" />
        )}
      </TooltipTrigger>
      <TooltipContent>{copied ? "已复制序列号" : "点击复制序列号 (SN)"}</TooltipContent>
    </Tooltip>
  )
}

export function DeviceNameplate({
  dev,
  fallbackTitle,
  copyableSn = false,
  showHardware = true,
  showLocation = false,
  showIps = false,
  compact = false,
  extraBadges,
}: {
  dev?: MountDeviceOption | null
  fallbackTitle?: string
  copyableSn?: boolean
  showHardware?: boolean
  showLocation?: boolean
  showIps?: boolean
  compact?: boolean
  extraBadges?: React.ReactNode
}) {
  if (!dev) {
    return (
      <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
        <Server className="size-4 text-muted-foreground" />
        <span>{fallbackTitle || "未识别设备"}</span>
      </div>
    )
  }

  const hwText =
    showHardware && dev.hardware && dev.hardware.length > 0
      ? hardwareSummary(dev.hardware)
      : dev.configuration_name || ""

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          className={cn(
            "inline-flex items-center gap-1.5 font-semibold tracking-tight text-foreground",
            compact ? "text-xs" : "text-sm",
          )}
        >
          <Server className="size-3.5 shrink-0 text-primary" />
          <span className="break-all">{formatDeviceModel(dev)}</span>
        </span>
        {dev.height_u > 0 && (
          <Badge variant="outline" className="font-mono">
            {dev.height_u}U
          </Badge>
        )}
        <SerialNumberBadge serial={dev.serial_number} copyable={copyableSn} />
        {dev.security_zone_name && (
          <Badge variant="secondary">{dev.security_zone_name}</Badge>
        )}
        {extraBadges}
      </div>

      {hwText && (
        <div
          title={hwText}
          className="flex items-start gap-1.5 text-xs text-muted-foreground"
        >
          <Cpu className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/75" />
          <span className="line-clamp-2 break-words whitespace-normal leading-relaxed">
            {hwText}
          </span>
        </div>
      )}

      {(showLocation || (showIps && (dev.allocated_ips?.length ?? 0) > 0)) && (
        <div className="flex min-w-0 flex-col gap-1.5 text-xs text-muted-foreground">
          {showLocation && (
            <div className="flex min-w-0 items-start gap-1.5">
              <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/75" />
              <span className="min-w-0 break-words leading-relaxed">
                当前位置：{formatDeviceCurrentLocation(dev)}
              </span>
            </div>
          )}
          {showIps && (dev.allocated_ips?.length ?? 0) > 0 && (
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <span className="shrink-0">在用 IP：</span>
              {dev.allocated_ips!.map((ip: WorkDeviceIP) => (
                <Badge
                  key={ip.address_id}
                  variant="outline"
                  className="h-auto max-w-full shrink whitespace-normal break-all py-0.5 text-left font-mono leading-snug"
                >
                  {ip.address} ({mountRoles[ip.role] || ip.role}
                  {ip.port ? ` · ${ip.port}` : ""})
                </Badge>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
