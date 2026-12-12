import { serialFromLabel, validateSerialLabel } from "@/components/receiving/serial-label"
import { BarcodeScanButton } from "@/components/barcode-scanner"
import { useMemo, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useConfirm } from "@/components/common/confirm-dialog"
import { PageHeader } from "@/components/common/page-header"
import { DataTable, type ColumnDef } from "@/components/data-table"
import { AssetLocationPicker } from "@/components/receiving/asset-location-picker"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { getErrorMessage } from "@/lib/api-error"
import { notify } from "@/lib/notify"
import { formatDateTime } from "@/lib/format"
import type { AssetLocationInput } from "@/services/receiving-metadata"
import { stocktakes, type StocktakeSummary } from "@/services/stocktakes"
import { mountsService } from "@/services/work-orders"
import { useAuth } from "@/stores/auth-context"

const states = { open: "扫码中", counted: "待复核", reviewed: "已复核" }
const movementNames: Record<string, string> = {
  stocktake_transfer: "盘点库位调拨",
  receipt_stored: "验收入库",
  install: "领料装机",
  remove: "拆件入库",
  warranty_replenish: "厂商补件入库",
}
const statuses = { present: "范围内已扫", misplaced: "位置不符", unknown: "未登记硬盘" }
const columns: ColumnDef<StocktakeSummary>[] = [
  {
    accessorKey: "number",
    header: "盘点单",
    cell: ({ row }) => (
      <Link className="text-primary" to={"/assets/stocktakes/" + row.original.id}>
        {row.original.number}
      </Link>
    ),
  },
  { accessorKey: "location_name", header: "盘点范围" },
  { accessorKey: "state", header: "状态", cell: ({ row }) => states[row.original.state] },
  {
    accessorKey: "created_at",
    header: "开始时间",
    cell: ({ row }) => formatDateTime(row.original.created_at),
  },
]
function StocktakeList() {
  const { can } = useAuth(),
    navigate = useNavigate()
  const [location, setLocation] = useState<AssetLocationInput | null>(null),
    [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const query = useQuery({
    queryKey: ["stocktakes", pagination],
    queryFn: ({ signal }) => stocktakes.list(pagination.pageIndex + 1, pagination.pageSize, signal),
  })
  const create = useMutation({
    mutationFn: ({ loc, key }: { loc: AssetLocationInput; key: string }) =>
      stocktakes.create(loc, key),
    onSuccess: (r) => navigate("/assets/stocktakes/" + r.data.id),
  })
  const [createKey, setCreateKey] = useState(() => crypto.randomUUID())
  return (
    <div className="grid grid-cols-12 gap-4">
      <div className="col-span-12">
        <PageHeader
          title="库房硬盘盘点"
          actions={
            <Button nativeButton={false} render={<Link to="/assets/components" />} variant="outline">
              组件台账
            </Button>
          }
        />
      </div>
      {can("assets:components:count") && (
        <section className="col-span-12 space-y-2 rounded-lg border p-4">
          <h2 className="font-medium">新建盘点</h2>
          <AssetLocationPicker
            value={location}
            onChange={(v) => {
              setLocation(v)
              setCreateKey(crypto.randomUUID())
            }}
            disabled={create.isPending}
          />
          <p className="text-sm text-muted-foreground">仅选库房时包含其下全部库位。</p>
          <Button
            disabled={!location || create.isPending}
            onClick={() => location && create.mutate({ loc: location, key: createKey })}
          >
            开始盘点
          </Button>
          {create.error && <p role="alert">{getErrorMessage(create.error)}</p>}
        </section>
      )}
      <section className="col-span-12">
        <DataTable
          columns={columns}
          data={query.data?.data.items ?? []}
          loading={query.isLoading}
          error={query.error}
          onRetry={() => query.refetch()}
          toolbarTitle="历史盘点单"
          hideSearch
          getRowId={(r) => r.id}
          serverPagination={{
            ...pagination,
            total: query.data?.data.total ?? 0,
            onChange: setPagination,
          }}
        />
      </section>
    </div>
  )
}

type Entry = { id: string; label: string; status: string; detail: string; source?: string }
const entryColumns: ColumnDef<Entry>[] = [
  { accessorKey: "label", header: "硬盘 SN / 编码" },
  { accessorKey: "status", header: "状态" },
  {
    accessorKey: "detail",
    header: "明细",
    cell: ({ row }) =>
      row.original.source ? (
        <Link className="text-primary" to={row.original.source}>
          {row.original.detail}
        </Link>
      ) : (
        row.original.detail
      ),
  },
]
const views = {
  snapshot: "应盘快照",
  scans: "扫码记录",
  differences: "复核差异",
  movements: "期间流水",
  debts: "厂商欠件",
}
type View = keyof typeof views
function CountSheet({ id }: { id: string }) {
  const { can } = useAuth(),
    client = useQueryClient(),
    navigate = useNavigate(),
    confirm = useConfirm()
  const [label, setLabel] = useState(""),
    [view, setView] = useState<View>("snapshot"),
    [feedback, setFeedback] = useState("")
  const key = ["stocktake", id]
  const q = useQuery({ queryKey: key, queryFn: ({ signal }) => stocktakes.detail(id, signal) })
  const data = q.data?.data
  const command = useMutation({
    mutationFn: async (input: {
      action: "discard" | "scan" | "finish" | "review" | "reopen" | "order"
      label?: string
      key: string
    }) => {
      if (input.action === "order") {
        const r = await mountsService.create({ stocktake_id: id }, input.key)
        return { order: r.data.id }
      }
      if (input.action === "discard") {
        await stocktakes.discard(id, input.label!, input.key)
        return { action: input.action }
      }
      if (input.action === "scan") {
        const r = await stocktakes.scan(id, input.label!, input.key)
        return { scan: r.data }
      }
      await stocktakes.transition(id, input.action, data!.version, input.key)
      return { action: input.action }
    },
    onError: () => {
      void client.invalidateQueries({ queryKey: key })
    },
    onSuccess: async (result) => {
      if (result.scan) {
        setLabel("")
        setFeedback(result.scan.label + " · " + statuses[result.scan.status])
        setView("scans")
      }
      if (result.action === "reopen") {
        setView("scans")
        setFeedback("")
      }
      if (result.action === "discard") setFeedback("已撤回误扫记录")
      if (result.action === "finish") setView("differences")
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: ["stocktakes"] }),
      ])
      if (result.action === "review") notify.success("盘点复核已确认")
      if (result.order) {
        notify.success("纠正工单已生成")
        navigate("/work-orders/" + result.order)
      }
    },
  })
  const rows = useMemo((): Entry[] => {
    if (!data) return []
    if (view === "snapshot")
      return data.snapshot.map((d) => ({
        id: d.id,
        label: d.serial || d.code,
        status: d.kind === "stored" ? "可用" : "隔离留存",
        detail: d.code,
      }))
    if (view === "scans")
      return data.scans.map((s) => ({
        id: s.id,
        label: s.label,
        status: statuses[s.status],
        detail: formatDateTime(s.updated_at),
      }))
    if (view === "differences")
      return (data.review.differences ?? []).map((d, i) => ({
        id: String(i),
        label: d.label,
        status: d.reason,
        detail: d.misplacement
          ? `账面：${d.misplacement.source_path}；实盘：${d.misplacement.observed.path}`
          : "第 " + (i + 1) + " 项",
      }))
    if (view === "movements")
      return (data.review.movements ?? []).map((m) => ({
        id: m.id,
        label: m.label,
        status: m.incoming ? "进入范围" : "离开范围",
        source:
          m.order_id && can("work-orders:read")
            ? "/work-orders/" + m.order_id
            : m.receipt_id && can("receipts:read")
              ? "/receipts/" + m.receipt_id
              : undefined,
        detail:
          (movementNames[m.event_type] ?? m.event_type) + " · " + formatDateTime(m.recorded_at),
      }))
    return data.opening_debt
      .map((d) => ({ id: d.id, label: d.installed_code, status: "期初待补", detail: d.vendor }))
      .concat(
        (data.review.outstanding ?? []).map((d) => ({
          id: "end" + d.id,
          label: d.installed_code,
          status: "截止时待补",
          detail: d.vendor,
        })),
      )
  }, [data, view, can])
  if (q.isError)
    return (
      <p role="alert">
        {getErrorMessage(q.error)} <Button onClick={() => q.refetch()}>重试</Button>
      </p>
    )
  if (!data) return <p>正在加载盘点单…</p>
  const canCount = can("assets:components:count"),
    canReview = can("assets:components:count-review")
  const run = (action: "finish" | "review" | "reopen" | "order") =>
    command.mutate({ action, key: crypto.randomUUID() })
  return (
    <div className="space-y-4">
      <PageHeader
        title={data.location_name + " · 硬盘盘点"}
        description={[
          data.number,
          states[data.state],
          data.finished_at && "流水截止 " + formatDateTime(data.finished_at),
        ]
          .filter(Boolean)
          .join(" · ")}
        actions={
          <Button variant="outline" nativeButton={false} render={<Link to="/assets/stocktakes" />}>
            盘点列表
          </Button>
        }
      />
      <p>
        期初可用 {data.snapshot.filter((p) => p.kind === "stored").length} 件 · 隔离{" "}
        {data.snapshot.filter((p) => p.kind === "quarantined").length} 件 · 厂商待补{" "}
        {data.opening_debt.length} 件
      </p>
      {data.state === "open" && canCount && (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (label.trim() && !command.isPending)
              command.mutate({ action: "scan", label: label.trim(), key: crypto.randomUUID() })
          }}
        >
          <Input
            className="w-auto"
            aria-label="硬盘 SN 或内部编码"
            placeholder="扫描硬盘 SN 或内部编码"
            value={label}
            maxLength={128}
            onChange={(e) => setLabel(e.target.value)}
            autoFocus
            readOnly={command.isPending}
          />
          <BarcodeScanButton
            disabled={command.isPending}
            title="扫描硬盘标签"
            description="扫描硬盘 SN 或内部编码，核对后点击「登记扫码」。"
            validate={text => validateSerialLabel(text, "硬盘 SN 或内部编码")}
            onScan={text => setLabel(serialFromLabel(text))}
          />
          <Button type="submit" disabled={!label.trim() || command.isPending}>
            登记扫码
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={command.isPending || !!label.trim()}
            onClick={() => run("finish")}
          >
            结束扫码并核对流水
          </Button>
        </form>
      )}
      <p aria-live="polite">{feedback}</p>
      {data.state === "counted" && canReview && (
        <div className="flex gap-2">
          <Button disabled={command.isPending} onClick={() => run("review")}>
            确认复核（{data.review.differences.length} 项差异）
          </Button>
          <Button variant="outline" disabled={command.isPending} onClick={() => run("reopen")}>
            返回扫码
          </Button>
        </div>
      )}
      {data.state === "reviewed" &&
        (data.order_id
          ? can("work-orders:read") && (
              <Link className="text-primary" to={"/work-orders/" + data.order_id}>
                查看纠正工单
              </Link>
            )
          : canReview &&
            can("work-orders:plan") &&
            data.review.differences.length > 0 && (
              <Button disabled={command.isPending} onClick={() => run("order")}>
                生成纠正工单
              </Button>
            ))}
      {command.error && <p role="alert">{getErrorMessage(command.error)}</p>}
      <Tabs value={view} onValueChange={(v) => setView(v as View)}>
        <TabsList className="h-auto flex-wrap">
          {(Object.keys(views) as View[])
            .filter((v) => data.state !== "open" || (v !== "differences" && v !== "movements"))
            .map((v) => (
              <TabsTrigger key={v} value={v}>
                {views[v]}
              </TabsTrigger>
            ))}
        </TabsList>
      </Tabs>
      <DataTable
        key={view}
        columns={
          view === "scans" && data.state === "open" && canCount
            ? [
                ...entryColumns,
                {
                  id: "discard",
                  header: "操作",
                  cell: ({ row }) => (
                    <Button
                      variant="link"
                      disabled={command.isPending}
                      onClick={async () => {
                        if (
                          await confirm({
                            title: "撤回误扫记录？",
                            description: row.original.label,
                          })
                        ) {
                          command.mutate({
                            action: "discard",
                            label: row.original.id,
                            key: crypto.randomUUID(),
                          })
                        }
                      }}
                    >
                      撤回误扫
                    </Button>
                  ),
                },
              ]
            : entryColumns
        }
        data={rows}
        getRowId={(r) => r.id}
        toolbarTitle={views[view]}
      />
    </div>
  )
}
export default function StocktakesPage() {
  const { id } = useParams()
  return id ? <CountSheet key={id} id={id} /> : <StocktakeList />
}
