import { useState } from "react"
import { PlatformAlerts } from "./platform-alerts"
import { Link } from "react-router-dom"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { RefreshCw } from "lucide-react"
import { DataTable } from "@/components/data-table"
import { Button } from "@/components/ui/button"
import { NativeSelect } from "@/components/ui/native-select"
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
      <div className="flex flex-wrap gap-2">
        <NativeSelect
          aria-label="状态筛选"
          value={params.filter}
          onChange={(e) => update({ filter: e.target.value })}
        >
          <option value="">全部状态</option>
          {Object.entries(options).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="采集节点"
          className="max-w-48"
          value={params.node}
          onChange={(e) => update({ node: e.target.value })}
        >
          <option value="">全部节点</option>
          <option value="center">中心</option>
          {nodes.map((n) => (
            <option key={n.id} value={n.id}>
              {n.name}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="采集能力"
          value={params.capability}
          onChange={(e) => update({ capability: e.target.value as Capability | "" })}
        >
          <option value="">全部能力</option>
          {Object.entries(capabilities).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </NativeSelect>
      </div>
    ),
  }
  return (
    <div className="grid min-w-0 grid-cols-12 gap-4 p-3 tabular-nums md:p-5">
      <header className="col-span-12 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">采集运维工作台</h1>
          <p className="mt-1 text-xs text-muted-foreground">
            中心与卫星全局统计 · 每 30 秒刷新
            {data && " · 更新于 " + formatDateTime(data.at, "MM-dd HH:mm:ss")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect
            aria-label="任务时间范围"
            value={params.minutes}
            onChange={(e) => update({ minutes: Number(e.target.value) })}
          >
            <option value={15}>近 15 分钟</option>
            <option value={60}>近 1 小时</option>
            <option value={360}>近 6 小时</option>
            <option value={1440}>近 24 小时</option>
          </NativeSelect>
          <Button
            variant="outline"
            size="sm"
            disabled={result.isFetching}
            onClick={() => void result.refetch()}
          >
            <RefreshCw className={result.isFetching ? "animate-spin" : ""} />
            刷新
          </Button>
        </div>
      </header>
      {result.isError && (
        <div
          role="alert"
          className="col-span-12 rounded-md border border-destructive p-3 text-sm text-destructive"
        >
          {denied
            ? "权限不足，请检查采集工作台和设备读取权限"
            : getErrorMessage(result.error, "读取失败，请重试")}
          {data && " · 当前显示上次成功结果"}
          <button className="ml-3 underline" onClick={() => open(view)}>
            重置筛选
          </button>
        </div>
      )}
      {result.isPending && (
        <div className="col-span-12 p-8 text-center text-muted-foreground">正在获取采集快照…</div>
      )}
      {data && (
        <div className="col-span-12 min-w-0 space-y-4">
          {can("collection:incidents") && <PlatformAlerts />}
          <OverviewSummary data={data} open={open} />
          <RuntimeStrip data={data} open={open} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="grid grid-cols-2 rounded-lg bg-muted sm:inline-flex p-1">
              {(Object.keys(views) as View[]).map((key) => (
                <button
                  key={key}
                  aria-pressed={view === key}
                  className="rounded-md px-3 py-1.5 text-sm text-muted-foreground aria-pressed:bg-card aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-sm"
                  onClick={() => open(key)}
                >
                  {views[key]}
                </button>
              ))}
            </div>
            <div className="flex gap-4 text-sm text-primary">
              {can("collection:satellites") && <Link to="/collection/satellites">卫星管理</Link>}
              {can("collection:operations") && <Link to="/collection/operations">卫星运维</Link>}
            </div>
          </div>
          {view === "runtime" && data.capacity && <CapacityPanel data={data} />}
          {view === "runtime" && <MetricStoragePanel data={data} />}
          {view === "runtime" && <RuntimePanel data={data} open={open} />}
          {view === "devices" && (
            <DataTable
              key={view}
              {...shared}
              columns={deviceColumns(open, allowed)}
              data={data.devices}
              getRowId={(d) => d.id}
              emptyTitle="暂无在役或预下线设备"
            />
          )}
          {view === "tasks" && (
            <p className="text-xs text-muted-foreground">
              输入完整任务 ID 可跨时间范围查询在线记录和归档，其他筛选条件继续生效。
            </p>
          )}
          {view === "tasks" && (
            <DataTable
              key={view}
              {...shared}
              columns={taskColumns(allowed)}
              data={data.tasks}
              getRowId={(t) => t.id}
              emptyTitle="暂无采集任务"
            />
          )}
          {view === "nodes" && (
            <DataTable
              key={view}
              hideRefresh
              columns={satelliteColumns(open)}
              data={nodes}
              getRowId={(n) => n.id}
              toolbarTitle="近 31 次心跳 · 离线保留最后上报值"
              searchPlaceholder="搜索卫星"
              emptyTitle="暂无已批准卫星"
            />
          )}
        </div>
      )}
    </div>
  )
}
