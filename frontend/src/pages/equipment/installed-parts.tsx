import { useState } from "react"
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
import type { Device } from "./equipment-data"

export function InstalledParts({ device }: { device: Device }) {
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 10 })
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
        return (
          <div>
            <strong>{model?.name || "型号未登记"}</strong>
            {model && (
              <div className="whitespace-normal text-xs">
                {getSpecHighlightTokens(model.spec).join(" · ")}
              </div>
            )}
            {model && (
              <div className="text-xs text-muted-foreground">{labelComponentKind(model.kind)}</div>
            )}
          </div>
        )
      },
    },
    { id: "slot", header: "当前槽位", cell: ({ row }) => row.original.slot_key || "未登记" },
    {
      id: "serial",
      header: "组件序列号",
      cell: ({ row }) => (
        <span className="font-mono">{row.original.part.serial_number || "待补录"}</span>
      ),
    },
    { id: "code", header: "组件编码", cell: ({ row }) => row.original.part.internal_code },
    {
      id: "state",
      header: "组件状态",
      cell: ({ row }) => <AssetStatusBadge state={row.original.part.quality_state} />,
    },
    {
      id: "installed",
      header: "安装时间",
      cell: ({ row }) => formatDateTime(row.original.installed_at),
    },
    {
      id: "recorded",
      header: "登记时间",
      cell: ({ row }) => formatDateTime(row.original.recorded_at),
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
