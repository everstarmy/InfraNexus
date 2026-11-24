import { useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { ClipboardList, Plus } from "lucide-react"
import { DataTable, type ColumnDef } from "@/components/data-table"
import { PageHeader } from "@/components/common/page-header"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { formatDateTime } from "@/lib/format"
import {
  mountsService,
  mountStates,
  workOrderKinds,
  type MountState,
  type MountSummary,
} from "@/services/work-orders"
import { useAuth } from "@/stores/auth-context"
import { mountQueries } from "./mount-query"

const columns: ColumnDef<MountSummary>[] = [
  {
    accessorKey: "title",
    header: "工单",
    cell: ({ row }) => (
      <Link
        className="block hover:text-primary hover:underline"
        to={"/work-orders/" + row.original.id}
      >
        <div className="font-medium">{row.original.title}</div>
        <div className="font-mono text-xs text-muted-foreground">{row.original.number}</div>
      </Link>
    ),
  },
  {
    accessorKey: "kind",
    header: "类型",
    cell: ({ row }) => workOrderKinds[row.original.kind ?? "mount"],
  },
  {
    accessorKey: "state",
    header: "状态",
    cell: ({ row }) => (
      <Badge variant={row.original.state === "completed" ? "secondary" : "outline"}>
        {mountStates[row.original.state]}
      </Badge>
    ),
  },
  {
    accessorKey: "item_count",
    header: "设备数",
    cell: ({ row }) => row.original.item_count + " 台",
  },
  { accessorKey: "applicant_name", header: "申请人" },
  {
    accessorKey: "created_at",
    header: "创建时间",
    cell: ({ row }) => formatDateTime(row.original.created_at),
  },
  {
    accessorKey: "completed_at",
    header: "归档时间",
    cell: ({ row }) => formatDateTime(row.original.completed_at),
  },
]

export default function MountOrdersPage() {
  const { can } = useAuth()
  const navigate = useNavigate()
  const [state, setState] = useState<MountState | "">("")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState({ pageIndex: 0, pageSize: 25 })
  const debouncedSearch = useDebouncedValue(search.trim(), 250)
  const params = {
    state: state || undefined,
    search: debouncedSearch || undefined,
    page: page.pageIndex + 1,
    page_size: page.pageSize,
  }
  const list = useQuery({
    queryKey: mountQueries.list(params),
    queryFn: ({ signal }) => mountsService.list(params, signal),
  })
  return (
    <div className="table-workspace flex min-w-0 flex-col gap-3">
      <PageHeader
        title="设备工单"
        icon={ClipboardList}
        actions={
          can("work-orders:plan") && (
            <Button size="sm" onClick={() => navigate("/work-orders/new")}>
              <Plus />
              新建批量上架
            </Button>
          )
        }
      />
      <DataTable
        columns={columns}
        data={list.data?.data.items ?? []}
        getRowId={(row) => row.id}
        loading={list.isPending}
        error={list.error}
        onRetry={() => void list.refetch()}
        onRefresh={() => void list.refetch()}
        isRefreshing={list.isFetching}
        serverFiltering
        serverPagination={{ ...page, total: list.data?.data.total ?? 0, onChange: setPage }}
        externalSearch={{
          value: search,
          onChange: (value) => {
            setSearch(value)
            setPage((current) => ({ ...current, pageIndex: 0 }))
          },
        }}
        searchPlaceholder="搜索工单编号或名称"
        searchTrailing={
          <NativeSelect
            aria-label="工单状态"
            value={state}
            onChange={(event) => {
              setState(event.target.value as MountState | "")
              setPage((current) => ({ ...current, pageIndex: 0 }))
            }}
          >
            <NativeSelectOption value="">全部状态</NativeSelectOption>
            {Object.entries(mountStates).map(([value, label]) => (
              <NativeSelectOption key={value} value={value}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        }
        emptyTitle="暂无设备工单"
        viewport={{ mode: "fill", mobileContent: true, stickyHeader: true }}
      />
    </div>
  )
}
