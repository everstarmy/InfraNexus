import { DeviceAudit } from "./device-audit"
import { useDeviceReceipt } from "./use-device-receipt"
import { useState, type ReactNode } from "react"
import { Link, useLocation } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { ClipboardCheck, MapPin, ShieldCheck, ShoppingBag } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { formatDateTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import { formatYuan, hasProcurementRole, warrantyLabel } from "@/lib/procurement"
import { procurement } from "@/services/procurement"
import { useAuth } from "@/stores/auth-context"
import { DeviceMountHistory } from "@/pages/assets/device-mount-history"
import { DeviceContracts } from "@/pages/assets/device-contracts"
import { getWarrantyMeta } from "@/pages/assets/warranty"
import { mountUnitRange } from "@/pages/work-orders/mount-planning"
import { addresses, type Device } from "./equipment-data"

function RecordGroup({
  title,
  icon: Icon,
  rows,
}: {
  title: string
  icon: typeof ShoppingBag
  rows: [string, ReactNode][]
}) {
  return (
    <section className="h-full rounded-xl border bg-card p-5">
      <h2 className="mb-3 flex items-center gap-2 font-semibold">
        <Icon size={16} className="text-primary" />
        {title}
      </h2>
      <dl className="divide-y text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="grid grid-cols-12 gap-2 py-3">
            <dt className="col-span-4 text-muted-foreground">{label}</dt>
            <dd className="col-span-8 min-w-0 wrap-anywhere">{value || "未登记"}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function DocumentNumber({ number, path }: { number: string; path?: string }) {
  return path && number ? (
    <Link to={path} className="font-mono text-primary underline-offset-4 hover:underline">
      {number}
    </Link>
  ) : (
    <span className={number ? "font-mono" : undefined}>{number || "未登记"}</span>
  )
}

export function Procurement({ device: d }: { device: Device }) {
  const { can, user } = useAuth()
  const { search: locationSearch } = useLocation()
  const receipt = useDeviceReceipt(d)
  const item = receipt.data?.data
  const showCost =
    hasProcurementRole(user) &&
    can("arrival-orders:pricing") &&
    can("api:GET:/api/v1/assets/devices/:id/acquisition-cost")
  const cost = useQuery({
    queryKey: ["procurement", "asset-cost", d.id],
    queryFn: ({ signal }) => procurement.cost(d.id, signal),
    enabled: showCost && Boolean(d.id),
  })
  const rows: [string, ReactNode][] = [
    [
      "采购订单",
      <DocumentNumber
        number={d.order_number}
        path={
          d.purchase_batch_id && can("arrival-orders:read")
            ? "/arrival-orders/" + d.purchase_batch_id
            : undefined
        }
      />,
    ],
    ["采购合同号", d.contract_number],
    ["供应商", d.supplier_name],
    ["订购配置", d.configuration_name],
  ]
  if (showCost) {
    rows.push([
      "含税采购单价",
      cost.isError ? (
        <Button size="xs" variant="link" className="h-auto p-0" onClick={() => void cost.refetch()}>
          加载失败，重试
        </Button>
      ) : cost.isPending ? (
        "读取中…"
      ) : (
        <span className="font-mono font-medium tabular-nums">
          {formatYuan(cost.data.data.acquisition_cents)}
        </span>
      ),
    ])
  }
  return (
    <div className="grid grid-cols-12 gap-4">
      <div className="col-span-12 md:col-span-6">
        <RecordGroup title="采购来源" icon={ShoppingBag} rows={rows} />
      </div>
      <div className="col-span-12 md:col-span-6">
        <RecordGroup
          title="入库验收"
          icon={ClipboardCheck}
          rows={[
            [
              "验收单",
              <DocumentNumber
                number={d.receipt_number}
                path={
                  d.receipt_id && can("receipts:read") ? "/receipts/" + d.receipt_id : undefined
                }
              />,
            ],
            ["验收时间", formatDateTime(d.accepted_at)],
            ...(item
              ? ([
                  ["现场验收人", item.inspector_name],
                  ["验收备注", item.inspection_note],
                  ["配置差异说明", item.difference_reason || "无"],
                ] as [string, ReactNode][])
              : []),
          ]}
        />
      </div>
      {receipt.isError && (
        <p role="alert" className="col-span-12 text-sm">
          单台验收记录读取失败
          <Button variant="link" onClick={() => void receipt.refetch()}>
            重试
          </Button>
        </p>
      )}
      <section className="col-span-12 space-y-3 rounded-xl border bg-card p-5">
        <h2 className="text-sm font-semibold">设备履历</h2>
        <div className="grid grid-cols-12 gap-3 text-xs">
          <Link
            className="col-span-12 min-w-0 rounded-lg bg-muted/40 p-3 hover:bg-muted md:col-span-4"
            to={`/assets/devices/${d.id}`}
          >
            <strong className="text-primary">资产建账 →</strong>
            <p className="my-1 font-mono wrap-anywhere">{d.asset_code}</p>
            {formatDateTime(d.created_at)}
          </Link>
          <Link
            className="col-span-12 min-w-0 rounded-lg bg-muted/40 p-3 hover:bg-muted md:col-span-4"
            to={{ search: locationSearch, hash: "changes" }}
          >
            <strong className="text-primary">配置变更 →</strong>
            <p className="my-1">当前版本 v{d.configuration_version}</p>核对采购、验收和在位配置
          </Link>
          <Link
            className="col-span-12 min-w-0 rounded-lg bg-muted/40 p-3 wrap-anywhere hover:bg-muted md:col-span-4"
            to={{ search: locationSearch, hash: "coverage" }}
          >
            <strong className="text-primary">位置与维保 →</strong>
            <p className="my-1">{d.location_path || "位置未登记"}</p>
            {warrantyLabel(d.warranty)}
          </Link>
        </div>
      </section>
      <div className="col-span-12">
        <DeviceAudit device={d} key={d.id} />
      </div>
    </div>
  )
}

export function Coverage({ device: d }: { device: Device }) {
  const { can } = useAuth()
  const [historyOpen, setHistoryOpen] = useState(false)
  const warrantyMeta = getWarrantyMeta(d.warranty)
  const hasCurrentContract = Boolean(d.contracts?.some((c) => c.current))

  return (
    <div className="grid grid-cols-12 gap-4">
      <div className="col-span-12 md:col-span-6">
        <RecordGroup
          title="设备位置"
          icon={MapPin}
          rows={[
            ["位置路径", d.location_path || d.location?.path],
            [
              "机柜 U 位",
              d.current_start_unit
                ? mountUnitRange(d.current_start_unit, d.mounted_height_u || 1)
                : undefined,
            ],
            ["管理地址", addresses(d)],
          ]}
        />
      </div>
      <div className="col-span-12 md:col-span-6">
        <RecordGroup
          title="当前维保"
          icon={ShieldCheck}
          rows={[
            ["当前合同", d.contracts?.find((c) => c.current)?.number || d.warranty?.contract_no],
            [
              "维保条款",
              <div className="flex flex-wrap items-center gap-2">
                {hasCurrentContract ? (
                  <>
                    <Badge
                      variant={warrantyMeta.variant}
                      className={cn("h-4.5 px-1.5 text-[10px] font-normal", warrantyMeta.className)}
                    >
                      {warrantyMeta.label}
                    </Badge>
                    {d.warranty?.end_date && (
                      <span className="font-mono text-xs">到期 {d.warranty.end_date}</span>
                    )}
                    {d.warranty?.months ? (
                      <span className="text-xs text-muted-foreground">
                        （共 {d.warranty.months} 个月）
                      </span>
                    ) : null}
                  </>
                ) : (
                  <>
                    <span>{warrantyLabel(d.warranty)}</span>
                    <Badge
                      variant={warrantyMeta.variant}
                      className={cn("h-4.5 px-1.5 text-[10px] font-normal", warrantyMeta.className)}
                    >
                      {warrantyMeta.label}
                    </Badge>
                  </>
                )}
              </div>,
            ],
          ]}
        />
      </div>
      <div className="col-span-12">
        <DeviceContracts contracts={d.contracts} />
      </div>
      {can("work-orders:read") && (
        <details
          className="col-span-12 rounded-xl border bg-card p-5"
          onToggle={(event) => setHistoryOpen(event.currentTarget.open)}
        >
          <summary className="cursor-pointer font-medium">机位与 IP 履历</summary>
          {historyOpen && (
            <div className="mt-4">
              <DeviceMountHistory device={d.id} />
            </div>
          )}
        </details>
      )}
    </div>
  )
}
