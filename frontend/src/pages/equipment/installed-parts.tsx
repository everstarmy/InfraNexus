import { useState } from "react"
import { Link } from "react-router-dom"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { DataTable, type ColumnDef } from "@/components/data-table"
import {
  AssetStatusBadge,
  getSpecHighlightTokens,
  labelComponentKind,
} from "@/components/receiving/receiving-meta"
import { queryKeys } from "@/lib/query-keys"
import { formatDateTime } from "@/lib/format"
import { assetsService, type CurrentConfigurationItemDTO } from "@/services/assets"
import { useAuth } from "@/stores/auth-context"
import type { Device } from "./equipment-data"

export function InstalledParts({ device }: { device: Device }) {
  const { can } = useAuth()
  const canReadComponents = can("assets:components:read")
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })
  const client = useQueryClient()
  const params = {
    page: pagination.pageIndex + 1,
    page_size: pagination.pageSize,
    expected_configuration_version: device.configuration_version,
  }
  const query = useQuery({
    queryKey: queryKeys.assetDeviceCurrentItems(device.id, params),
    queryFn: ({ signal }) => assetsService.listCurrentConfigurationItems(device.id, params, signal),
  })
  const models = new Map((device.hardware ?? []).map((g) => [g.revision_id, g]))
  const columns: ColumnDef<CurrentConfigurationItemDTO>[] = [
    {
      id: "model",
      header: "组件 / 型号",
      cell: ({ row }) => {
        const model = models.get(row.original.part.part_model_revision_id)
        const tokens = model ? getSpecHighlightTokens(model.spec) : []
        return (
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <strong>{model?.name || "型号未登记"}</strong>
              {model && (
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {labelComponentKind(model.kind)}
                </span>
              )}
            </div>
            {tokens.length > 0 && (
              <div className="whitespace-normal text-xs text-muted-foreground">
                {tokens.join(" · ")}
              </div>
            )}
          </div>
        )
      },
    },
    {
      id: "slot",
      header: "当前槽位",
      cell: ({ row }) =>
        row.original.slot_key ? (
          <span className="rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-xs">
            {row.original.slot_key}
          </span>
        ) : (
          <span className="text-muted-foreground">未登记</span>
        ),
    },
    {
      id: "serial",
      header: "组件序列号",
      cell: ({ row }) =>
        row.original.part.serial_number ? (
          <span className="font-mono">{row.original.part.serial_number}</span>
        ) : (
          <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">
            待补录
          </span>
        ),
    },
    {
      id: "code",
      header: "组件编码",
      cell: ({ row }) =>
        canReadComponents ? (
          <Link
            to={`/assets/components/${row.original.part.id}`}
            title={row.original.part.internal_code}
            className="block max-w-44 truncate font-mono text-xs text-primary hover:underline"
          >
            {row.original.part.internal_code}
          </Link>
        ) : (
          <span title={row.original.part.internal_code} className="block max-w-44 truncate font-mono text-xs">
            {row.original.part.internal_code}
          </span>
        ),
    },
    {
      id: "state",
      header: "组件状态",
      cell: ({ row }) => <AssetStatusBadge state={row.original.part.quality_state} />,
    },
    {
      id: "installed",
      header: "安装时间",
      cell: ({ row }) => (
        <span className="whitespace-nowrap text-xs tabular-nums">
          {formatDateTime(row.original.installed_at)}
        </span>
      ),
    },
    {
      id: "recorded",
      header: "登记时间",
      cell: ({ row }) => (
        <span className="whitespace-nowrap text-xs tabular-nums">
          {formatDateTime(row.original.recorded_at)}
        </span>
      ),
    },
  ]
  async function refresh() {
    await client.invalidateQueries({ queryKey: queryKeys.assetDevice(device.id) })
    await query.refetch()
  }
  return (
    <DataTable
      columns={columns}
      data={query.data?.data.items ?? []}
      getRowId={(r) => r.id}
      toolbarTitle="在位硬件明细"
      hideSearch
      loading={query.isPending}
      error={query.error}
      onRetry={refresh}
      onRefresh={refresh}
      serverPagination={{
        ...pagination,
        total: query.data?.data.total ?? 0,
        onChange: setPagination,
      }}
    />
  )
}
