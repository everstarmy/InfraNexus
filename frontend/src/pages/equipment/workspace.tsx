import { lazy, Suspense } from "react"
import { useAuth } from "@/stores/auth-context"
import { formatDateTime } from "@/lib/format"
import { DevicePorts } from "@/pages/assets/device-ports"
import { useQuery } from "@tanstack/react-query"
import { Bell, GitCompareArrows } from "lucide-react"
import { Link, useLocation, useNavigate, useParams } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { queryKeys } from "@/lib/query-keys"
import { capabilities, reasons } from "@/services/collection"
import { assetsService } from "@/services/assets"
import { AlertsWorkspace, OperationsSummary } from "./alerts-panel"
import { Coverage, Procurement } from "./device-records"
import { computeAlertStats, type Device, type EquipmentProfile } from "./equipment-data"
import { EquipmentHeader } from "./equipment-header"
import { HardwareChanges } from "./hardware-changes"
import { ObservedEquipment } from "./equipment-observed"
import { InventorySummary } from "./hardware-overview"
import { LogicalConfiguration } from "./logical-configuration"
import { MonitoringPanel } from "./monitoring-panel"

const DeviceHistory = lazy(() => import("./device-history"))
const MetricHistory = lazy(() => import("./metric-history"))

function History({ device }: { device: Device }) {
  const { can } = useAuth()
  if (
    !can("collection:history") ||
    !["fc_switch", "server", "storage"].includes(device.category ?? "")
  )
    return null
  return (
    <Suspense fallback={null}>
      <MetricHistory key={device.id} device={device} />
    </Suspense>
  )
}

function Detail({ profile, id }: { profile: EquipmentProfile; id: string }) {
  const { search, hash } = useLocation()
  const navigate = useNavigate()
  const selected = hash.slice(1)
  const supportsLogical = profile.category !== "server"
  const allowedTabs = [
    "configuration",
    "changes",
    "ports",
    ...(supportsLogical ? ["logical"] : []),
    "alerts",
    "monitoring",
    "procurement",
    "coverage",
  ]
  const tab = allowedTabs.includes(selected) ? selected : "configuration"
  const query = useQuery({
    queryKey: queryKeys.assetDevice(id),
    refetchInterval: ["configuration", "logical", "alerts", "monitoring"].includes(tab)
      ? 60_000
      : false,
    queryFn: ({ signal }) => assetsService.getDevice(id, signal),
  })
  const { can: canRead } = useAuth()
  const d = query.data?.data
  const alertStats = d ? computeAlertStats(d) : null

  function goTab(value: string) {
    navigate({ search, hash: value === "configuration" ? "" : value }, { replace: true })
  }

  return (
    <div className="w-full min-w-0 space-y-4">
      {query.isError ? (
        <div className="space-y-3">
          <Link
            className="inline-block text-sm text-primary hover:underline"
            to={profile.path + search}
          >
            返回{profile.title}
          </Link>
          <div
            role="alert"
            className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm"
          >
            设备读取失败{" "}
            <Button variant="outline" size="sm" onClick={() => query.refetch()}>
              重试
            </Button>
          </div>
        </div>
      ) : !d ? (
        <div className="space-y-3">
          <Link
            className="inline-block text-sm text-primary hover:underline"
            to={profile.path + search}
          >
            返回{profile.title}
          </Link>
          <p className="text-sm text-muted-foreground">正在读取设备…</p>
        </div>
      ) : d.category !== profile.category ? (
        <div className="space-y-3">
          <Link
            className="inline-block text-sm text-primary hover:underline"
            to={profile.path + search}
          >
            返回{profile.title}
          </Link>
          <p className="text-sm">该设备不属于{profile.title}。</p>
        </div>
      ) : (
        <>
          <EquipmentHeader profile={profile} device={d} search={search} />
          <section
            aria-label="自动采集状态"
            className="space-y-2 rounded-lg border bg-card p-3 text-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-medium">最近自动采集</h3>
              <Button
                size="sm"
                variant="outline"
                disabled={query.isFetching}
                onClick={() => void query.refetch()}
              >
                刷新采集状态
              </Button>
            </div>
            {query.isRefetchError && (
              <p role="alert" className="text-destructive">
                刷新失败，仍显示上次读取的结果。
              </p>
            )}
            {d.automatic_attempts?.length ? (
              <ul className="grid grid-cols-12 gap-2">
                {d.automatic_attempts.map((a) => (
                  <li
                    key={a.capability}
                    className="col-span-12 rounded-md bg-muted/50 p-2 sm:col-span-6 lg:col-span-4 xl:col-span-3"
                  >
                    <div className="flex flex-wrap justify-between gap-1">
                      <span>{capabilities[a.capability]}</span>
                      {a.state === "succeeded" ? (
                        <span>
                          成功
                          {a.priority
                            ? a.priority === 1
                              ? " · 首选地址"
                              : " · 备用地址 " + a.priority
                            : ""}
                        </span>
                      ) : (
                        <span className="text-destructive">
                          {a.state === "expired"
                            ? "已超时"
                            : (reasons[a.reason ?? ""] ?? "采集失败")}
                        </span>
                      )}
                    </div>
                    <div className="text-xs tabular-nums text-muted-foreground">
                      开始于 {formatDateTime(a.started_at)}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">
                当前配置尚无自动采集结果。请在设备列表核对采集开关、管理地址、凭据和节点。
              </p>
            )}
            {d.automatic_attempts?.some((a) => a.state !== "succeeded") && (
              <p className="text-xs text-muted-foreground">
                未成功的任务不会清空上次观测，请核对各项采样时间。
              </p>
            )}
          </section>
          {d.observation?.sample_times && (
            <dl
              aria-label="最近采样时间"
              className="grid grid-cols-12 gap-3 rounded-lg border bg-card p-3 text-sm"
            >
              {(
                [
                  ["configuration", "配置"],
                  ["health", "健康"],
                  ["performance", "性能"],
                ] as const
              ).map(([key, label]) => {
                const at = d.observation?.sample_times?.[key]
                return (
                  <div
                    key={key}
                    className="col-span-12 flex flex-wrap items-center justify-between gap-1 sm:col-span-4 sm:block"
                  >
                    <dt className="text-xs text-muted-foreground">{label}采样</dt>
                    <dd className="tabular-nums">{at ? formatDateTime(at) : "暂无采样"}</dd>
                  </div>
                )
              })}
            </dl>
          )}
          <Tabs
            value={tab}
            onValueChange={(value) => goTab(String(value))}
            className="w-full min-w-0"
          >
            <TabsList
              variant="line"
              className="mb-3 max-w-full flex-wrap gap-0 border-b group-data-horizontal/tabs:h-auto sm:gap-3"
              aria-label="设备详情分区"
            >
              <TabsTrigger value="configuration">硬件概览</TabsTrigger>
              <TabsTrigger value="changes">
                <GitCompareArrows className="size-3.5" />
                硬件变动
                {d.configuration_version > 1 && (
                  <span className="ml-0.5 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">
                    v{d.configuration_version}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger value="ports">端口实例</TabsTrigger>
              {supportsLogical && <TabsTrigger value="logical">逻辑配置</TabsTrigger>}
              <TabsTrigger value="alerts">
                <Bell className="size-3.5" />
                告警处理
                {alertStats && alertStats.unhandledCount > 0 && (
                  <span className="ml-0.5 rounded-full bg-destructive px-1.5 py-0.5 font-mono text-[10px] text-white">
                    {alertStats.unhandledCount}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger value="monitoring">运行监控</TabsTrigger>
              <TabsTrigger value="procurement">采购与验收</TabsTrigger>
              <TabsTrigger value="coverage">位置与维保</TabsTrigger>
            </TabsList>

            <TabsContent value="configuration" className="min-w-0 space-y-4">
              <OperationsSummary device={d} onOpenAlerts={() => goTab("alerts")} />
              <ObservedEquipment device={d} />
              <InventorySummary device={d} profile={profile} />
            </TabsContent>

            <TabsContent value="ports" className="min-w-0">
              {tab === "ports" && <DevicePorts id={id} key={id} />}
            </TabsContent>

            <TabsContent value="changes" className="min-w-0">
              {tab === "changes" && (
                <>
                  <Suspense fallback={null}>
                    <DeviceHistory key={id} device={d} />
                  </Suspense>
                  <HardwareChanges device={d} />
                </>
              )}
            </TabsContent>

            {supportsLogical && (
              <TabsContent value="logical" className="min-w-0">
                <LogicalConfiguration device={d} />
              </TabsContent>
            )}

            <TabsContent value="alerts" className="min-w-0">
              {canRead("collection:incidents") && (
                <Link
                  className="text-sm text-primary underline"
                  to={"/collection/incidents?device=" + id}
                >
                  查看本机采集告警及历史
                </Link>
              )}
              <AlertsWorkspace device={d} />
            </TabsContent>

            <TabsContent value="monitoring" className="min-w-0">
              {tab === "monitoring" && <History device={d} />}
              {d.monitoring ? (
                <MonitoringPanel plan={d.monitoring} device={d} />
              ) : (
                <p className="text-sm text-muted-foreground">当前接口尚未提供该设备的监控定义。</p>
              )}
            </TabsContent>

            <TabsContent value="procurement" className="min-w-0">
              <Procurement device={d} />
            </TabsContent>

            <TabsContent value="coverage" className="min-w-0">
              <Coverage device={d} />
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  )
}

export function EquipmentWorkspace({ profile }: { profile: EquipmentProfile }) {
  const { id } = useParams()
  if (!id) {
    return (
      <div className="space-y-2 p-4 text-sm">
        <p className="text-muted-foreground">请选择具体设备实例查看详情。</p>
        <Link className="text-primary hover:underline" to={profile.path}>
          前往{profile.title}列表
        </Link>
      </div>
    )
  }
  return <Detail id={id} profile={profile} />
}
