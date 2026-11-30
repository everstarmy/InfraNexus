import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { DataTable, type ColumnDef } from "@/components/data-table"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/stores/auth-context"
import { repairReport, type RepairDetail, type RepairGroup } from "@/services/disk-repair-report"

const summaryColumns: ColumnDef<RepairGroup>[] = [
  { accessorKey: "model_name", header: "硬盘型号" },
  { accessorKey: "part_no", header: "料号" },
  { accessorKey: "warehouse_name", header: "领料库房" },
  { accessorKey: "vendor", header: "维保厂商" },
  { accessorKey: "failures", header: "故障数" },
  { accessorKey: "advances", header: "库房垫件" },
  { accessorKey: "replenished_count", header: "已补回" },
  {
    accessorKey: "average_hours",
    header: "平均补回小时",
    cell: ({ row }) => row.original.average_hours ?? "—",
  },
]
function ReportDetails({ month, group }: { month: string; group: RepairGroup }) {
  const { can } = useAuth()
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const query = useQuery({
    queryKey: [
      "disk-repair-report",
      month,
      group.model_id,
      group.warehouse_key,
      group.vendor,
      pagination,
    ],
    queryFn: ({ signal }) =>
      repairReport.details(month, group, pagination.pageIndex + 1, pagination.pageSize, signal),
  })
  const columns: ColumnDef<RepairDetail>[] = [
    {
      accessorKey: "order_number",
      header: "维修工单",
      cell: ({ row }) =>
        can("work-orders:read") ? (
          <Link className="text-primary" to={"/work-orders/" + row.original.order_id}>
            {row.original.order_number}
          </Link>
        ) : (
          row.original.order_number
        ),
    },
    { accessorKey: "failed_label", header: "故障盘" },
    {
      accessorKey: "supply",
      header: "供件方式",
      cell: ({ row }) =>
        row.original.supply === "vendor"
          ? "厂商直供"
          : row.original.replenished
            ? "垫件已补回"
            : "库房垫件待补",
    },
    {
      accessorKey: "hours",
      header: "补回小时",
      cell: ({ row }) => row.original.hours?.toFixed(2) ?? "—",
    },
  ]
  return (
    <DataTable
      columns={columns}
      data={query.data?.data.items ?? []}
      toolbarTitle={group.part_no + " · " + group.warehouse_name + " · " + group.vendor}
      hideSearch
      loading={query.isLoading}
      error={query.error}
      onRetry={() => query.refetch()}
      serverPagination={{
        ...pagination,
        total: query.data?.data.total ?? 0,
        onChange: setPagination,
      }}
    />
  )
}
export function DiskRepairReport() {
  const [month, setMonth] = useState(() =>
    new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
    }).format(new Date()),
  )
  const [group, setGroup] = useState<RepairGroup | null>(null)
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const query = useQuery({
    queryKey: ["disk-repair-report", month, pagination],
    queryFn: ({ signal }) =>
      repairReport.groups(month, pagination.pageIndex + 1, pagination.pageSize, signal),
    enabled: !!month && !group,
  })
  return (
    <div className="space-y-3">
      <label>
        维修验收月份
        <Input
          type="month"
          value={month}
          onChange={(e) => {
            setMonth(e.target.value)
            setGroup(null)
            setPagination({ ...pagination, pageIndex: 0 })
          }}
        />
      </label>
      <p className="text-sm text-muted-foreground">
        按北京时间的维修验收月统计，补回耗时从垫件登记算到入库，仅计已补回件。
      </p>
      {group ? (
        <>
          <Button variant="outline" onClick={() => setGroup(null)}>
            返回月报
          </Button>
          <ReportDetails month={month} group={group} />
        </>
      ) : (
        month && (
          <DataTable
            columns={[
              ...summaryColumns,
              {
                id: "details",
                header: "追溯",
                cell: ({ row }) => (
                  <Button variant="link" onClick={() => setGroup(row.original)}>
                    查看明细
                  </Button>
                ),
              },
            ]}
            data={query.data?.data.items ?? []}
            hideSearch
            loading={query.isLoading}
            error={query.error}
            onRetry={() => query.refetch()}
            serverPagination={{
              ...pagination,
              total: query.data?.data.total ?? 0,
              onChange: setPagination,
            }}
          />
        )
      )}
    </div>
  )
}
