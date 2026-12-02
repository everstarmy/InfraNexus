import { OperationsSummary, LogicalConfiguration } from "./observation"
import { useQuery } from "@tanstack/react-query"
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom"
import { Coverage, Procurement } from "./device-records"
import { EquipmentHeader } from "./equipment-header"
import { DataTable, type ColumnDef } from "@/components/data-table"
import { AssetStatusBadge } from "@/components/receiving/receiving-meta"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { assetsService } from "@/services/assets"
import { queryKeys } from "@/lib/query-keys"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { equipmentColumn, type EquipmentProfile, type Device } from "./equipment-data"
import { InventorySummary, MonitoringPanel } from "./operating-profile"
function Inventory({ profile }: { profile: EquipmentProfile }) {
  const [params, setParams] = useSearchParams()
  const search = params.get("search") ?? ""
  const delayedSearch = useDebouncedValue(search, 250)
  const page = Math.max(1, Number.parseInt(params.get("page") ?? "", 10) || 1)
  const pageSize = Math.min(
    100,
    Math.max(1, Number.parseInt(params.get("page_size") ?? "", 10) || 20),
  )
  const filters = Object.fromEntries(
    [...params].filter(([key]) =>
      [
        "lifecycle_state",
        "device_model_id",
        "warehouse_id",
        "manufacturer_id",
        "supplier_id",
        "receipt_number",
        "created_from",
        "created_to",
        "room_id",
        "rack_id",
        "management_ip",
        "purchase_batch_id",
        "warranty_state",
        "warranty_months",
        "warranty_end_from",
        "warranty_end_to",
        "cpu_model_id",
        "memory_model_id",
        "disk_model_id",
        "nic_model_id",
        "hba_model_id",
        "controller_model_id",
        "warranty_contract_no",
      ].includes(key),
    ),
  )
  const request = {
    ...filters,
    category: profile.category,
    search: delayedSearch || undefined,
    page,
    page_size: pageSize,
  }
  const query = useQuery({
    queryKey: queryKeys.assetDevices(request),
    queryFn: ({ signal }) => assetsService.listDevices(request, signal),
  })
  function change(values: Record<string, string>) {
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous)
        for (const [key, value] of Object.entries(values)) {
          if (value) next.set(key, value)
          else next.delete(key)
        }
        return next
      },
      { replace: true },
    )
  }
  const suffix = params.size ? "?" + params : ""
  const columns: ColumnDef<Device>[] = [
    equipmentColumn("identity", "设备 / 型号", (d) => (
      <Link className="text-primary hover:underline" to={profile.path + "/" + d.id + suffix}>
        {d.model_name || d.asset_code}
        <span className="block text-xs text-muted-foreground">
          {d.serial_number} · {d.asset_code}
        </span>
      </Link>
    )),
    ...profile.columns,
    equipmentColumn("location", "当前位置", (d) => d.location_path || "未登记"),
    equipmentColumn("state", "生命周期", (d) => <AssetStatusBadge state={d.lifecycle_state} />),
  ]
  return (
    <div className="space-y-4">
      <EquipmentHeader profile={profile} search={suffix} />
      <div className="flex flex-wrap gap-2" aria-label="生命周期筛选">
        {[
          ["", "全部"],
          ["in_service", "在役"],
          ["in_stock", "在库"],
        ].map(([state, label]) => (
          <Button
            key={state}
            size="sm"
            aria-pressed={(params.get("lifecycle_state") || "") === state}
            variant={(params.get("lifecycle_state") || "") === state ? "default" : "outline"}
            onClick={() => change({ lifecycle_state: state, page: "" })}
          >
            {label}
          </Button>
        ))}
      </div>
      <DataTable
        columns={columns}
        data={query.data?.data.items ?? []}
        getRowId={(d) => d.id}
        toolbarTitle={profile.title + "清单"}
        loading={query.isLoading}
        error={query.error}
        onRetry={() => query.refetch()}
        onRefresh={() => query.refetch()}
        serverFiltering
        externalSearch={{ value: search, onChange: (value) => change({ search: value, page: "" }) }}
        searchPlaceholder="搜索资产编码或序列号"
        serverPagination={{
          pageIndex: page - 1,
          pageSize,
          total: query.data?.data.total ?? 0,
          onChange: (next) =>
            change({ page: String(next.pageIndex + 1), page_size: String(next.pageSize) }),
        }}
      />
    </div>
  )
}

function Detail({ profile, id }: { profile: EquipmentProfile; id: string }) {
  const { search, hash } = useLocation()
  const navigate = useNavigate()
  const selected = hash.slice(1)
  const supportsLogical = profile.category !== "server"
  const tab = [
    supportsLogical ? "logical" : "configuration",
    "procurement",
    "coverage",
    "monitoring",
  ].includes(selected)
    ? selected
    : "configuration"
  const query = useQuery({
    queryKey: queryKeys.assetDevice(id),
    refetchInterval: tab === "configuration" || tab === "logical" ? 60_000 : false,
    queryFn: ({ signal }) => assetsService.getDevice(id, signal),
  })
  const d = query.data?.data
  return (
    <div className="space-y-4">
      <Link className="text-sm text-primary hover:underline" to={profile.path + search}>
        返回{profile.title}
      </Link>
      {query.isError ? (
        <div role="alert">
          设备读取失败{" "}
          <Button variant="outline" onClick={() => query.refetch()}>
            重试
          </Button>
        </div>
      ) : !d ? (
        <p>正在读取设备…</p>
      ) : d.category !== profile.category ? (
        <p>该设备不属于{profile.title}。</p>
      ) : (
        <>
          <EquipmentHeader profile={profile} device={d} search={search} />
          <Tabs
            value={tab}
            onValueChange={(value) =>
              navigate(
                { search, hash: value === "configuration" ? "" : String(value) },
                { replace: true },
              )
            }
          >
            <TabsList
              variant="line"
              className="mb-3 max-w-full flex-wrap gap-0 border-b group-data-horizontal/tabs:h-auto sm:gap-3"
              aria-label="设备详情分区"
            >
              <TabsTrigger value="configuration">运行概览</TabsTrigger>
              {supportsLogical && <TabsTrigger value="logical">逻辑配置</TabsTrigger>}
              <TabsTrigger value="procurement">采购与验收</TabsTrigger>
              <TabsTrigger value="coverage">位置与维保</TabsTrigger>
              <TabsTrigger value="monitoring">运行监控</TabsTrigger>
            </TabsList>
            <TabsContent value="configuration" className="space-y-4">
              <OperationsSummary device={d} />
              <InventorySummary device={d} profile={profile} />
            </TabsContent>
            {supportsLogical && (
              <TabsContent value="logical">
                <LogicalConfiguration device={d} />
              </TabsContent>
            )}
            <TabsContent value="procurement">
              <Procurement device={d} />
            </TabsContent>
            <TabsContent value="coverage">
              <Coverage device={d} />
            </TabsContent>
            <TabsContent value="monitoring">
              {d.monitoring ? (
                <MonitoringPanel plan={d.monitoring} />
              ) : (
                <p>当前接口尚未提供该设备的监控定义。</p>
              )}
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  )
}

export function EquipmentWorkspace({ profile }: { profile: EquipmentProfile }) {
  const { id } = useParams()
  return id ? <Detail id={id} profile={profile} /> : <Inventory profile={profile} />
}
