import { Link } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { BellRing, ChevronRight } from "lucide-react"
import { cn } from "@/lib/utils"
import { incidents } from "@/services/incidents"
import { useAuth } from "@/stores/auth-context"

export function PlatformAlerts({ embedded = false }: { embedded?: boolean }) {
  const { user } = useAuth()
  const { data, isError } = useQuery({
    queryKey: ["incidents", "platform-summary", user?.id],
    queryFn: async ({ signal }) =>
      (await incidents.list({ scope: "platform", offset: 0 }, signal)).data,
    refetchInterval: 15000,
    retry: false,
  })
  const totals = data?.platform
  const recent = data?.items?.[0]
  return (
    <section
      aria-label="采集平台告警"
      className={
        embedded
          ? "flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-border bg-muted/35 px-3.5 py-2 text-xs"
          :"flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border bg-card px-3.5 py-2 text-xs shadow-[var(--shadow-card)]"
      }
    >
      <Link
        className="flex items-center gap-1.5 font-semibold text-foreground hover:underline"
        to="/collection/incidents?scope=platform"
      >
        <BellRing
          className={cn("size-3.5 shrink-0", totals?.critical ? "text-destructive" : "text-muted-foreground")}
        />
        平台告警
      </Link>
      {isError ? (
        <span role="alert" className="text-destructive">
          告警读取失败
        </span>
      ) : totals ? (
        <>
          <span className={totals.active ? "text-foreground": "text-muted-foreground"}>
            活动 <b className="font-mono">{totals.active}</b>
          </span>
          <span className={totals.critical ? "text-destructive": "text-muted-foreground"}>
            严重 <b className="font-mono">{totals.critical}</b>
          </span>
          <span className="text-muted-foreground">已抑制 {totals.muted}</span>
          {recent && (
            <Link
              className="min-w-0 truncate text-primary hover:underline"
              to={"/collection/incidents?scope=platform&id=" + recent.id}
            >
              {recent.asset_code} · {recent.title || recent.code}
            </Link>
          )}
        </>
      ) : (
        <span className="text-muted-foreground">—</span>
      )}
      <Link
        className="ml-auto flex items-center gap-0.5 font-medium text-primary hover:underline"
        to="/collection/incidents?scope=platform"
      >
        查看与处置
        <ChevronRight className="size-3.5"/>
      </Link>
    </section>
  )
}
