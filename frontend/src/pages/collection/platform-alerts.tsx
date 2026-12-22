import { Link } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { BellRing, ChevronRight } from "lucide-react"
import { incidents } from "@/services/incidents"
import { useAuth } from "@/stores/auth-context"

export function PlatformAlerts() {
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
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border bg-card px-4 py-3 text-sm"
    >
      <Link
        className="flex items-center gap-2 font-semibold hover:underline"
        to="/collection/incidents?scope=platform"
      >
        <BellRing
          className={"size-4 " + (totals?.critical ? "text-destructive" : "text-muted-foreground")}
        />
        平台告警
      </Link>
      {isError ? (
        <span role="alert" className="text-destructive">
          告警读取失败
        </span>
      ) : totals ? (
        <>
          <span>
            活动 <b>{totals.active}</b>
          </span>
          <span className={totals.critical ? "text-destructive" : ""}>
            严重 <b>{totals.critical}</b>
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
        <span className="text-muted-foreground">等待告警数据</span>
      )}
      <Link
        className="ml-auto flex items-center gap-1 text-primary hover:underline"
        to="/collection/incidents?scope=platform"
      >
        查看与处置
        <ChevronRight className="size-4" />
      </Link>
    </section>
  )
}
