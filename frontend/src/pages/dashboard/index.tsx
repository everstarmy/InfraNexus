import { useMemo } from "react"
import { Link } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import {
  ArrowUpRight,
  Building2,
  ClipboardPlus,
  Network,
  RefreshCw,
  UserPlus,
  Waypoints,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { MetricStrip, type MetricItem } from "@/components/common/metric-strip"
import { QueryErrorState, isForbiddenQueryError } from "@/components/common/query-error-state"
import { formatCompact, formatDateTime, formatPercent, formatRelative } from "@/lib/format"
import { queryKeys } from "@/lib/query-keys"
import { cn } from "@/lib/utils"
import { dashboardService, type DashboardOverview } from "@/services/dashboard"
import { DiskShortageReminder } from "@/pages/assets/disk-stock-policies"
import { WarehouseReminder } from "@/pages/assets/device-repairs"
import { SyncStatusBadge } from "@/pages/ldap/components/sync-status"
import { useAuth } from "@/stores/auth-context"
import { OperationsSummary } from "./operations-summary"
import { WarrantyReminders } from "./warranty-reminders"

interface Segment {
  key: string
  label: string
  count: number
  color: string
}

const SERIES = ["var(--viz-series-1)", "var(--viz-series-2)", "var(--viz-series-3)", "var(--viz-series-4)"]

function sourceSegments(overview: DashboardOverview): Segment[] {
  const domains = [...overview.users.by_domain].sort((a, b) => a.domain.localeCompare(b.domain))
  const shown = domains.length > 3 ? domains.slice(0, 2) : domains
  const rest = domains.length > 3 ? domains.slice(2) : []
  const segments: Segment[] = [{ key: "local", label: "本地账号", count: overview.users.local, color: SERIES[0] }]
  shown.forEach((d, i) => segments.push({ key: d.domain, label: `${d.domain}（${d.auth_type === "ad" ? "AD" : "LDAP"}）`, count: d.count, color: SERIES[i + 1] }))
  if (rest.length > 0) {
    segments.push({ key: "other", label: `其他 ${rest.length} 个域`, count: rest.reduce((s, d) => s + d.count, 0), color: "var(--viz-other)" })
  }
  return segments
}

function CompactBar({ segments, label }: { segments: Segment[]; label: string }) {
  const total = segments.reduce((s, x) => s + x.count, 0)
  const visible = segments.filter((s) => s.count > 0)
  return (
    <div role="img" aria-label={`${label}：${visible.map((s) => `${s.label} ${s.count}`).join("，")}`} className="flex h-2 w-full gap-0.5 overflow-hidden rounded-full bg-muted">
      {total > 0 && visible.map((s) => (
        <Tooltip key={s.key}>
          <TooltipTrigger
            render={
              <div
                className="h-full min-w-1.5 transition-[filter] hover:brightness-110"
                style={{ width: `${(s.count / total) * 100}%`, background: s.color }}
              />
            }
          />
          <TooltipContent>
            {s.label} · {s.count} 人（{formatPercent(s.count, total)}）
          </TooltipContent>
        </Tooltip>
      ))}
    </div>
  )
}

export default function DashboardPage() {
  const { can } = useAuth()
  const query = useQuery({ queryKey: queryKeys.dashboard, queryFn: async ({ signal }) => (await dashboardService.overview(signal)).data })
  const data = query.data
  const segments = useMemo(() => (data ? sourceSegments(data) : []), [data])
  const users = data?.users
  const overviewForbidden = isForbiddenQueryError(query.error)
  const overviewUnavailable = query.isError && (!data || overviewForbidden)

  const syncDotColor: Record<string, string> = {
    success: "bg-success",
    partial: "bg-warning",
    failed: "bg-destructive",
  }

  const iamMetrics: MetricItem[] = [
    {
      key: "users",
      label: "用户",
      value: formatCompact(users?.total ?? 0),
      numericValue: users?.total ?? null,
      hint: users ? `启用 ${users.active} · 停用 ${users.disabled}` : undefined,
      to: can("users:read") ? "/users": undefined,
      loading: query.isLoading,
    },
    {
      key: "departments",
      label: "部门",
      value: formatCompact(data?.departments.total ?? 0),
      numericValue: data?.departments.total ?? null,
      hint: data ? `同步 ${data.departments.from_directory} · 停用 ${data.departments.disabled}` : undefined,
      to: can("departments:read") ? "/departments": undefined,
      loading: query.isLoading,
    },
    {
      key: "roles",
      label: "角色",
      value: data?.roles.total ?? 0,
      numericValue: data?.roles.total ?? null,
      hint: data ? `内置 ${data.roles.built_in} · 自定义 ${data.roles.total - data.roles.built_in}` : undefined,
      to: can("roles:read") ? "/roles": undefined,
      loading: query.isLoading,
    },
    {
      key: "permissions",
      label: "权限点",
      value: data ? data.permissions.menus + data.permissions.buttons + data.permissions.apis : 0,
      numericValue: data ? data.permissions.menus + data.permissions.buttons + data.permissions.apis : null,
      hint: data ? `菜单 ${data.permissions.menus} · 接口 ${data.permissions.apis}` : undefined,
      to: can("permissions:read") ? "/permissions": undefined,
      loading: query.isLoading,
    },
  ]

  return (
    <div className="flex flex-col gap-2.5">
      {/* Row 1: Unified Operational Command Bento */}
      <section className="overflow-hidden rounded-xl border border-border bg-card shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <h1 className="text-[16px] font-semibold tracking-tight text-foreground">
              总览
            </h1>
            <span role="status" className="sr-only">
              {query.isError ? "数据更新失败" : data ? "数据已加载" : "正在加载数据"}
            </span>
            {query.isError && (
              <span className="inline-flex items-center gap-1 rounded-md bg-warning-soft px-2 py-0.5 text-[11px] font-medium text-warning">
                刷新异常
              </span>
            )}
            {data && (
              <time dateTime={new Date(query.dataUpdatedAt).toISOString()} className="hidden font-mono text-[11px] text-muted-foreground tabular-nums sm:inline">
                数据更新于 {formatDateTime(new Date(query.dataUpdatedAt).toISOString())}
              </time>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {can("work-orders:create") && (
              <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/work-orders/new"/>}>
                <ClipboardPlus />
                发起工单
              </Button>
            )}
            {can("users:create") && (
              <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/users?create=1"/>}>
                <UserPlus />
                添加成员
              </Button>
            )}
            {can("ldap") && (
              <Button size="sm" nativeButton={false} render={<Link to="/ldap"/>}>
                <Waypoints />
                身份源集成
              </Button>
            )}
            <Button
              size="icon-sm"
              variant="outline"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
              aria-label="刷新总览"
              title="刷新总览"
            >
              <RefreshCw className={cn("size-3.5", query.isFetching && "animate-spin")} />
            </Button>
          </div>
        </div>
        <OperationsSummary embedded />
        {can("assets:devices:read") && <WarrantyReminders embedded />}
      </section>

      {/* Conditional Active Alerts (only rendered when shortage or pending replenishment exists) */}
      {can("assets:components:read") && (
        <>
          <DiskShortageReminder />
          <WarehouseReminder />
        </>
      )}

      {query.isError && data && !overviewForbidden && (
        <QueryErrorState error={query.error} label="工作台数据" onRetry={() => void query.refetch()} retrying={query.isFetching} />
      )}

      {/* Row 2: Identity & Directory Bento */}
      {overviewUnavailable ? (
        <QueryErrorState error={query.error} label="工作台数据" onRetry={() => void query.refetch()} retrying={query.isFetching} />
      ) : (
        <div className="grid grid-cols-12 gap-2.5">
          <Card className="col-span-12 gap-0 py-0 xl:col-span-8">
            <CardHeader className="border-b border-border px-3.5 py-2.5">
              <CardTitle className="text-[13px] font-semibold">身份与权限</CardTitle>
            </CardHeader>
            <MetricStrip embedded items={iamMetrics} columns={4} className="border-b border-border"/>
            <CardContent className="p-0">
              {query.isLoading || !users ? (
                <div className="space-y-2 p-3.5">
                  <Skeleton className="h-2 w-full"/>
                  <Skeleton className="h-14 w-full"/>
                </div>
              ) : (
                <div className="grid grid-cols-1 divide-y divide-border md:grid-cols-2 md:divide-x md:divide-y-0">
                  <section className="space-y-2.5 px-3.5 py-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-subtle-foreground">认证来源</span>
                      <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                        {segments.length} 类
                      </span>
                    </div>
                    <CompactBar segments={segments} label="认证来源"/>
                    <ul className="space-y-1 text-xs">
                      {segments.map((s) => (
                        <li key={s.key} className="flex items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span aria-hidden className="size-2 shrink-0 rounded-xs" style={{ background: s.color }} />
                            <span className="truncate text-foreground">{s.label}</span>
                          </span>
                          <span className="shrink-0 font-mono tabular-nums">
                            <span className="font-medium text-foreground">{s.count}</span>
                            <span className="ml-2 text-muted-foreground">{formatPercent(s.count, users.total)}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>

                  <section className="space-y-2.5 px-3.5 py-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-subtle-foreground">账号状态</span>
                      {users.unassigned > 0 && (
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                          未分配部门 {users.unassigned}
                        </span>
                      )}
                    </div>
                    <CompactBar
                      label="账号状态"
                      segments={[
                        { key: "active", label: "启用", count: users.active, color: "var(--viz-good)"},
                        { key: "disabled", label: "停用", count: users.disabled, color: "var(--viz-other)"},
                      ]}
                    />
                    <div className="grid grid-cols-2 gap-2 pt-0.5 text-xs">
                      <div className="flex items-center justify-between rounded-lg bg-muted/50 px-2.5 py-1.5">
                        <span className="flex items-center gap-1.5 text-subtle-foreground">
                          <span aria-hidden className="size-1.5 rounded-full bg-success"/>
                          启用
                        </span>
                        <span className="font-mono font-medium text-foreground tabular-nums">
                          {users.active}
                          <span className="ml-1 text-[11px] font-normal text-muted-foreground">
                            {formatPercent(users.active, users.total)}
                          </span>
                        </span>
                      </div>
                      <div className="flex items-center justify-between rounded-lg bg-muted/50 px-2.5 py-1.5">
                        <span className="flex items-center gap-1.5 text-subtle-foreground">
                          <span aria-hidden className="size-1.5 rounded-full bg-muted-foreground"/>
                          停用
                        </span>
                        <span className={cn("font-mono tabular-nums", users.disabled > 0 ? "font-medium text-foreground": "text-muted-foreground")}>
                          {users.disabled}
                          <span className="ml-1 text-[11px] font-normal text-muted-foreground">
                            {formatPercent(users.disabled, users.total)}
                          </span>
                        </span>
                      </div>
                    </div>
                  </section>
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="col-span-12 flex flex-col gap-0 py-0 xl:col-span-4">
            <CardHeader className="flex flex-row items-center justify-between border-b border-border px-3.5 py-2.5">
              <CardTitle className="text-[13px] font-semibold">企业目录</CardTitle>
              {can("ldap") && (
                <Link
                  to="/ldap"
                  aria-label="前往身份源集成"
                  className="inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline"
                >
                  管理
                  <ArrowUpRight className="size-3.5"/>
                </Link>
              )}
            </CardHeader>
            <CardContent className="flex flex-1 flex-col p-3.5">
              {query.isLoading ? (
                <Skeleton className="h-20 w-full"/>
              ) : !data?.directories.length ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border py-6 text-xs text-muted-foreground">
                  <div className="flex items-center gap-1.5">
                    <Building2 className="size-3.5"/>
                    <span>未接入目录</span>
                  </div>
                  {can("ldap") && (
                    <Button size="xs" variant="outline" nativeButton={false} render={<Link to="/ldap"/>}>
                      接入目录
                    </Button>
                  )}
                </div>
              ) : (
                <ul className="space-y-1.5">
                  {data.directories.map((d) => (
                    <li key={d.id} className="flex items-center gap-2 rounded-lg border border-border px-2.5 py-2">
                      <div className="flex size-6 shrink-0 items-center justify-center rounded-md bg-info-soft text-info">
                        {d.type === "ad" ? <Building2 className="size-3.5"/> : <Network className="size-3.5"/>}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-medium text-foreground">{d.name}</p>
                        <p className="truncate font-mono text-[11px] text-muted-foreground">
                          {d.domain} · {formatRelative(d.last_sync_at)}
                        </p>
                      </div>
                      <SyncStatusBadge status={d.sync_status} />
                    </li>
                  ))}
                </ul>
              )}
              {!!data?.recent_syncs.length && (
                <div className="mt-3 border-t border-border pt-2.5">
                  <h3 className="mb-2 text-[11px] font-medium text-muted-foreground">最近同步</h3>
                  <ol className="relative space-y-2 border-l border-border pl-3.5">
                    {data.recent_syncs.slice(0, 4).map((log) => (
                      <li key={log.id} className="relative">
                        <span
                          aria-hidden
                          className={cn(
"absolute top-1.5 -left-[18px] size-2 rounded-full ring-3 ring-card",
                            syncDotColor[log.status] ?? "bg-info",
                          )}
                        />
                        <div className="flex items-center justify-between gap-2">
                          <code className="truncate font-mono text-xs">{log.domain}</code>
                          <SyncStatusBadge status={log.status} />
                        </div>
                        <p className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
                          {log.trigger === "schedule" ? "定时": "手动"}{log.mode === "full" ? "全量": "增量"} · +{log.report.created} / ~{log.report.updated} / !{log.report.failed} · {formatRelative(log.started_at)}
                        </p>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  )
}
