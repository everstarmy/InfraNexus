import { useQuery } from "@tanstack/react-query"
import { ArrowUpRight } from "lucide-react"
import { Link } from "react-router-dom"
import { cn } from "@/lib/utils"
import { queryKeys } from "@/lib/query-keys"
import { receiptsService } from "@/services/receipts"
import { mountsService } from "@/services/work-orders"
import { useAuth } from "@/stores/auth-context"
import { mountQueries } from "@/pages/work-orders/mount-query"

const metrics = [
  { scope: "my_execution", label: "待我执行", activeTone: "text-primary"},
  { scope: "my_acceptance", label: "待我验收", activeTone: "text-primary"},
  { scope: "draft", label: "待完成收货", activeTone: "text-info"},
  { scope: "expiring_reservations", label: "即将到期的资源预占", activeTone: "text-warning"},
] as const

function OperationMetric({ scope, label, activeTone }: (typeof metrics)[number]) {
  const receipt = scope === "draft"
  const page = { page: 1, page_size: 1 }
  const query = useQuery({
    queryKey: [...(receipt ? queryKeys.receipts({ ...page, state: scope }) : mountQueries.list({ ...page, scope })), "total"],
    queryFn: async ({ signal }) => receipt
      ? (await receiptsService.list({ ...page, state: scope }, signal)).data.total
      : (await mountsService.list({ ...page, scope }, signal)).data.total,
    refetchInterval: 60_000,
  })
  const count = query.data
  const hasItems = typeof count === "number" && count > 0
  return (
    <Link
      to={receipt ? "/receipts?state=draft": `/work-orders?scope=${scope}`}
      className="group flex min-w-0 items-center justify-between gap-2.5 px-3.5 py-2.5 transition-colors hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none"
    >
      <span className="min-w-0 truncate text-xs font-medium text-subtle-foreground">
        {label}
      </span>
      <span
        className={cn(
"ml-auto shrink-0 font-mono text-lg leading-none tabular-nums",
          query.isError
            ? "text-xs font-medium text-destructive"
            : hasItems
              ? cn("font-semibold", activeTone)
              :"font-medium text-muted-foreground",
        )}
      >
        {query.isError ? "读取失败": (count ?? "—")}
      </span>
      <ArrowUpRight
        aria-hidden
        className="hidden size-3.5 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-primary sm:block"
      />
    </Link>
  )
}

export function OperationsSummary({ embedded = false }: { embedded?: boolean }) {
  const { can } = useAuth()
  const visible = metrics.filter(({ scope }) => can(scope === "draft" ? "receipts:read" : "work-orders:read"))
  if (!visible.length) return null
  return (
    <section
      aria-label="运营待办"
      className={cn(
"grid grid-cols-2 divide-x divide-y divide-border xl:grid-cols-4 xl:divide-y-0",
        !embedded && "overflow-hidden rounded-xl border border-border bg-card shadow-[var(--shadow-card)]",
      )}
    >
      {visible.map((metric) => <OperationMetric key={metric.scope} {...metric} />)}
    </section>
  )
}
