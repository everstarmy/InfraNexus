import { ArrowLeft, ArrowUpRight, MapPin, Radio, Wrench } from "lucide-react"
import { Link } from "react-router-dom"
import { AssetStatusBadge } from "@/components/receiving/receiving-meta"
import { Button } from "@/components/ui/button"
import { formatDateTime } from "@/lib/format"
import { buildInitialWorkOrderTasks } from "@/pages/assets/server-work-actions"
import { mountUnitRange } from "@/pages/work-orders/mount-planning"
import { useAuth } from "@/stores/auth-context"
import { healthMeta, type Device, type EquipmentProfile } from "./equipment-data"
import "./equipment.css"

export function EquipmentHeader({
  profile,
  device,
  search,
}: {
  profile: EquipmentProfile
  device: Device
  search: string
}) {
  const Icon = profile.icon
  const { can } = useAuth()
  const health = device.observation?.health ?? "unknown"
  const healthInfo = healthMeta[health]
  const canWorkOrder =
    can("work-orders:plan") &&
    can("work-orders:change") &&
    ["in_stock", "in_service"].includes(device.lifecycle_state)

  return (
    <header className="equipment-hero w-full min-w-0" data-category={profile.category}>
      <div className="equipment-hero-hairline" aria-hidden="true" />
      <div className="space-y-3 p-3.5 sm:px-5 sm:py-4">
        {/* Top Navigation & Status Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to={profile.path + search}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border/80 bg-background/80 px-2.5 py-1 text-xs font-medium text-foreground transition hover:bg-muted"
            >
              <ArrowLeft size={13} />
              返回{profile.title}
            </Link>
            <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-muted/50 px-2.5 py-0.5 text-xs text-muted-foreground">
              <Icon size={12} className="text-primary" />
              {profile.title}
            </span>
            <AssetStatusBadge state={device.lifecycle_state} />
            <span
              className={
                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium " +
                healthInfo.badgeClass
              }
            >
              <span
                aria-hidden="true"
                className={"size-1.5 rounded-full " + healthInfo.dotClass}
              />
              {device.observation ? "运行：" + healthInfo.label : "快照待采集"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canWorkOrder && (
              <Button
                size="xs"
                variant="outline"
                nativeButton={false}
                render={
                  <Link
                    to="/work-orders/new?task_type=device.configuration"
                    state={{
                      ...buildInitialWorkOrderTasks([device], "device.configuration"),
                      repairDevice: device.id,
                      returnTo: profile.path + "/" + device.id + search,
                    }}
                  />
                }
              >
                <Wrench size={13} />
                发起配置调整工单
              </Button>
            )}
            <Button
              size="xs"
              variant="outline"
              nativeButton={false}
              render={
                <Link
                  to={"/assets/devices/" + device.id}
                  state={{ deviceAssetList: profile.path + search }}
                />
              }
            >
              资产档案与业务记录
              <ArrowUpRight size={13} />
            </Button>
          </div>
        </div>

        {/* Compact Identity & Provenance Row */}
        <div className="flex min-w-0 items-start gap-3">
          <div className="hidden size-10 shrink-0 items-center justify-center rounded-xl border border-border/80 bg-primary/10 text-primary shadow-2xs sm:flex">
            <Icon className="size-5" />
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <h1 className="text-lg font-semibold tracking-tight text-foreground wrap-anywhere md:text-xl">
              {device.model_name || device.asset_code}
            </h1>
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {device.manufacturer_name && (
                <span className="font-medium text-foreground">{device.manufacturer_name}</span>
              )}
              <span className="rounded-md border border-border/70 bg-muted/50 px-2 py-0.5 font-mono text-[11px] text-foreground">
                SN · {device.serial_number || "未登记"}
              </span>
              <span className="rounded-md border border-border/70 bg-muted/50 px-2 py-0.5 font-mono text-[11px]">
                资产编码 · {device.asset_code}
              </span>
              <span className="rounded-md border border-border/70 bg-muted/50 px-2 py-0.5 font-mono text-[11px]">
                v{device.configuration_version}
              </span>
              {device.observation?.firmware && (
                <span className="rounded-md border border-border/70 bg-muted/50 px-2 py-0.5 font-mono text-[11px]">
                  FW · {device.observation.firmware}
                </span>
              )}
              {(device.location_path || device.current_start_unit) && (
                <span className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-background/80 px-2 py-0.5 text-[11px]">
                  <MapPin size={12} className="shrink-0 text-primary" />
                  <span className="text-foreground">{device.location_path || "位置未登记"}</span>
                  {device.current_start_unit && (
                    <span className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-foreground">
                      {mountUnitRange(device.current_start_unit, device.mounted_height_u || 1)}
                    </span>
                  )}
                </span>
              )}
              {device.management_ips?.map((ip) => (
                <span
                  key={ip.role + ip.address}
                  className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-background/80 px-2 py-0.5 font-mono text-[11px] text-foreground"
                >
                  <span className="font-sans text-muted-foreground">
                    {ip.role === "primary_management" ? "主管理" : "备管理"}
                  </span>
                  {ip.address}
                </span>
              ))}
              <span className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-background/80 px-2 py-0.5 text-[11px]">
                <Radio size={11} className="text-primary" />
                {device.observation
                  ? `${device.observation.source} · ${formatDateTime(device.observation.observed_at)}`
                  : `待接入 · ${device.monitoring?.planned_source || "自动化采集"}`}
              </span>
            </div>
          </div>
        </div>
      </div>
    </header>
  )
}
