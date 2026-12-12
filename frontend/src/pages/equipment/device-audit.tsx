import { useState } from "react"
import { Clock, History } from "lucide-react"
import { useQuery } from "@tanstack/react-query"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { formatDateTime } from "@/lib/format"
import { queryKeys } from "@/lib/query-keys"
import { assetsService } from "@/services/assets"
import { useAuth } from "@/stores/auth-context"
import type { Device } from "./equipment-data"

const ACTION_LABELS: Record<string, string> = {
  device_configuration_change: "硬件配置变更",
  receipt_accept: "验收入库",
  "receipt.complete": "到货整单验收",
  part_serial_fill: "补录组件序列号",
  device_mount: "设备上架",
  device_relocate: "设备移机",
  device_offboard: "设备下架",
  device_management_ip: "管理地址变更",
  device_warranty: "维保登记",
}

export function DeviceAudit({ device }: { device: Device }) {
  const { can } = useAuth()
  const allowed = can("assets:devices:history")
  const [page, setPage] = useState(1)
  const historyQuery = useQuery({
    queryKey: queryKeys.assetDeviceHistory(device.id, page),
    queryFn: ({ signal }) =>
      assetsService.getDeviceHistory(device.id, { page, page_size: 20 }, signal),
    enabled: allowed,
  })
  if (!allowed) return null
  const total = historyQuery.data?.data.total ?? 0
  return (
    <section className="rounded-xl border bg-card p-5 space-y-3">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <History size={16} className="text-primary" />
        设备与配置变更审计时间线
      </h3>
      {historyQuery.isError ? (
        <p role="alert" className="text-sm">
          履历读取失败
          <Button variant="link" onClick={() => void historyQuery.refetch()}>
            重试
          </Button>
        </p>
      ) : historyQuery.isLoading ? (
        <div className="flex h-24 items-center justify-center">
          <Spinner />
        </div>
      ) : historyQuery.data?.data.items.length ? (
        <ol className="relative space-y-4 border-l border-border/70 pl-4">
          {historyQuery.data.data.items.map((act) => (
            <li key={act.id} className="relative space-y-1 text-xs">
              <span className="absolute -left-[21px] top-1 size-2.5 rounded-full border border-background bg-primary" />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Badge variant="outline" className="text-[11px] font-normal">
                  {ACTION_LABELS[act.kind] ?? act.kind}
                </Badge>
                <span className="inline-flex items-center gap-1 text-muted-foreground">
                  <Clock size={11} />
                  {formatDateTime(act.created_at)}
                </span>
              </div>
              {act.request_id && (
                <p className="font-mono text-[11px] text-muted-foreground wrap-anywhere">
                  Req: {act.request_id}
                </p>
              )}
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-xs text-muted-foreground">暂无操作变更记录</p>
      )}
      {(total > 20 || page > 1) && (
        <div className="flex items-center gap-2 text-xs">
          <Button
            size="sm"
            variant="outline"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            上一页
          </Button>
          第 {page} 页
          <Button
            size="sm"
            variant="outline"
            disabled={page * 20 >= total}
            onClick={() => setPage(page + 1)}
          >
            下一页
          </Button>
        </div>
      )}
    </section>
  )
}
