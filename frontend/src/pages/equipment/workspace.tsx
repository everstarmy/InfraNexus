import { useQuery } from "@tanstack/react-query"
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom"
import type { ReactNode } from "react"
import { PageHeader } from "@/components/common/page-header"
import { DataTable, type ColumnDef } from "@/components/data-table"
import { AssetStatusBadge, getSpecHighlightTokens } from "@/components/receiving/receiving-meta"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { assetsService, type HardwareGroup } from "@/services/assets"
import { queryKeys } from "@/lib/query-keys"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { addresses, equipmentColumn, type EquipmentProfile, type Device } from "./equipment-data"
import { InventorySummary, MonitoringPanel } from "./operating-profile"
import { warrantyLabel } from "@/lib/procurement"

export function Facts({ values }: { values: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-12 gap-3">
      {values.map(([name, value]) => (
        <div key={name} className="col-span-6 rounded-lg border bg-card p-3 lg:col-span-3">
          <dt className="text-xs text-muted-foreground">{name}</dt>
          <dd className="mt-1 break-words font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

export function Parts({ title, groups }: { title: string; groups: HardwareGroup[] }) {
  return (
    <section className="min-w-0 rounded-xl border bg-card p-4">
      <h2 className="mb-3 font-semibold">{title}</h2>
      {groups.length ? (
        <ul className="divide-y">
          {groups.map((group) => (
            <li key={group.revision_id} className="flex justify-between gap-3 py-2">
              <div>
                {group.name}
                <p className="text-xs text-muted-foreground">
                  {getSpecHighlightTokens(group.spec).join(" · ")}
                </p>
              </div>
              <span className="shrink-0 tabular-nums">× {group.quantity}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">暂无在位组件记录</p>
      )}
    </section>
  )
}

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
        {d.asset_code}
        <span className="block text-xs text-muted-foreground">
          {d.model_name} · {d.serial_number}
        </span>
      </Link>
    )),
    ...profile.columns,
    equipmentColumn("location", "当前位置", (d) => d.location_path || "未登记"),
    equipmentColumn("state", "生命周期", (d) => <AssetStatusBadge state={d.lifecycle_state} />),
  ]
  return (
    <div className="space-y-4">
      <PageHeader
        title={profile.title}
        icon={profile.icon}
        description={profile.description}
        actions={
          <Link
            className="text-sm text-primary hover:underline"
            to={profile.path + "/operations" + suffix}
          >
            高级筛选与批量操作
          </Link>
        }
      />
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
  const { search } = useLocation()
  const query = useQuery({
    queryKey: queryKeys.assetDevice(id),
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
          <PageHeader
            title={d.asset_code}
            icon={profile.icon}
            description={[d.manufacturer_name, d.model_name, d.serial_number]
              .filter(Boolean)
              .join(" · ")}
            badge={<AssetStatusBadge state={d.lifecycle_state} />}
            actions={
              <Link
                to={"/assets/devices/" + id}
                state={{ deviceAssetList: profile.path + search }}
                className="text-sm text-primary hover:underline"
              >
                资产档案与业务记录
              </Link>
            }
          />
          <Tabs defaultValue="configuration">
            <TabsList aria-label="设备详情分区">
              <TabsTrigger value="configuration">硬件配置</TabsTrigger>
              <TabsTrigger value="coverage">位置与维保</TabsTrigger>
              <TabsTrigger value="monitoring">运行监控</TabsTrigger>
            </TabsList>
            <TabsContent value="configuration" className="space-y-4">
              {d.equipment && <InventorySummary inventory={d.equipment} />}
              {profile.overview(d)}
            </TabsContent>
            <TabsContent value="coverage" className="space-y-4">
              <Facts
                values={[
                  ["当前位置", d.location_path || "未登记"],
                  ["管理地址", addresses(d)],
                  ["维保条款", warrantyLabel(d.warranty)],
                  ["当前合同", d.contracts?.find((c) => c.current)?.number || "未登记"],
                ]}
              />
              {Boolean(d.contracts?.length) && (
                <section className="rounded-xl border bg-card p-4">
                  <h2 className="mb-2 font-semibold">关联合同</h2>
                  <ul className="divide-y">
                    {d.contracts?.map((c) => (
                      <li className="py-2" key={c.id}>
                        <strong>
                          {c.category === "purchase" ? "采购合同" : "维保合同"} ·{" "}
                          {c.number || "未登记合同号"}
                        </strong>
                        {c.current && " · 当前适用"}
                        <p className="text-muted-foreground">{warrantyLabel(c.warranty)}</p>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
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
