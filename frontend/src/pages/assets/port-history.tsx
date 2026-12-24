import { useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { DataTable, DataTableCard, type ColumnDef } from "@/components/data-table"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { useAuth } from "@/stores/auth-context"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { formatDateTime } from "@/lib/format"
import { portHistory, type PortHistoryRow } from "@/services/port-ledger"

function Order({ id, number }: { id?: string; number: string }) {
  const { can } = useAuth()
  if (!id) return <span className="text-muted-foreground">无关联工单</span>
  return can("work-orders:read") ? (
    <Link className="text-primary hover:underline" to={"/work-orders/" + id}>
      {number}
    </Link>
  ) : (
    <span>{number}</span>
  )
}

function PortConnections({ id }: { id: string }) {
  const { can } = useAuth()
  return can("assets:cabling:read") ? (
    <Link
      className="text-xs text-primary hover:underline"
      to={"/assets/cabling?view=connections&search=" + id}
    >
      插拔记录
    </Link>
  ) : null
}

const columns: ColumnDef<PortHistoryRow>[] = [
  {
    accessorKey: "port_name",
    header: "端口 / 设备",
    cell: ({ row: { original: r } }) => (
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <strong className="font-mono">{r.port_name}</strong>
          <PortConnections id={r.port_id} />
          <Badge variant="outline">{r.kind === "module" ? "光模块" : "通道 " + r.number}</Badge>
        </div>
        <div className="text-xs text-muted-foreground">
          {r.asset_code} · {r.slot_key || (r.part_item_id ? "槽位未知" : "机身固定口")}
        </div>
      </div>
    ),
  },
  {
    accessorKey: "valid_from",
    header: "端口或模块有效期",
    cell: ({ row: { original: r } }) => (
      <div className="text-xs tabular-nums">
        <p>起 {formatDateTime(r.valid_from, "yyyy-MM-dd HH:mm:ss")}</p>
        <p className="mt-1 text-muted-foreground">
          {r.valid_until ? "止 " + formatDateTime(r.valid_until, "yyyy-MM-dd HH:mm:ss") : "至今"}
        </p>
      </div>
    ),
  },
  {
    accessorKey: "part_code",
    header: "组件 / SN",
    cell: ({ row: { original: r } }) =>
      r.part_item_id ? (
        <div>
          {r.part_code}
          <p className="font-mono text-xs text-muted-foreground">{r.part_sn || "SN 待补录"}</p>
        </div>
      ) : (
        "机身"
      ),
  },
  {
    accessorKey: "wwpn",
    header: "WWPN / MAC",
    cell: ({ row: { original: r } }) =>
      r.kind === "module" ? (
        "—"
      ) : (
        <div className="font-mono">
          {r.wwpn || "未知"}
          <p className="text-xs text-muted-foreground">{r.mac || "未知"}</p>
        </div>
      ),
  },
  {
    accessorKey: "module_sn",
    header: "模块 SN",
    cell: ({ row }) => row.original.module_sn || "未知",
  },
  {
    accessorKey: "source",
    header: "核对来源 / 时间",
    cell: ({ row: { original: r } }) =>
      r.kind === "module" ? (
        "安装记录"
      ) : r.observed_at ? (
        <div>
          {r.source} · v{r.record_version}
          <p className="text-xs text-muted-foreground">{formatDateTime(r.observed_at)}</p>
        </div>
      ) : (
        "未核对"
      ),
  },
  {
    accessorKey: "start_order",
    header: "安装工单",
    cell: ({ row: { original: r } }) => <Order id={r.start_order_id} number={r.start_order} />,
  },
  {
    accessorKey: "end_order",
    header: "拆除工单",
    cell: ({ row: { original: r } }) => <Order id={r.end_order_id} number={r.end_order} />,
  },
  {
    accessorKey: "port_id",
    header: "端口 UUID",
    cell: ({ row }) => <span className="select-all font-mono text-xs">{row.original.port_id}</span>,
  },
]

export default function PortHistory() {
  const { can } = useAuth()
  const [url] = useSearchParams()
  const [search, setSearch] = useState(url.get("search") ?? "")
  const [instant, setInstant] = useState("")
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const term = useDebouncedValue(search.trim(), 250)
  const time = useDebouncedValue(instant, 350)
  const asOf = time ? new Date(time) : null
  const params = {
    page: pagination.pageIndex + 1,
    page_size: pagination.pageSize,
    search: term,
    as_of: asOf && Number.isFinite(asOf.getTime()) ? asOf.toISOString() : undefined,
  }
  const query = useQuery({
    queryKey: ["port-ledger", "history", params],
    queryFn: async ({ signal }) => (await portHistory(params, signal)).data,
  })
  function resetPage() {
    setPagination((p) => ({ ...p, pageIndex: 0 }))
  }
  return (
    <div className="table-workspace flex min-w-0 flex-col gap-3">
      <DataTableCard
        className="table-workspace-body"
        label={instant ? "指定时刻的有效记录": "端口与光模块记录"}
        pageTitle="端口历史"
        pageHelp="默认显示全部核对版本与模块安装。指定本地时间后，仅显示当时有效的端口、模块及截至该时刻的最后一次核对。"
        pageMeta={instant ? "指定时刻的有效记录": undefined}
        pageActions={
          can("assets:devices:read") && (
            <Link className="text-sm text-primary hover:underline" to="/assets/ports">
              当前台账
            </Link>
          )
        }
        error={query.error}
        hasData={Boolean(query.data)}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      >
        <DataTable
          viewport={{
            mode: "fill",
            mobileContent: true,
            pending: query.isFetching,
            queryKey: JSON.stringify(params),
          }}
          columns={columns}
          data={query.data?.items ?? []}
          getRowId={(r) => r.id}
          externalSearch={{
            value: search,
            onChange: (v) => {
              setSearch(v)
              resetPage()
            },
          }}
          searchTrailing={
            <>
              <div className="flex items-center gap-2">
                <label className="shrink-0 text-xs font-medium text-muted-foreground" htmlFor="port-as-of ">
                  回看时间
                </label>
                <Input
                  type="datetime-local"
                  step="1"
                  id="port-as-of "
                  className="h-8 w-auto min-w-0 max-w-full text-xs"
                  value={instant}
                  onChange={(e) => {
                    setInstant(e.target.value)
                    resetPage()
                  }}
                />
              </div>
              {instant && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setInstant("")
                    resetPage()
                  }}
                >
                  全部时间
                </Button>
              )}
            </>
          }
          serverPagination={{ ...pagination, total: query.data?.total ?? 0, onChange: setPagination }}
          defaultPageSize={20}
          isFiltered={Boolean(search.trim() || instant)}
          onResetFilters={() => {
            setInstant("")
            setSearch("")
            resetPage()
          }}
          searchPlaceholder="搜索设备、端口、WWPN、组件 SN 或工单号"
          loading={query.isPending}
          error={query.error}
          onRefresh={() => query.refetch()}
          onRetry={() => query.refetch()}
          isRefreshing={query.isFetching}
          emptyTitle="没有匹配的历史记录"
        />
      </DataTableCard>
    </div>
  )
}
