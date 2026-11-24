import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { QueryErrorState } from "@/components/common/query-error-state"
import { Button } from "@/components/ui/button"
import { formatDateTime } from "@/lib/format"
import { subnetsService } from "@/services/ipam"
import { mountRoles } from "@/services/work-orders"
import { useAuth } from "@/stores/auth-context"

const changes = { free: "释放", reserved: "预占", in_use: "正式分配" }

export function IPAllocationHistory({ subnetId, address }: { subnetId: string; address: string }) {
  const { can } = useAuth()
  const [page, setPage] = useState(1)
  const history = useQuery({
    queryKey: ["subnets", "allocation-history", subnetId, address, page],
    queryFn: ({ signal }) => subnetsService.allocationHistory(subnetId, address, page, signal),
  })
  const entries = history.data?.data.items ?? []
  return (
    <section className="space-y-2 rounded-lg border p-3">
      <h3 className="font-semibold">地址分配履历</h3>
      {history.error && (
        <QueryErrorState
          label="分配履历"
          error={history.error}
          onRetry={() => void history.refetch()}
        />
      )}
      {history.isPending && <p className="text-muted-foreground">读取中…</p>}
      {history.isSuccess && !entries.length && (
        <p className="text-muted-foreground">暂无工单分配记录</p>
      )}
      {entries.map((entry) => (
        <div key={entry.id} className="space-y-1 rounded-md border p-2">
          <div>
            {changes[entry.to_state]} · {entry.asset_code} · {mountRoles[entry.role]}
          </div>
          <div className="break-all text-muted-foreground">
            SN {entry.serial_number} · {formatDateTime(entry.effective_at)}
          </div>
          <div className="flex flex-wrap items-center gap-x-2">
            {entry.actor_name || "系统"}
            {can("work-orders:read") ? (
              <Link className="text-primary hover:underline" to={"/work-orders/" + entry.order_id}>
                {entry.order_number}
              </Link>
            ) : (
              <span>{entry.order_number}</span>
            )}
          </div>
        </div>
      ))}
      {(page > 1 || (history.data?.data.total ?? 0) > 10) && (
        <div className="flex justify-between">
          <Button
            variant="outline"
            size="xs"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            上一页
          </Button>
          <Button
            variant="outline"
            size="xs"
            disabled={page * 10 >= (history.data?.data.total ?? 0)}
            onClick={() => setPage(page + 1)}
          >
            下一页
          </Button>
        </div>
      )}
    </section>
  )
}
