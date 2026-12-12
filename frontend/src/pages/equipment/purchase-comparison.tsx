import { useQuery } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { queryKeys } from "@/lib/query-keys"
import { listAllOrderLines } from "@/services/arrival-orders"
import type { OriginalConfigurationItemDTO } from "@/services/assets"
import { useAuth } from "@/stores/auth-context"
import { configurationCounts } from "./configuration-counts"
import type { Device } from "./equipment-data"
import { useDeviceReceipt } from "./use-device-receipt"

export function PurchaseComparison({
  device,
  accepted,
}: {
  device: Device
  accepted: OriginalConfigurationItemDTO[]
}) {
  const { can } = useAuth()
  const orderId = device.purchase_batch_id
  const enabled = Boolean(
    orderId &&
    device.receipt_id &&
    device.source_receipt_item_id &&
    can("receipts:read") &&
    can("arrival-orders:read"),
  )
  const receipt = useDeviceReceipt(device)
  const lines = useQuery({
    queryKey: [...queryKeys.arrivalOrderLines(orderId ?? ""), "all"],
    queryFn: ({ signal }) => listAllOrderLines(orderId!, signal),
    enabled,
  })
  if (!enabled) return null
  if (receipt.isError || lines.isError)
    return (
      <p role="alert" className="text-sm">
        采购或验收明细读取失败
        <Button
          variant="link"
          onClick={() => {
            if (receipt.isError) void receipt.refetch()
            if (lines.isError) void lines.refetch()
          }}
        >
          重试
        </Button>
      </p>
    )
  if (receipt.isPending || lines.isPending) return <p className="text-xs">正在核对采购明细…</p>
  const line = lines.data.data.items.find((item) => item.id === receipt.data.data.purchase_line_id)
  if (!line)
    return <p className="text-xs text-muted-foreground">未找到对应采购明细，无法核对计划数量。</p>
  const rows = configurationCounts(line.expected_components ?? [], accepted, device.hardware ?? [])
  const differences = rows.filter((r) => r.planned !== r.received || r.installed !== r.current)
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4" aria-label="采购与装机核对">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">采购与装机核对 · 明细 #{line.line_no}</h3>
        <span className="text-xs text-muted-foreground">
          按单台核对 · {differences.length} 项数量差异
        </span>
      </div>
      <div className="divide-y">
        {rows.map((row) => (
          <div key={row.id} className="grid grid-cols-12 items-center gap-2 py-2 text-xs">
            <div className="col-span-12 min-w-0 wrap-anywhere sm:col-span-4">
              <strong>{row.name || `型号版本 ${row.id}`}</strong>
              {row.received > row.installed && (
                <p className="text-muted-foreground">
                  其中 {row.received - row.installed} 件验收时暂存
                </p>
              )}
            </div>
            {(
              [
                ["采购计划", row.planned, false],
                ["验收实收", row.received, row.received !== row.planned],
                ["验收装机", row.installed, false],
                ["当前在位", row.current, row.current !== row.installed],
              ] as const
            ).map(([label, value, changed]) => (
              <div key={label} className="col-span-3 sm:col-span-2">
                <p className="text-muted-foreground">{label}</p>
                <strong className={changed ? "text-destructive" : ""}>
                  {value} 件{changed && " · 有差异"}
                </strong>
              </div>
            ))}
          </div>
        ))}
      </div>
      {!rows.length && <p className="text-xs text-muted-foreground">暂无组件明细</p>}
      {receipt.data.data.difference_reason && (
        <p className="text-xs wrap-anywhere">
          验收差异说明 · {receipt.data.data.difference_reason}
        </p>
      )}
    </section>
  )
}
