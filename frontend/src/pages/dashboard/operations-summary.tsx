import { useQuery } from "@tanstack/react-query"
import { ArrowUpRight } from "lucide-react"
import { Link } from "react-router-dom"
import { queryKeys } from "@/lib/query-keys"
import { receiptsService } from "@/services/receipts"
import { mountsService } from "@/services/work-orders"
import { useAuth } from "@/stores/auth-context"
import { mountQueries } from "@/pages/work-orders/mount-query"

const metrics = [
  { scope: "my_execution", label: "待我执行" },
  { scope: "my_acceptance", label: "待我验收" },
  { scope: "draft", label: "待完成收货" },
  { scope: "expiring_reservations", label: "即将到期的资源预占" },
] as const

function OperationMetric({ scope, label }: (typeof metrics)[number]) {
  const receipt = scope === "draft"
  const page = { page: 1, page_size: 1 }
  const query = useQuery({
    queryKey: [...(receipt ? queryKeys.receipts({ ...page, state: scope }) : mountQueries.list({ ...page, scope })), "total"],
    queryFn: async ({ signal }) => receipt
      ? (await receiptsService.list({ ...page, state: scope }, signal)).data.total
      : (await mountsService.list({ ...page, scope }, signal)).data.total,
    refetchInterval: 60_000,
  })
  const hint = receipt ? "草稿验收单" : scope === "expiring_reservations" ? "未来 24 小时内到期的工单" : "工单"
  return (
    <Link to={receipt ? "/receipts?state=draft" : `/work-orders?scope=${scope}`}
      className="col-span-12 rounded-xl border bg-card p-4 hover:border-primary focus-visible:outline-primary sm:col-span-6 xl:col-span-3">
      <span className="flex items-center justify-between text-sm font-medium">{label}<ArrowUpRight aria-hidden className="size-4 text-muted-foreground" /></span>
      <span className="mt-2 block text-xl font-semibold tabular-nums">{query.isError ? "读取失败" : query.data ?? "加载中"}</span>
      <span className="text-xs text-muted-foreground">{hint}</span>
    </Link>
  )
}

export function OperationsSummary() {
  const { can } = useAuth()
  const visible = metrics.filter(({ scope }) => can(scope === "draft" ? "receipts:read" : "work-orders:read"))
  if (!visible.length) return null
  return (
    <section aria-label="运营待办" className="grid grid-cols-12 gap-3">
      {visible.map((metric) => <OperationMetric key={metric.scope} {...metric} />)}
    </section>
  )
}
