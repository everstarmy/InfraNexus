import { useQuery } from "@tanstack/react-query"
import { ArrowUpRight } from "lucide-react"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { queryKeys } from "@/lib/query-keys"
import { equipmentDetailPath } from "@/routing/device-asset-views"
import { assetsService, type AssetDeviceDTO, type AssetPartDetailDTO } from "@/services/assets"
import { useAuth } from "@/stores/auth-context"
import { AssetStatusBadge } from "./receiving-meta"

export function TraceLink({ to, children }: { to: string; children: React.ReactNode }) {
  return (
    <Link
      to={to}
      className="inline-flex min-h-8 items-center gap-1 rounded-lg border bg-background px-2.5 py-1.5 text-xs font-medium hover:border-primary hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
      <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
    </Link>
  )
}

export function SourceLinks({ device }: { device: AssetDeviceDTO }) {
  const { can } = useAuth()
  return (
    <>
      {device.purchase_batch_id && can("arrival-orders:read") && (
        <TraceLink to={`/arrival-orders/${device.purchase_batch_id}`}>采购订单</TraceLink>
      )}
      {device.receipt_id && can("receipts:read") && (
        <TraceLink to={`/receipts/${device.receipt_id}`}>到货验收</TraceLink>
      )}
    </>
  )
}

export function DeviceTraceLinks({ device }: { device: AssetDeviceDTO }) {
  const { can } = useAuth()
  const path = equipmentDetailPath(device.category, device.id)
  return (
    <div className="flex flex-wrap gap-2">
      {path && <TraceLink to={path}>设备工作台</TraceLink>}
      <TraceLink to={`/assets/devices/${device.id}`}>资产档案</TraceLink>
      <SourceLinks device={device} />
      {can("assets:components:read") && (
        <TraceLink to={`/assets/components?current_device_id=${device.id}`}>在位组件</TraceLink>
      )}
      {path && <TraceLink to={path + "#changes"}>硬件变动</TraceLink>}
      {path && <TraceLink to={path + "#coverage"}>位置与维保</TraceLink>}
    </div>
  )
}

function RelatedDevice({
  id,
  source,
  current,
  part,
}: {
  id: string
  source: boolean
  current: boolean
  part: AssetPartDetailDTO
}) {
  const query = useQuery({
    queryKey: queryKeys.assetDevice(id),
    queryFn: ({ signal }) => assetsService.getDevice(id, signal),
  })
  const device = query.data?.data
  const path = equipmentDetailPath(device?.category, id)
  const model = current
    ? device?.hardware?.find((group) => group.revision_id === part.part_model_revision_id)
    : undefined
  const position = current && (device?.category === "server" || device?.category === "fc_switch")
  return (
    <div className="min-w-0 space-y-2 rounded-lg border p-3 text-xs wrap-anywhere">
      {model && <p className="font-medium text-sm">{model.name}</p>}
      <p className="font-medium text-muted-foreground">
        {source ? (current ? "入库来源与当前安装设备" : "入库来源设备") : "当前安装设备"}
      </p>
      {query.isError ? (
        <p role="alert">
          关联设备读取失败
          <Button variant="link" onClick={() => void query.refetch()}>
            重试
          </Button>
        </p>
      ) : !device ? (
        <p>正在读取设备…</p>
      ) : (
        <>
          <p className="font-medium">
            {device.model_name} · SN {device.serial_number}
          </p>
          <p className="font-mono text-muted-foreground">{device.asset_code}</p>
          {current && !part.location?.path && device.location_path && <p>{device.location_path}</p>}
          <div className="flex flex-wrap gap-2">
            {path && (
              <TraceLink to={position ? path + "#part-" + part.id : path}>
                {position ? (part.slot_key ? "定位装机槽位" : "定位在位组件") : "设备工作台"}
              </TraceLink>
            )}
            <TraceLink to={`/assets/devices/${id}`}>
              {source && current ? "设备资产档案" : source ? "打开来源设备" : "打开当前所在设备"}
            </TraceLink>
            {source && <SourceLinks device={device} />}
          </div>
        </>
      )}
    </div>
  )
}

export function ComponentTrace({ part }: { part: AssetPartDetailDTO }) {
  const { can } = useAuth()
  const source = part.source_device_id
  const current = part.current_device_id
  const same = source === current
  const location =
    part.location?.path ||
    [part.location?.warehouse_name, part.location?.bin_name].filter(Boolean).join(" / ") ||
    part.placement.custody_location_id
  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <AssetStatusBadge state={part.placement.kind} />
        {current && (
          <span>
            安装槽位 · <strong className="font-mono">{part.slot_key || "未登记"}</strong>
          </span>
        )}
        {!source && <span>无原始验收设备关联</span>}
        {location && <span className="wrap-anywhere">保管位置 · {location}</span>}
      </div>
      {can("assets:devices:read") && (
        <>
          {current && <RelatedDevice id={current} current source={same} part={part} />}
          {source && !same && <RelatedDevice id={source} source current={false} part={part} />}
        </>
      )}
    </div>
  )
}
