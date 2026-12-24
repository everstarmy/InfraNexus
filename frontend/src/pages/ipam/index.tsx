import { IpamCatalogSheet } from "./components/ipam-catalog-sheet"
import { useState, useMemo } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Plus,
  Pencil,
  Power,
  Trash2,
  History,
  Link2,
  Eye,
} from "lucide-react"
import { DataTable, DataTableCard, createActionsColumn, type ColumnDef } from "@/components/data-table"
import { DataTableColumnHeader } from "@/components/data-table/data-table-column-header"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { StatusDot } from "@/components/common/badges"
import { useConfirm } from "@/components/common/confirm-dialog"
import { formatDateTime } from "@/lib/format"
import { notify } from "@/lib/notify"
import { getErrorMessage } from "@/lib/api-error"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { useAuth } from "@/stores/auth-context"
import {
  subnetsService,
  type SubnetDTO,
  type SubnetUsageType,
} from "@/services/ipam"
import { SubnetFormDialog } from "./components/subnet-form-dialog"
import { IPAddressPoolSheet } from "./components/ip-address-pool-sheet"
import { ManagedHistorySheet } from "@/components/managed/managed-history-sheet"
import { ManagedReferencesDialog } from "@/components/managed/managed-references-dialog"

const usageMeta: Record<SubnetUsageType, { label: string; className: string }> = {
  production: { label: "生产业务", className: "border-success/30 bg-success/10 text-success"},
  business_management: { label: "业务管理", className: "border-info/30 bg-info/10 text-info"},
  bmc: { label: "带外 BMC", className: "border-primary/25 bg-secondary text-secondary-foreground"},
  storage_management: { label: "存储网络", className: "border-info/25 bg-info/10 text-info"},
  heartbeat: { label: "双机心跳", className: "border-warning/30 bg-warning/10 text-warning"},
  vip: { label: "负载虚IP", className: "border-destructive/30 bg-destructive/10 text-destructive"},
  other: { label: "其他规划", className: "border-border bg-muted text-muted-foreground" },
}

export default function SubnetsPage() {
  const { can } = useAuth()
  const [catalog, setCatalog] = useState<"network-scopes" | "security-zones" | null>(null)
  const canReadSubnets = can("ipam:subnets:read")
  const confirm = useConfirm()
  const queryClient = useQueryClient()

  const [search, setSearch] = useState("")
  const debouncedSearch = useDebouncedValue(search.trim(), 250)
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 20 })

  // Dialogs
  const [subnetForm, setSubnetForm] = useState<SubnetDTO | "new" | null>(null)
  const [activePoolSubnet, setActivePoolSubnet] = useState<SubnetDTO | null>(null)

  const [historyTarget, setHistoryTarget] = useState<{
    id: string
    name: string
    title: string
    fetch: typeof subnetsService.history
  } | null>(null)

  const [refTarget, setRefTarget] = useState<{
    id: string
    name: string
    title: string
    fetch: typeof subnetsService.references
  } | null>(null)

  // Fetch Subnets
  const { data, isLoading, error, refetch } = useQuery({
    enabled: canReadSubnets,
    queryKey: ["subnets", pagination.pageIndex, pagination.pageSize, debouncedSearch],
    queryFn: ({ signal }) =>
      subnetsService.list(
        {
          page: pagination.pageIndex + 1,
          page_size: pagination.pageSize,
          search: debouncedSearch || undefined,
        },
        signal
      ),
  })

  const subnets = data?.data.items ?? []
  const total = data?.data.total ?? 0

  // Delete Subnet
  const deleteSubnet = async (s: SubnetDTO) => {
    const ok = await confirm({
      tone: "destructive",
      title: `删除子网「${s.cidr}」？`,
      description: "有在用或预留 IP 的子网无法删除。",
      confirmText: "确认删除",
    })
    if (!ok) return
    try {
      await subnetsService.remove(s.id, s.version)
      notify.success("子网已删除", s.cidr)
      void queryClient.invalidateQueries({ queryKey: ["subnets"] })
    } catch (err) {
      notify.error("删除失败", getErrorMessage(err))
    }
  }

  // Toggle Subnet Status (confirm before disabling)
  const toggleSubnetStatus = async (s: SubnetDTO, enabled: boolean) => {
    if (!enabled) {
      const ok = await confirm({
        tone: "destructive",
        title: `停用子网「${s.cidr}」？`,
        description: "停用后该网段将不再参与新的 IP 自动分配。",
        confirmText: "确认停用",
      })
      if (!ok) return
    }
    try {
      await subnetsService.setStatus(s.id, s.version, enabled ? 1 : 2)
      notify.success(enabled ? "已启用子网" : "已停用子网", s.cidr)
      void queryClient.invalidateQueries({ queryKey: ["subnets"] })
    } catch (err) {
      notify.error("变更状态失败", getErrorMessage(err))
    }
  }

  // Columns for Subnets
  const columns = useMemo<ColumnDef<SubnetDTO>[]>(() => [
    {
      id: "cidr",
      accessorKey: "cidr",
      header: ({ column }) => <DataTableColumnHeader column={column} title="IPv4 CIDR 网段" />,
      cell: ({ row }) => (
        <div className="flex flex-col">
          <button
            type="button"
            className="font-mono font-semibold text-primary text-left hover:underline cursor-pointer"
            onClick={() => setActivePoolSubnet(row.original)}
            title="点击展开地址池矩阵"
          >
            {row.original.cidr}
          </button>
          <span className="text-[11px] text-muted-foreground">{row.original.name}</span>
        </div>
      ),
    },
    {
      id: "usage_type",
      accessorKey: "usage_type",
      header: ({ column }) => <DataTableColumnHeader column={column} title="业务用途" />,
      cell: ({ row }) => {
        const meta = usageMeta[row.original.usage_type] ?? usageMeta.other
        return (
          <Badge variant="outline" className={`text-xs ${meta.className}`}>
            {meta.label}
          </Badge>
        )
      },
    },
    {
      id: "gateway",
      accessorKey: "gateway",
      header: ({ column }) => <DataTableColumnHeader column={column} title="网关 IP" />,
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">
          {row.original.gateway || "—"}
        </span>
      ),
    },
    {
      id: "vlan_id",
      accessorKey: "vlan_id",
      header: ({ column }) => <DataTableColumnHeader column={column} title="VLAN ID" />,
      cell: ({ row }) =>
        row.original.vlan_id ? (
          <Badge variant="secondary" className="font-mono text-xs">
            VLAN {row.original.vlan_id}
          </Badge>
        ) : (
          <span className="text-muted-foreground/40">—</span>
        ),
    },
    {
      id: "is_allocatable",
      accessorKey: "is_allocatable",
      header: ({ column }) => <DataTableColumnHeader column={column} title="自动分配" />,
      cell: ({ row }) => (
        <Badge
          variant="outline"
          className={
            row.original.is_allocatable
              ? "border-success/30 bg-success/10 text-[11px] text-success"
              :"border-border text-[11px] text-muted-foreground"
          }
        >
          {row.original.is_allocatable ? "允许" : "仅规划"}
        </Badge>
      ),
    },
    {
      id: "status",
      accessorKey: "status",
      size: 92,
      header: ({ column }) => <DataTableColumnHeader column={column} title="状态"/>,
      cell: ({ row }) => <StatusDot active={row.original.status === 1} />,
    },
    {
      id: "updated_at",
      accessorKey: "updated_at",
      header: ({ column }) => <DataTableColumnHeader column={column} title="更新时间" />,
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">{formatDateTime(row.original.updated_at)}</span>
      ),
    },
    createActionsColumn<SubnetDTO>({
      actions: (row) => [
        {
          key: "matrix",
          label: "查看地址池矩阵",
          hidden: !row.is_allocatable,
          icon: <Eye className="size-4" />,
          onSelect: () => setActivePoolSubnet(row),
        },
        {
          key: "edit",
          label: "编辑子网",
          icon: <Pencil className="size-4" />,
          hidden: !can("ipam:subnets:update"),
          onSelect: () => setSubnetForm(row),
        },
        {
          key: "toggle-status",
          label: row.status === 1 ? "停用子网": "启用子网",
          icon: <Power className="size-4"/>,
          hidden: !can("ipam:subnets:status"),
          onSelect: () => void toggleSubnetStatus(row, row.status !== 1),
        },
        {
          key: "references",
          label: "查看引用",
          icon: <Link2 className="size-4" />,
          onSelect: () =>
            setRefTarget({
              id: row.id,
              name: row.cidr,
              title: "子网",
              fetch: subnetsService.references,
            }),
        },
        {
          key: "history",
          label: "变更历史",
          icon: <History className="size-4" />,
          hidden: !can("ipam:subnets:history"),
          onSelect: () =>
            setHistoryTarget({
              id: row.id,
              name: row.cidr,
              title: "子网",
              fetch: subnetsService.history,
            }),
        },
        {
          key: "delete",
          label: "删除子网",
          icon: <Trash2 className="size-4" />,
          destructive: true,
          hidden: !can("ipam:subnets:delete"),
          onSelect: () => void deleteSubnet(row),
        },
      ],
    }),
  ], [can])

  const stats = {
    total,
    prod: subnets.filter((s) => s.usage_type === "production").length,
    bmc: subnets.filter((s) => s.usage_type === "bmc").length,
    allocatable: subnets.filter((s) => s.is_allocatable).length,
  }

  return (
    <div className="table-workspace flex min-w-0 flex-col gap-2">
      <DataTableCard
        className="table-workspace-body"
        label="子网列表"
        pageTitle="IP 管理与子网规划"
        pageMeta={
          <>
            <span>本页生产 <span className="font-mono">{stats.prod}</span></span>
            <span>·</span>
            <span>带外 <span className="font-mono">{stats.bmc}</span></span>
            <span>·</span>
            <span>可分配 <span className="font-mono">{stats.allocatable}</span></span>
          </>
        }
        pageActions={
          <>
            {can(["ipam:network-scopes:read", "ipam:network-scopes:create"]) && (
              <Button size="sm" variant="outline" onClick={() => setCatalog("network-scopes")}>地址空间</Button>
            )}
            {can(["ipam:security-zones:read", "ipam:security-zones:create"]) && (
              <Button size="sm" variant="outline" onClick={() => setCatalog("security-zones")}>安全域</Button>
            )}
            {can("ipam:subnets:create") && (
              <Button
                size="sm"
                className="h-8 gap-1.5 text-xs"
                onClick={() => setSubnetForm("new")}
              >
                <Plus className="size-3.5"/>
                新建子网
              </Button>
            )}
          </>
        }
        error={error}
        onRetry={() => void refetch()}
        hasData={Boolean(data)}
      >
        <DataTable emptyTitle={canReadSubnets ? undefined : "没有查看子网的权限"}
          viewport={{
            mode: "fill",
            mobileContent: true,
            pending: isLoading,
            queryKey: JSON.stringify([pagination, debouncedSearch]),
          }}
          layoutControls={{ density: true, fullscreen: true }}
          columns={columns}
          data={canReadSubnets ? subnets : []}
          loading={isLoading}
          getRowId={(r) => r.id}
          externalSearch={{ value: search, onChange: (value) => { setSearch(value); setPagination((current) => ({ ...current, pageIndex: 0 })) } }}
          serverFiltering
          serverPagination={{
            pageIndex: pagination.pageIndex,
            pageSize: pagination.pageSize,
            total,
            onChange: setPagination,
          }}
          defaultPageSize={20}
        />
      </DataTableCard>

      {catalog && <IpamCatalogSheet resource={catalog} onClose={() => setCatalog(null)} />}

      {/* Subnet Form Dialog */}
      {subnetForm && (
        <SubnetFormDialog
          open={Boolean(subnetForm)}
          subnet={subnetForm === "new" ? null : subnetForm}
          onOpenChange={(op) => !op && setSubnetForm(null)}
        />
      )}

      {/* IP Address Pool Matrix Sheet */}
      {activePoolSubnet && (
        <IPAddressPoolSheet
          open={Boolean(activePoolSubnet)}
          subnet={activePoolSubnet}
          onOpenChange={(op) => !op && setActivePoolSubnet(null)}
        />
      )}

      {/* Reusable History & References */}
      {historyTarget && (
        <ManagedHistorySheet
          open={Boolean(historyTarget)}
          resourceTitle={historyTarget.title}
          recordName={historyTarget.name}
          recordId={historyTarget.id}
          fetchHistory={historyTarget.fetch}
          onOpenChange={(op) => !op && setHistoryTarget(null)}
        />
      )}

      {refTarget && (
        <ManagedReferencesDialog
          open={Boolean(refTarget)}
          resourceTitle={refTarget.title}
          recordName={refTarget.name}
          recordId={refTarget.id}
          fetchReferences={refTarget.fetch}
          onOpenChange={(op) => !op && setRefTarget(null)}
        />
      )}
    </div>
  )
}
