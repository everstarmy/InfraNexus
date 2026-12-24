import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link, useNavigate, useSearchParams } from "react-router-dom"
import { DataTable, createSelectColumn, type ColumnDef } from "@/components/data-table"
import { PageHeader } from "@/components/common/page-header"
import { Button } from "@/components/ui/button"
import { queryKeys } from "@/lib/query-keys"
import { warrantyLabel } from "@/lib/procurement"
import { notify } from "@/lib/notify"
import { assetsService, type AssetDeviceDTO } from "@/services/assets"
import {
  buckets,
  renewals,
  renewalUrl,
  type RenewalGroup,
  type RenewalBucket,
} from "@/services/warranty-renewals"
import { mountOrderLimit, mountStates } from "@/services/work-orders"
import { useAuth } from "@/stores/auth-context"
import { BulkContractLink } from "./bulk-contract-link"
import { buildInitialWorkOrderTasks } from "./server-work-actions"

const initialPage = { pageIndex: 0, pageSize: 20 }
function daysLabel(n: number | null) {
  return n === null ? "待核实" : n < 0 ? `已过期 ${-n} 天` : n === 0 ? "今日到期" : `${n} 天`
}
function GroupList({ bucket }: { bucket: RenewalBucket }) {
  const [page, setPage] = useState(initialPage)
  const query = useQuery({
    queryKey: [...queryKeys.assetDevicesAll, "renewal-groups", bucket, page],
    queryFn: ({ signal }) => renewals.groups(bucket, page.pageIndex + 1, page.pageSize, signal),
  })
  const columns: ColumnDef<RenewalGroup>[] = [
    {
      accessorKey: "number",
      header: "当前维保依据",
      cell: ({ row }) => (
        <Link className="text-primary underline" to={renewalUrl(bucket, row.original.group_key)}>
          {row.original.category === "maintenance"
            ? "维保合同"
            : row.original.category === "purchase"
              ? "采购合同"
              : "历史条款"}{" "}
          · {row.original.number || "未登记合同号"}
        </Link>
      ),
    },
    {
      accessorKey: "provider",
      header: "服务商",
      cell: ({ row }) => row.original.provider || "未登记",
    },
    {
      accessorKey: "devices",
      header: "设备数",
      cell: ({ row }) => (
        <Link className="text-primary underline" to={renewalUrl(bucket, row.original.group_key)}>
          {row.original.devices}
        </Link>
      ),
    },
    ...(["pending", "active"] as const).map((progress): ColumnDef<RenewalGroup> => ({
      id: progress,
      header: progress === "pending" ? "待办理" : "办理中",
      cell: ({ row: { original: g } }) => (
        <Link className="text-primary underline" to={renewalUrl(bucket, g.group_key, progress)}>
          {progress === "pending" ? g.devices - g.in_progress : g.in_progress}
        </Link>
      ),
    })),
    {
      accessorKey: "first_end",
      header: "到期日期",
      cell: ({ row: { original: g } }) =>
        g.first_end === g.last_end ? (g.first_end ?? "待核实") : g.first_end + " 至 " + g.last_end,
    },
    {
      accessorKey: "remaining_days",
      header: "最早到期设备",
      cell: ({ row }) => daysLabel(row.original.remaining_days),
    },
  ]
  return (
    <DataTable
      columns={columns}
      data={query.data?.data.items ?? []}
      getRowId={(g) => g.group_key}
      toolbarTitle="按合同和服务商汇总"
      hideSearch
      loading={query.isLoading}
      error={query.error}
      onRetry={() => query.refetch()}
      onRefresh={() => query.refetch()}
      serverPagination={{ ...page, total: query.data?.data.total ?? 0, onChange: setPage }}
    />
  )
}

function RenewalDevices({
  bucket,
  group,
  progress,
}: {
  bucket: RenewalBucket
  group: string
  progress: string
}) {
  const { can } = useAuth()
  const navigate = useNavigate()
  const [page, setPage] = useState(initialPage)
  const [selected, setSelected] = useState<AssetDeviceDTO[]>([])
  const [linkOpen, setLinkOpen] = useState(false)
  const params = {
    renewal_bucket: bucket,
    renewal_group: group,
    renewal_progress: progress || undefined,
    page: page.pageIndex + 1,
    page_size: page.pageSize,
  }
  const query = useQuery({
    queryKey: queryKeys.assetDevices(params),
    queryFn: ({ signal }) => assetsService.listDevices(params, signal),
  })
  const rows = query.data?.data.items ?? []
  const canLink = can("assets:devices:link-contract")
  const canPlan = can("work-orders:plan") && can("work-orders:change")
  const actionable = canPlan || canLink
  const pending = selected.filter((d) => !d.renewal)
  const ready =
    pending.length > 0 &&
    pending.every((d) => ["in_stock", "in_service"].includes(d.lifecycle_state))
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date())
  const columns: ColumnDef<AssetDeviceDTO>[] = [
    ...(actionable ? [createSelectColumn<AssetDeviceDTO>()] : []),
    {
      accessorKey: "asset_code",
      header: "资产编码",
      cell: ({ row }) => (
        <Link className="text-primary" to={"/assets/devices/" + row.original.id}>
          {row.original.asset_code}
        </Link>
      ),
    },
    {
      id: "progress",
      header: "续保办理进度",
      cell: ({ row }) => {
        const order = row.original.renewal
        if (!order) return "待办理"
        const label = mountStates[order.state]
        return order.order_id && can("work-orders:read") ? (
          <Link className="text-primary underline" to={"/work-orders/" + order.order_id}>
            {order.number} · {label}
          </Link>
        ) : (
          label
        )
      },
    },
    ...(bucket === "unknown"
      ? [
          {
            id: "contracts",
            header: "合同期限核对",
            cell: ({ row }) => {
              const contracts = row.original.contracts ?? []
              const current = contracts.find((c) => c.current)
              const reason = !contracts.length
                ? "尚未关联合同"
                : !current
                  ? "尚未确定当前合同"
                  : current.warranty?.end_date
                    ? "合同已有期限，需核对设备记录"
                    : "当前合同缺少到期日"
              return (
                <details>
                  <summary className="cursor-pointer">
                    {reason}（{contracts.length} 份）
                  </summary>
                  {contracts.map((c) => (
                    <p key={c.id}>
                      {c.category === "maintenance" ? "维保" : "采购"} ·{" "}
                      {c.number || "未登记合同号"} · {c.current ? "当前" : "历史"} ·{" "}
                      {warrantyLabel(c.warranty)}
                      {c.category === "purchase" && can("arrival-orders:read") && (
                        <Link
                          className="ml-2 text-primary underline"
                          to={"/arrival-orders/" + c.source_id}
                        >
                          查看采购单
                        </Link>
                      )}
                    </p>
                  ))}
                </details>
              )
            },
          } satisfies ColumnDef<AssetDeviceDTO>,
        ]
      : []),
    { accessorKey: "serial_number", header: "设备 SN" },
    { accessorKey: "model_name", header: "设备型号" },
    {
      id: "provider",
      header: "服务商",
      cell: ({ row }) => row.original.warranty?.provider || "未登记",
    },
    {
      id: "expiry",
      header: "到期日",
      cell: ({ row }) => row.original.warranty?.end_date || "待核实",
    },
    {
      id: "remaining",
      header: "剩余天数",
      cell: ({ row }) => {
        const end = row.original.warranty?.end_date
        return daysLabel(end ? (Date.parse(end) - Date.parse(today)) / 86400000 : null)
      },
    },
  ]
  function start() {
    const plan = buildInitialWorkOrderTasks(pending, "device.warranty")
    navigate("/work-orders/new?task_type=device.warranty", {
      state: { ...plan, returnTo: renewalUrl(bucket, group, progress) },
    })
  }
  return (
    <>
      <Link to={renewalUrl(bucket)} className="text-primary">
        返回合同汇总
      </Link>
      <DataTable
        columns={columns}
        getRowId={(d) => d.id}
        data={rows}
        toolbarTitle={
          progress === "active"
            ? "办理中的续保设备"
            : progress === "pending"
              ? "待办理的续保设备"
              : "续保设备"
        }
        hideSearch
        loading={query.isLoading}
        error={query.error}
        onRetry={() => query.refetch()}
        onRefresh={() => query.refetch()}
        controlledSelection={
          actionable
            ? {
                value: Object.fromEntries(selected.map((d) => [d.id, true])),
                onChange: (next) => {
                  const chosen = new Map(selected.filter((d) => next[d.id]).map((d) => [d.id, d]))
                  for (const d of rows) if (next[d.id]) chosen.set(d.id, d)
                  if (chosen.size > mountOrderLimit) {
                    notify.info("每批最多选择 64 台设备")
                    return
                  }
                  setSelected([...chosen.values()])
                },
              }
            : undefined
        }
        selectionArea={
          actionable
            ? {
                count: selected.length,
                currentPageCount: rows.filter((d) => selected.some((s) => s.id === d.id)).length,
                placement: "toolbar",
                unit: "台",
                actionLabel: "办理续保",
                onClear: () => setSelected([]),
                actions: (
                  <>
                    {canLink && (
                      <Button onClick={() => setLinkOpen(true)}>
                        {bucket === "unknown" ? "批量关联合同" : "关联已有维保合同"}
                      </Button>
                    )}
                    {canPlan && (
                      <Button disabled={!ready} onClick={start}>
                        {pending.length < selected.length
                          ? `为待办理的 ${pending.length} 台发起工单`
                          : "发起续保工单"}
                      </Button>
                    )}
                  </>
                ),
              }
            : undefined
        }
        serverPagination={{ ...page, total: query.data?.data.total ?? 0, onChange: setPage }}
      />
      {linkOpen && (
        <BulkContractLink
          devices={selected}
          maintenanceOnly={bucket !== "unknown"}
          close={() => setLinkOpen(false)}
          onLinked={() => {
            setSelected([])
            navigate(renewalUrl(bucket))
          }}
        />
      )}
    </>
  )
}
export default function WarrantyRenewals() {
  const [params] = useSearchParams()
  const raw = params.get("bucket") ?? "expiring"
  const bucket = Object.hasOwn(buckets, raw) ? (raw as RenewalBucket) : "expiring"
  const group = params.get("group")
  const filter = params.get("progress")
  const progress = filter === "pending" || filter === "active" ? filter : ""
  return (
    <section className="space-y-4">
      <PageHeader title="设备续保清单" />
      <nav aria-label="维保状态" className="flex flex-wrap gap-2">
        {(Object.keys(buckets) as RenewalBucket[]).map((k) => (
          <Button
            key={k}
            variant={k === bucket ? "default" : "outline"}
            nativeButton={false}
            render={<Link to={renewalUrl(k)} />}
          >
            {buckets[k]}
          </Button>
        ))}
      </nav>
      {group ? (
        <RenewalDevices
          key={bucket + group + progress}
          bucket={bucket}
          group={group}
          progress={progress}
        />
      ) : (
        <GroupList key={bucket} bucket={bucket} />
      )}
    </section>
  )
}
