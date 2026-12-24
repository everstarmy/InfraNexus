import { useState } from "react"
import { PlatformAlerts } from "./platform-alerts"
import { Link } from "react-router-dom"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { RefreshCw } from "lucide-react"
import { DataTable, DataTableCard } from "@/components/data-table"
import { PageHeader } from "@/components/common/page-header"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { formatDateTime } from "@/lib/format"
import { getErrorMessage, getErrorStatus } from "@/lib/api-error"
import { capabilities, type Capability } from "@/services/collection"
import { getOverview, type OverviewParams } from "@/services/collection-overview"
import { useAuth } from "@/stores/auth-context"
import { OverviewSummary, states, type View, type Drill } from "./overview-summary"
import { deviceColumns, deviceStatus, satelliteColumns, taskColumns } from "./overview-columns"

import { RuntimePanel, RuntimeStrip, CapacityPanel, MetricStoragePanel } from "./overview-runtime"

const views = { devices: "设备状态", tasks: "任务记录", nodes: "卫星队列", runtime: "节点运行" }
const initial = {
  device: "",
  filter: "",
  search: "",
  node: "",
  capability: "" as Capability | "",
  page: 1,
}
export default function CollectionOverview() {
  const { can, user } = useAuth()
  const allowed = can("assets:devices:read")
  const [view, setView] = useState<View>("devices")
  const [params, setParams] = useState<OverviewParams>({
    ...initial,
    view: "devices",
    minutes: 60,
    size: 20,
  })
  const search = useDebouncedValue(params.search.trim(), 250)
  const query = { ...params, search: params.device ? "" : search }
  const result = useQuery({
    queryKey: ["collection-overview", user?.id, query],
    queryFn: ({ signal }) => getOverview(query, signal),
    placeholderData: keepPreviousData,
    refetchInterval: 30000,
    retry: false,
  })
  const denied = [401, 403].includes(getErrorStatus(result.error) ?? 0)
  const data = denied ? undefined : result.data
  const update = (patch: Partial<OverviewParams>) => setParams((p) => ({ ...p, page: 1, ...patch }))
  const open: Drill = (next, filter = "", node = "", text = "", device = "") => {
    setView(next)
    update({
      ...initial,
      view: next === "tasks" ? "tasks" : "devices",
      filter,
      node,
      device,
      search: text,
    })
  }
  const nodes = [...(data?.nodes ?? [])].sort(
    (a, b) =>
      b.depth - a.depth || Number(a.online) - Number(b.online) || a.name.localeCompare(b.name),
  )
  const options =
    view === "devices" ? deviceStatus : { ...states, errors: "失败及过期", active: "排队及执行中" }
  const shared = {
    hideRefresh: true,
    loading: result.isPlaceholderData || params.search.trim() !== search,
    serverFiltering: true,
    searchPlaceholder:
      view === "devices" ? "资产编号、型号或节点" : "资产编号或完整任务 ID（含归档）",
    externalSearch: {
      value: params.search,
      onChange: (value: string) => update({ device: "", search: value }),
    },
    isFiltered: Boolean(params.filter || params.node || params.capability || params.search),
    onResetFilters: () => open(view),
    serverPagination: {
      pageIndex: params.page - 1,
      pageSize: params.size,
      total: data?.total ?? 0,
      onChange: (p: { pageIndex: number; pageSize: number }) =>
        update({ page: p.pageIndex + 1, size: p.pageSize }),
    },
    searchTrailing: (
      <>
        <Select
          value={params.filter || "__all__"}
          items={[
            { value: "__all__", label: "全部状态" },
            ...Object.entries(options).map(([id, label]) => ({ value: id, label })),
          ]}
          onValueChange={(next) => update({ filter: !next || next === "__all__" ? "" : next })}
        >
          <SelectTrigger aria-label="状态筛选" className="min-w-28">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">全部状态</SelectItem>
            {Object.entries(options).map(([id, label]) => (
              <SelectItem key={id} value={id}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={params.node || "__all__"}
          items={[
            { value: "__all__", label: "全部节点" },
            { value: "center", label: "中心" },
            ...nodes.map((n) => ({ value: n.id, label: n.name })),
          ]}
          onValueChange={(next) => update({ node: !next || next === "__all__" ? "" : next })}
        >
          <SelectTrigger aria-label="采集节点" className="min-w-28 max-w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">全部节点</SelectItem>
            <SelectItem value="center">中心</SelectItem>
            {nodes.map((n) => (
              <SelectItem key={n.id} value={n.id}>
                {n.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={params.capability || "__all__"}
          items={[
            { value: "__all__", label: "全部能力" },
            ...Object.entries(capabilities).map(([id, label]) => ({ value: id, label })),
          ]}
          onValueChange={(next) =>
            update({ capability: (!next || next === "__all__" ? "" : next) as Capability | "" })
          }
        >
          <SelectTrigger aria-label="采集能力" className="min-w-28">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">全部能力</SelectItem>
            {Object.entries(capabilities).map(([id, label]) => (
              <SelectItem key={id} value={id}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </>
    ),
  }
  const viewSwitcher = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="inline-grid grid-cols-2 rounded-lg border border-border bg-muted p-0.5 sm:inline-flex">
        {(Object.keys(views) as View[]).map((key) => (
          <button
            type="button"
            key={key}
            aria-pressed={view === key}
            className="rounded-md px-2.5 py-1 text-xs font-medium text-subtle-foreground transition-colors aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-2xs"
            onClick={() => open(key)}
          >
            {views[key]}
          </button>
        ))}
      </div>
      <div className="flex gap-3 text-xs font-medium text-primary">
        {can("collection:satellites") && <Link className="hover:underline" to="/collection/satellites">卫星管理</Link>}
        {can("collection:operations") && <Link className="hover:underline" to="/collection/operations">卫星运维</Link>}
      </div>
    </div>
  )

  return (
    <div className="flex min-w-0 flex-col gap-2.5 tabular-nums">
      {/* Card 1: Unified Monitoring Bento */}
      <section className="overflow-hidden rounded-xl border border-border bg-card shadow-[var(--shadow-card)]">
        <div className="border-b border-border px-3.5 py-2.5">
          <PageHeader
            variant="card"
            title="采集运维工作台"
            meta={
              data ? (
                <span className="font-mono text-[11px] text-muted-foreground">
                  {formatDateTime(data.at, "MM-dd HH:mm:ss")}
                </span>
              ) : undefined
            }
            actions={
              <>
                <Select
                  value={String(params.minutes)}
                  items={{
                    "15": "近 15 分钟",
                    "60": "近 1 小时",
                    "360": "近 6 小时",
                    "1440": "近 24 小时",
                  }}
                  onValueChange={(next) => {
                    if (next) update({ minutes: Number(next) })
                  }}
                >
                  <SelectTrigger aria-label="任务时间范围" className="min-w-28">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="15">近 15 分钟</SelectItem>
                    <SelectItem value="60">近 1 小时</SelectItem>
                    <SelectItem value="360">近 6 小时</SelectItem>
                    <SelectItem value="1440">近 24 小时</SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={result.isFetching}
                  onClick={() => void result.refetch()}
                >
                  <RefreshCw className={result.isFetching ? "animate-spin": ""} />
                  刷新
                </Button>
              </>
            }
          />
        </div>
        {can("collection:incidents") && <PlatformAlerts embedded />}
        {result.isError && (
          <div
            role="alert"
            className="border-b border-destructive/30 bg-destructive-soft px-3.5 py-2 text-xs text-destructive"
          >
            {denied
              ? "权限不足，请检查采集工作台和设备读取权限"
              : getErrorMessage(result.error, "读取失败，请重试")}
            {data && " · 当前显示上次成功结果"}
            <button type="button" className="ml-3 underline" onClick={() => open(view)}>
              重置筛选
            </button>
          </div>
        )}
        {result.isPending && (
          <div className="p-6 text-center text-xs text-muted-foreground">
            正在获取采集快照…
          </div>
        )}
        {data && (
          <>
            <OverviewSummary data={data} open={open} embedded />
            <RuntimeStrip data={data} open={open} embedded />
          </>
        )}
      </section>

      {/* Card 2: Active View Workspace */}
      {data && view === "runtime" && (
        <div className="min-w-0 space-y-2.5">
          <div className="rounded-xl border border-border bg-card px-3.5 py-2.5 shadow-[var(--shadow-card)]">
            {viewSwitcher}
          </div>
          {data.capacity && <CapacityPanel data={data} />}
          <MetricStoragePanel data={data} />
          <RuntimePanel data={data} open={open} />
        </div>
      )}
      {data && view === "devices" && (
        <DataTableCard label="设备采集状态" notice={viewSwitcher}>
          <DataTable
            key={view}
            {...shared}
            columns={deviceColumns(open, allowed)}
            data={data.devices}
            getRowId={(d) => d.id}
            emptyTitle="暂无在役或预下线设备"
          />
        </DataTableCard>
      )}
      {data && view === "tasks" && (
        <DataTableCard label="采集任务记录" notice={viewSwitcher}>
          <DataTable
            key={view}
            {...shared}
            columns={taskColumns(allowed)}
            data={data.tasks}
            getRowId={(t) => t.id}
            emptyTitle="暂无采集任务"
          />
        </DataTableCard>
      )}
      {data && view === "nodes" && (
        <DataTableCard label="卫星节点队列" notice={viewSwitcher}>
          <DataTable
            key={view}
            hideRefresh
            columns={satelliteColumns(open)}
            data={nodes}
            getRowId={(n) => n.id}
            searchPlaceholder="搜索卫星"
            emptyTitle="暂无已批准卫星"
          />
        </DataTableCard>
      )}
    </div>
  )
}
