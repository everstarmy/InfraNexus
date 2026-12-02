import { useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { formatDateTime } from "@/lib/format"
import { warrantyLabel } from "@/lib/procurement"
import { useAuth } from "@/stores/auth-context"
import { DeviceMountHistory } from "@/pages/assets/device-mount-history"
import { DeviceContracts } from "@/pages/assets/device-contracts"
import { mountUnitRange } from "@/pages/work-orders/mount-planning"
import { addresses, type Device } from "./equipment-data"

function RecordGroup({ title, rows }: { title: string; rows: [string, ReactNode][] }) {
  return (
    <section className="rounded-xl border bg-card p-5">
      <h2 className="mb-3 font-semibold">{title}</h2>
      <dl className="divide-y">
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
    number || "未登记"
  )
}

export function Procurement({ device: d }: { device: Device }) {
  const { can } = useAuth()
  return (
    <div className="grid grid-cols-12 gap-4">
      <div className="col-span-12 md:col-span-6">
        <RecordGroup
          title="采购来源"
          rows={[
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
          ]}
        />
      </div>
      <div className="col-span-12 md:col-span-6">
        <RecordGroup
          title="入库验收"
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
          ]}
        />
      </div>
    </div>
  )
}

export function Coverage({ device: d }: { device: Device }) {
  const { can } = useAuth()
  const [historyOpen, setHistoryOpen] = useState(false)
  return (
    <div className="grid grid-cols-12 gap-4">
      <div className="col-span-12 md:col-span-6">
        <RecordGroup
          title="设备位置"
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
          rows={[
            ["当前合同", d.contracts?.find((c) => c.current)?.number || d.warranty?.contract_no],
            ["维保条款", warrantyLabel(d.warranty)],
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
