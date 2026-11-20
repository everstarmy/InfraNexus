import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { PageHeader } from "@/components/common/page-header"
import { SupplierPicker } from "@/components/common/company-picker"
import { DataTable, DataTableCard, type ColumnDef } from "@/components/data-table"
import { Input } from "@/components/ui/input"
import { formatYuan, hasProcurementRole } from "@/lib/procurement"
import { procurement, type SupplierSpend } from "@/services/procurement"
import { useAuth } from "@/stores/auth-context"

const columns: ColumnDef<SupplierSpend>[] = [
  { accessorKey: "supplier_name", header: "供应商" },
  { accessorKey: "order_count", header: "订单数" },
  ...(
    [
      ["ordered_cents", "订购金额"],
      ["accepted_cents", "已验收"],
      ["pending_cents", "待交付"],
      ["closed_cents", "关闭未交付"],
    ] as const
  ).map(([key, header]) => ({
    accessorKey: key,
    header,
    cell: ({ row }: { row: { original: SupplierSpend } }) => formatYuan(row.original[key]),
  })),
  { accessorKey: "unpriced_lines", header: "缺价明细数" },
]

export default function SupplierSpendPage() {
  const { can, user } = useAuth()
  const allowed = hasProcurementRole(user) && can("arrival-orders:pricing")
  const [supplier, setSupplier] = useState<string | null>(null)
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const valid = !from || !to || from <= to
  const params = {
    supplier_id: supplier ?? undefined,
    created_from: from ? from + "T00:00:00Z" : undefined,
    created_to: to ? to + "T23:59:59.999999Z" : undefined,
    page: pagination.pageIndex + 1,
    page_size: pagination.pageSize,
  }
  const report = useQuery({
    queryKey: ["procurement", "supplier-spend", params],
    queryFn: ({ signal }) => procurement.spend(params, signal),
    enabled: allowed && valid,
  })
  const resetPage = () => setPagination((p) => ({ ...p, pageIndex: 0 }))
  if (!allowed) return <p>当前角色无权查看供应商金额。</p>
  return (
    <div className="space-y-4">
      <PageHeader
        title="供应商金额统计"
        description="按订单提交日期（UTC）筛选，金额按当前交付进度汇总。缺价明细单独计数。"
        actions={
          <Link to="/arrival-orders" className="text-sm text-primary underline">
            返回采购订单
          </Link>
        }
      />
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="grid gap-1 text-sm">
          供应商
          <SupplierPicker
            value={supplier}
            onChange={(v) => {
              setSupplier(v)
              resetPage()
            }}
          />
        </div>
        <label className="grid gap-1 text-sm">
          提交开始日期
          <Input
            type="date"
            max={to || undefined}
            value={from}
            onChange={(e) => {
              setFrom(e.target.value)
              resetPage()
            }}
          />
        </label>
        <label className="grid gap-1 text-sm">
          提交结束日期
          <Input
            type="date"
            min={from || undefined}
            value={to}
            onChange={(e) => {
              setTo(e.target.value)
              resetPage()
            }}
          />
        </label>
      </div>
      {valid ? (
        <DataTableCard
          title="供应商采购汇总"
          error={report.error}
          hasData={!!report.data}
          onRetry={() => void report.refetch()}
        >
          <DataTable
            columns={columns}
            data={report.data?.data.items ?? []}
            getRowId={(r) => r.supplier_id}
            loading={report.isLoading}
            serverFiltering
            serverPagination={{
              ...pagination,
              total: report.data?.data.total ?? 0,
              onChange: setPagination,
            }}
          />
        </DataTableCard>
      ) : (
        <p role="alert">结束日期须晚于或等于开始日期。</p>
      )}
    </div>
  )
}
