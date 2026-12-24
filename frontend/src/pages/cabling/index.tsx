import { TraceButton } from "./trace"
import { lazy, Suspense, useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { Plus, ArrowLeft } from "lucide-react"
import { DataTable, DataTableCard, type ColumnDef } from "@/components/data-table"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { useAuth } from "@/stores/auth-context"
import { formatDateTime } from "@/lib/format"
import {
  cabList,
  type CabRows,
  type CabParams,
  type Frame,
  type CableRow,
  type End,
  type Face,
  type Core,
  type Connection,
} from "@/services/cabling"
import { CablingDialog, polarities, type Editor } from "./edit"

const headings = {
  frames: "配线架与 ODF",
  faces: "前后端面",
  cables: "跳线与主干",
  ends: "线缆插头",
  cores: "纤芯与芯对",
  connections: "插拔记录",
}
type View = keyof typeof headings
function Table<K extends View>({
  kind,
  columns,
  filters,
  initial,
  placeholder,
  pageActions,
  headerSlot,
}: {
  kind: K
  columns: ColumnDef<CabRows[K]>[]
  filters: CabParams
  initial: string
  placeholder: string
  pageActions?: React.ReactNode
  headerSlot?: React.ReactNode
}) {
  const [search, setSearch] = useState(initial)
  const term = useDebouncedValue(search.trim(), 250)
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const params = {
    ...filters,
    page: pagination.pageIndex + 1,
    page_size: pagination.pageSize,
    search: term,
  }
  const query = useQuery({
    queryKey: ["cabling", kind, params],
    queryFn: ({ signal }) => cabList(kind, params, signal),
  })
  return (
    <DataTableCard
      className="table-workspace-body"
      label={headings[kind]}
      pageTitle="配线资源"
      pageHelp="按端面登记物理连接。前后侧独立占用，内部映射需现场核对。"
      pageMeta={kind !== "frames" && kind !== "cables" && kind !== "connections" ? headings[kind] : undefined}
      pageActions={pageActions}
      notice={headerSlot}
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
        loading={query.isPending}
        error={query.error}
        onRefresh={() => query.refetch()}
        onRetry={() => query.refetch()}
        isRefreshing={query.isFetching}
        externalSearch={{
          value: search,
          onChange: (value) => {
            setSearch(value)
            setPagination((p) => ({ ...p, pageIndex: 0 }))
          },
        }}
        serverPagination={{ ...pagination, total: query.data?.total ?? 0, onChange: setPagination }}
        defaultPageSize={20}
        searchPlaceholder={placeholder}
        emptyTitle={"暂无" + headings[kind]}
        emptyDescription={
          kind === "frames"
            ? "登记配线架后可以逐口核对前后端面。"
            : kind === "cables"
              ? "登记线缆后可以分别连接 A 端和 B 端。"
              :"没有符合当前条件的记录。"
        }
      />
    </DataTableCard>
  )
}
function Meter({ count, total }: { count: number; total: number }) {
  return (
    <div className="space-y-1">
      <span className="text-xs tabular-nums">
        {count} / {total}
      </span>
      <div className="h-1 rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-primary"
          style={{ width: (100 * count) / total + "%" }}
        />
      </div>
    </div>
  )
}
const Bulk = lazy(() => import("./bulk"))
export default function Cabling() {
  const [url] = useSearchParams()
  return url.get("view") === "bulk" ? (
    <Suspense fallback={<p>加载批量作业…</p>}>
      <Bulk />
    </Suspense>
  ) : (
    <CablingLedger />
  )
}
function CablingLedger() {
  const [url, setURL] = useSearchParams()
  const raw = url.get("view") || "frames"
  const view: View =
    Object.hasOwn(headings, raw) && (raw !== "faces" || url.get("frame_id"))
      ? (raw as View)
      : "frames"
  const frame = url.get("frame_id") || undefined,
    cable = url.get("cable_id") || undefined,
    label = url.get("label") || ""
  const [editor, setEditor] = useState<Editor | null>(null)
  const { can } = useAuth()
  const manage = can("assets:cabling:manage")
  const tab = view === "faces" ? "frames" : view === "ends" || view === "cores" ? "cables" : view
  const options = {
    filters: { frame_id: frame, cable_id: cable },
    initial: url.get("search") || "",
  }
  const openFrame = (f: Frame) => setURL({ view: "faces", frame_id: f.id, label: f.code })
  const openCable = (c: CableRow, next: View) =>
    setURL({ view: next, cable_id: c.id, label: c.code })
  const frames: ColumnDef<Frame>[] = [
    {
      accessorKey: "code",
      header: "架号",
      cell: ({ row }) => (
        <button
          type="button"
          className="font-mono font-semibold text-primary hover:underline"
          onClick={() => openFrame(row.original)}
        >
          {row.original.code}
        </button>
      ),
    },
    { accessorKey: "name", header: "名称" },
    { id: "kind", header: "类型", accessorFn: (r) => (r.kind === "odf" ? "ODF" : "配线架") },
    { accessorKey: "location", header: "机房 / 机柜" },
    {
      id: "capacity",
      header: "盘位配置",
      accessorFn: (r) => r.trays + " 盘 × " + r.ports_per_tray + " 口",
    },
    { accessorKey: "connector", header: "接口" },
    {
      accessorKey: "mapped",
      header: "已核对端口",
      cell: ({ row: { original: r } }) => (
        <Meter count={r.mapped} total={r.trays * r.ports_per_tray} />
      ),
    },
    {
      accessorKey: "occupied",
      header: "已插端面",
      cell: ({ row: { original: r } }) => (
        <Meter count={r.occupied} total={2 * r.trays * r.ports_per_tray} />
      ),
    },
    {
      id: "actions",
      header: "操作",
      cell: ({ row }) => (
        <Button size="sm" variant="outline" onClick={() => openFrame(row.original)}>
          查看端面
        </Button>
      ),
    },
  ]
  const faces: ColumnDef<Face>[] = [
    {
      id: "trace",
      header: "路径",
      cell: ({ row }) => <TraceButton kind="face" id={row.original.id} />,
    },
    { accessorKey: "tray_no", header: "盘号" },
    { accessorKey: "port_no", header: "端口" },
    { id: "side", header: "端面", accessorFn: (r) => (r.side === "front" ? "前侧" : "后侧") },
    { accessorKey: "connector", header: "接口" },
    {
      id: "mapping",
      header: "内部映射",
      cell: ({ row: { original: r } }) => (
        <span className={r.polarity === "unknown" ? "text-muted-foreground" : ""}>
          {polarities[r.polarity]}
          {r.polarity !== "unknown" && r.lanes > 1 && " · " + r.lanes + " 芯"}
        </span>
      ),
    },
    {
      id: "plug",
      header: "物理连接",
      cell: ({ row: { original: r } }) => (
        <Badge variant={r.connection_id ? "secondary" : "outline"}>{r.end_label || "未插接"}</Badge>
      ),
    },
    { id: "evidence", header: "核对依据", accessorFn: (r) => r.evidence || "—" },
    {
      id: "actions",
      header: "操作",
      cell: ({ row: { original: r } }) =>
        manage && r.port_id ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setEditor({
                kind: "mapping",
                target: "ports",
                id: r.port_id!,
                label: r.label,
                version: r.version,
                polarity: r.polarity,
              })
            }
          >
            核对映射
          </Button>
        ) : null,
    },
  ]
  const cables: ColumnDef<CableRow>[] = [
    {
      accessorKey: "code",
      header: "线缆编号",
      cell: ({ row }) => (
        <button
          type="button"
          className="font-mono font-semibold text-primary hover:underline"
          onClick={() => openCable(row.original, "ends")}
        >
          {row.original.code}
        </button>
      ),
    },
    { id: "kind", header: "类型", accessorFn: (r) => (r.kind === "trunk" ? "主干" : "跳线") },
    { accessorKey: "media", header: "介质" },
    {
      id: "spec",
      header: "长度 / 纤芯",
      accessorFn: (r) =>
        r.length_m + " m" + (r.connector_a === "RJ45" ? "" : " · " + r.core_count + " 芯"),
    },
    {
      id: "connector",
      header: "A 端 → B 端",
      accessorFn: (r) => r.connector_a + " → " + r.connector_b,
    },
    {
      id: "mapping",
      header: "极性",
      accessorFn: (r) => (r.connector_a === "RJ45" ? "—" : polarities[r.polarity]),
    },
    {
      accessorKey: "occupied",
      header: "已插接",
      cell: ({ row: { original: r } }) => (
        <Meter count={r.occupied} total={r.core_count / r.width_a + r.core_count / r.width_b} />
      ),
    },
    {
      id: "actions",
      header: "操作",
      cell: ({ row: { original: r } }) => (
        <div className="flex gap-1">
          <Button size="sm" variant="outline" onClick={() => openCable(r, "ends")}>
            查看插头
          </Button>
          {r.connector_a !== "RJ45" && (
            <>
              <Button size="sm" variant="ghost" onClick={() => openCable(r, "cores")}>
                纤芯
              </Button>
              {manage && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    setEditor({
                      kind: "mapping",
                      target: "cables",
                      id: r.id,
                      version: r.version,
                      label: r.code,
                      polarity: r.polarity,
                    })
                  }
                >
                  核对极性
                </Button>
              )}
            </>
          )}
        </div>
      ),
    },
  ]
  const ends: ColumnDef<End>[] = [
    {
      id: "trace",
      header: "路径",
      cell: ({ row: { original: e } }) => (
        <div className="flex items-center gap-2">
          <TraceButton kind="end" id={e.id} />
          {can("work-orders:plan") && can("work-orders:change") && (
            <Link
              className="text-xs text-primary hover:underline"
              to="/work-orders/new?task_type=cabling.change"
              state={{ cableEnd: e, returnTo: "/assets/cabling?" + url.toString() }}
            >
              线路工单
            </Link>
          )}
        </div>
      ),
    },
    { accessorKey: "label", header: "插头编号" },
    {
      id: "claims",
      header: "工单占用",
      accessorFn: (r) =>
        [
          r.reserved > 0 && "预占 " + r.reserved,
          r.in_use > 0 && "使用 " + r.in_use,
          r.pending_release > 0 && "待释放 " + r.pending_release,
        ]
          .filter(Boolean)
          .join(" · ") || "无",
    },
    { accessorKey: "connector", header: "接口" },
    {
      id: "range",
      header: "本端通道",
      accessorFn: (r) =>
        r.lanes === 1 ? String(r.first_lane) : r.first_lane + "–" + (r.first_lane + r.lanes - 1),
    },
    {
      id: "status",
      header: "物理状态",
      cell: ({ row }) => (
        <Badge variant={row.original.connection_id ? "secondary" : "outline"}>
          {row.original.connection_id ? "已插接" : "未插接"}
        </Badge>
      ),
    },
    { id: "where", header: "端面位置", accessorFn: (r) => r.face_label || "—" },
    {
      id: "actions",
      header: "操作",
      cell: ({ row: { original: r } }) =>
        r.reserved || r.in_use ? (
          <span className="text-xs text-muted-foreground">工单控制中</span>
        ) : r.connection_id ? (
          can("assets:cabling:disconnect") && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEditor({ kind: "disconnect", end: r })}
            >
              拔出
            </Button>
          )
        ) : (
          can("assets:cabling:connect") && (
            <Button size="sm" onClick={() => setEditor({ kind: "connect", end: r })}>
              插接
            </Button>
          )
        ),
    },
  ]
  const cores: ColumnDef<Core>[] = [
    { accessorKey: "code", header: "线缆编号" },
    { accessorKey: "core_no", header: "芯号" },
    {
      id: "pair",
      header: "芯对",
      accessorFn: (r) => (r.pair_no ? "第 " + r.pair_no + " 对" : "未分对"),
    },
    { accessorKey: "a_channel", header: "A 端通道" },
    { id: "b", header: "B 端通道", accessorFn: (r) => r.b_channel ?? "未知 · 停止追踪" },
  ]
  const history: ColumnDef<Connection>[] = [
    {
      id: "trace",
      header: "路径",
      cell: ({ row }) => (
        <TraceButton kind="end" id={row.original.end_id} at={row.original.connected_at} />
      ),
    },
    { accessorKey: "end_label", header: "线缆 / 插头" },
    {
      id: "work",
      header: "关联工单",
      cell: ({ row: { original: r } }) =>
        !r.connect_order_id && !r.disconnect_order_id ? (
          "—"
        ) : (
          <div className="flex gap-2">
            {(
              [
                ["插接", r.connect_order_id],
                ["拔出", r.disconnect_order_id],
              ] as const
            ).map(
              ([label, order]) =>
                order &&
                (can("work-orders:read") ? (
                  <Link
                    className="text-primary hover:underline"
                    key={label}
                    to={"/work-orders/" + order}
                  >
                    {label}工单
                  </Link>
                ) : (
                  <span key={label}>{label}工单</span>
                )),
            )}
          </div>
        ),
    },
    {
      accessorKey: "face_label",
      header: "端面位置",
      cell: ({ row: { original: r } }) =>
        !r.disconnected_at && r.device_port_id && can("assets:devices:read") ? (
          <Link className="text-primary hover:underline" to={"/assets/ports/" + r.device_port_id}>
            {r.face_label}
          </Link>
        ) : (
          r.face_label
        ),
    },
    {
      id: "status",
      header: "连接状态",
      accessorFn: (r) => (r.disconnected_at ? "已拔出" : "已插接"),
    },
    {
      id: "start",
      header: "插接时间",
      accessorFn: (r) => formatDateTime(r.connected_at, "yyyy-MM-dd HH:mm:ss"),
    },
    { accessorKey: "evidence", header: "插接依据" },
    {
      id: "end",
      header: "拔出时间",
      accessorFn: (r) =>
        r.disconnected_at ? formatDateTime(r.disconnected_at, "yyyy-MM-dd HH:mm:ss") : "—",
    },
    { id: "note", header: "拔出依据", accessorFn: (r) => r.removal_note || "—" },
  ]
  const pageActions = (
    <>
      <Button size="sm" variant="outline" onClick={() => setURL({ view: "bulk"})}>
        批量作业
      </Button>
      {manage && (
        <>
          <Button size="sm" variant="outline" onClick={() => setEditor({ kind: "frame"})}>
            <Plus />
            新增配线架
          </Button>
          <Button size="sm" onClick={() => setEditor({ kind: "cable"})}>
            <Plus />
            登记线缆
          </Button>
        </>
      )}
    </>
  )
  const headerSlot = (
    <div className="flex flex-wrap items-center gap-2">
      <Tabs value={tab} onValueChange={(next) => setURL({ view: String(next) })}>
        <TabsList className="max-w-full">
          <TabsTrigger value="frames">配线架与 ODF</TabsTrigger>
          <TabsTrigger value="cables">线缆</TabsTrigger>
          <TabsTrigger value="connections">插拔记录</TabsTrigger>
        </TabsList>
      </Tabs>
      {(frame || cable) && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-2 py-1 text-sm">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setURL({ view: frame ? "frames" : "cables" })}
          >
            <ArrowLeft />
            返回列表
          </Button>
          <strong className="mr-auto break-all font-mono">{label}</strong>
          {view === "connections" ? (
            <Button variant="outline" size="sm" onClick={() => setURL({ view: "connections" })}>
              全部记录
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setURL({ ...Object.fromEntries(url), view: "connections" })}
            >
              本项插拔记录
            </Button>
          )}
        </div>
      )}
    </div>
  )
  return (
    <div className="table-workspace flex min-w-0 flex-col gap-3">
      {view === "frames" && (
        <Table
          key="frames"
          {...options}
          pageActions={pageActions}
          headerSlot={headerSlot}
          kind="frames"
          columns={frames}
          placeholder="搜索架号、名称、机房或机柜"
        />
      )}
      {view === "faces" && (
        <Table
          key={view + frame}
          {...options}
          pageActions={pageActions}
          headerSlot={headerSlot}
          kind="faces"
          columns={faces}
          placeholder="搜索盘号、端面或线缆"
        />
      )}
      {view === "cables" && (
        <Table
          key="cables"
          {...options}
          pageActions={pageActions}
          headerSlot={headerSlot}
          kind="cables"
          columns={cables}
          placeholder="搜索线缆编号、介质或接口"
        />
      )}
      {view === "ends" && (
        <Table
          key={view + cable}
          {...options}
          pageActions={pageActions}
          headerSlot={headerSlot}
          kind="ends"
          columns={ends}
          placeholder="搜索插头或端面位置"
        />
      )}
      {view === "cores" && (
        <Table
          key={view + cable}
          {...options}
          pageActions={pageActions}
          headerSlot={headerSlot}
          kind="cores"
          columns={cores}
          placeholder="搜索线缆或芯号"
        />
      )}
      {view === "connections" && (
        <Table
          key={url.toString()}
          {...options}
          pageActions={pageActions}
          headerSlot={headerSlot}
          kind="connections"
          columns={history}
          placeholder="搜索线缆、端面或依据"
        />
      )}
      {editor && <CablingDialog editor={editor} close={() => setEditor(null)} />}
    </div>
  )
}
