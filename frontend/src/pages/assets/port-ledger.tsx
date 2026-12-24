import { useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { Download, FileText, Upload } from "lucide-react"
import { useConfirm } from "@/components/common/confirm-dialog"
import { DataTable, DataTableCard, type ColumnDef } from "@/components/data-table"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { getErrorMessage } from "@/lib/api-error"
import { formatDateTime } from "@/lib/format"
import { notify } from "@/lib/notify"
import {
  ledger,
  exportRow,
  type PortLedgerRow,
  portStates,
  stateLabels,
} from "@/services/port-ledger"
import { createIdempotencyKey } from "@/services/receiving-metadata"
import { useAuth } from "@/stores/auth-context"

const columns: ColumnDef<PortLedgerRow>[] = [
  {
    accessorKey: "port_name",
    header: "物理端口",
    cell: ({ row: { original: r } }) => (
      <Link
        className="font-mono font-semibold text-primary hover:underline"
        to={"/assets/ports/" + r.port_id}
      >
        {r.port_name}
      </Link>
    ),
  },
  {
    accessorKey: "number",
    header: "通道 / Index",
    cell: ({ row: { original: r } }) => (
      <span className="font-mono">
        {r.number} / {r.port_index ?? "未知"}
      </span>
    ),
  },
  {
    accessorKey: "asset_code",
    header: "设备 / SN",
    cell: ({ row: { original: r } }) => (
      <div>
        <Link className="text-primary hover:underline" to={"/assets/devices/" + r.device_id}>
          {r.asset_code}
        </Link>
        <div className="font-mono text-xs text-muted-foreground">{r.serial_number}</div>
      </div>
    ),
  },
  { id: "slot", header: "槽位", accessorFn: (r) => r.slot_key || "机身固定口" },
  { accessorKey: "protocol", header: "协议" },
  ...portStates.map(([key, header]): ColumnDef<PortLedgerRow> => ({
    id: key,
    header,
    accessorFn: (r) => stateLabels[r[key]],
    cell: ({ row }) => (
      <span className={row.original[key] === "unknown" ? "text-muted-foreground" : "font-medium"}>
        {stateLabels[row.original[key]]}
      </span>
    ),
  })),
  { id: "location", header: "机柜 / 库位", accessorFn: (r) => r.location_path || "未登记" },
  { id: "wwpn", header: "WWPN", accessorFn: (r) => r.wwpn || "未知" },
  { id: "mac", header: "MAC", accessorFn: (r) => r.mac || "未知" },
  {
    id: "installed-module",
    header: "在位模块 SN",
    accessorFn: (r) => r.installed_module_sn || (r.module_item_id ? "待补录" : "未关联"),
  },
  { id: "module", header: "核对模块 SN", accessorFn: (r) => r.module_sn || "未知" },
  {
    id: "observed",
    header: "核对时间",
    accessorFn: (r) => (r.observed_at ? formatDateTime(r.observed_at) : "未核对"),
  },
]

export default function PortLedger() {
  const { can } = useAuth()
  const [search, setSearch] = useState("")
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const term = useDebouncedValue(search.trim(), 250)
  const params = { page: pagination.pageIndex + 1, page_size: pagination.pageSize, search: term }
  const client = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const confirm = useConfirm()
  const query = useQuery({
    queryKey: ["port-ledger", "list", params],
    queryFn: async ({ signal }) => (await ledger.list(params, signal)).data,
  })
  const download = useMutation({
    mutationFn: async () => {
      const rows = (await ledger.list(params, undefined, true)).data.items
      if (!rows.length) return notify.error("当前页没有可导出的记录")
      const file = {
        reference: rows.map(
          ({
            termination_id,
            asset_code,
            location_path,
            port_name,
            slot_key,
            channel,
            port_index,
          }) => ({
            termination_id,
            asset_code,
            location_path,
            port_name,
            slot_key,
            channel,
            port_index,
          }),
        ),
        items: rows.map(exportRow),
      }
      const link = document.createElement("a")
      link.href = URL.createObjectURL(
        new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }),
      )
      link.download = "ports-page-" + params.page + ".json"
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    },
    onError: (e) => notify.error(getErrorMessage(e, "导出失败")),
  })
  const upload = useMutation({
    mutationFn: async ({ items, key }: { items: unknown[]; key: string }) =>
      ledger.import(items, key),
    onSuccess: ({ data }) => {
      notify.success("已导入 " + data.imported + " 条通道记录")
      void client.invalidateQueries({ queryKey: ["port-ledger"] })
    },
    onError: (e) => notify.error(getErrorMessage(e, "导入结果未确认，请刷新核对")),
  })
  async function choose(file: File) {
    if (file.size > 1024 * 1024) return notify.error("JSON 文件不能超过 1 MiB")
    try {
      const parsed = JSON.parse(await file.text())
      if (!Array.isArray(parsed?.items) || !parsed.items.length || parsed.items.length > 100)
        return notify.error("请使用导出格式，每次提交 1 至 100 条通道记录")
      const items: unknown[] = parsed.items
      const key = createIdempotencyKey("port-import")
      await confirm({
        title: "导入 " + items.length + " 条通道记录？",
        description:
          "将按通道 UUID 追加核对记录，空标识与未知状态会替代当前显示值。请确认来源和时间。任一行校验失败将整批取消。",
        confirmText: "确认导入",
        tone: "default",
        onConfirm: () => upload.mutateAsync({ items, key }),
      })
    } catch {
      notify.error("无法读取文件，请检查 JSON 格式")
    }
  }
  return (
    <div className="table-workspace flex min-w-0 flex-col gap-3">
      <DataTableCard
        className="table-workspace-body"
        label="有效端口通道"
        pageTitle="端口台账"
        pageHelp="每行对应一条通道。状态来自最近的人工核对，点击物理端口查看全部通道。"
        pageActions={
          <>
            {can("assets:devices:history") && (
              <Link className="text-sm text-primary hover:underline" to="/assets/ports/history">
                端口历史
              </Link>
            )}
            {can("assets:devices:export-ports") && (
              <Button
                variant="outline"
                size="sm"
                disabled={
                  query.isFetching ||
                  term !== search.trim() ||
                  !query.data?.items.length ||
                  download.isPending
                }
                onClick={() => download.mutate()}
              >
                <Download />
                导出当前页
              </Button>
            )}
            {can("assets:devices:import-ports") && (
              <>
                <Popover>
                  <PopoverTrigger
                    render={
                      <Button size="sm" variant="ghost" className="text-muted-foreground">
                        <FileText />
                        导入格式
                      </Button>
                    }
                  />
                  <PopoverContent align="end" className="w-80 space-y-1.5 p-3 text-xs leading-relaxed text-muted-foreground">
                    <PopoverTitle className="text-xs font-semibold text-foreground">核对 JSON 规范（每批 ≤ 100 条）</PopoverTitle>
                    <p>基于导出文件保留需更新的 items，UUID、编号与版本不变；填写 source 与 observed_at。</p>
                    <p>wwpn 16 位、mac 12 位十六进制，未知留空。状态枚举：up/down、licensed/unlicensed、occupied/free、reserved/unreserved、unknown。</p>
                  </PopoverContent>
                </Popover>
                <input
                  hidden
                  aria-label="端口核对文件"
                  ref={input}
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    e.target.value = ""
                    if (file) void choose(file)
                  }}
                />
                <Button
                  size="sm"
                  disabled={upload.isPending}
                  onClick={() => input.current?.click()}
                >
                  <Upload />
                  导入核对记录
                </Button>
              </>
            )}
          </>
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
          getRowId={(r) => r.termination_id}
          externalSearch={{
            value: search,
            onChange: (v) => {
              setSearch(v)
              setPagination((p) => ({ ...p, pageIndex: 0 }))
            },
          }}
          serverPagination={{ ...pagination, total: query.data?.total ?? 0, onChange: setPagination }}
          defaultPageSize={20}
          searchPlaceholder="搜索设备、端口、WWPN / SN"
          loading={query.isPending}
          error={query.error}
          onRefresh={() => query.refetch()}
          onRetry={() => query.refetch()}
          isRefreshing={query.isFetching}
          emptyTitle="未找到有效通道"
        />
      </DataTableCard>
    </div>
  )
}
