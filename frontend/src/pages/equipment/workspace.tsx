import { useQuery } from "@tanstack/react-query"
import { Bell, GitCompareArrows } from "lucide-react"
import { Link, useLocation, useNavigate, useParams } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { queryKeys } from "@/lib/query-keys"
import { assetsService } from "@/services/assets"
import { AlertsWorkspace, OperationsSummary } from "./alerts-panel"
import { Coverage, Procurement } from "./device-records"
import { computeAlertStats, type EquipmentProfile } from "./equipment-data"
import { EquipmentHeader } from "./equipment-header"
import { HardwareChanges } from "./hardware-changes"
import { InventorySummary } from "./hardware-overview"
import { LogicalConfiguration } from "./logical-configuration"
import { MonitoringPanel } from "./monitoring-panel"

function Detail({ profile, id }: { profile: EquipmentProfile; id: string }) {
  const { search, hash } = useLocation()
  const navigate = useNavigate()
  const selected = hash.slice(1)
  const supportsLogical = profile.category !== "server"
  const allowedTabs = [
    "configuration",
    "changes",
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
  const d = query.data?.data
  const alertStats = d ? computeAlertStats(d) : null

  function goTab(value: string) {
    navigate({ search, hash: value === "configuration" ? "" : value }, { replace: true })
  }

  return (
    <div className="w-full min-w-0 space-y-4">
      {query.isError ? (
        <div className="space-y-3">
          <Link className="inline-block text-sm text-primary hover:underline" to={profile.path + search}>
            返回{profile.title}
          </Link>
          <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm">
            设备读取失败{" "}
            <Button variant="outline" size="sm" onClick={() => query.refetch()}>
              重试
            </Button>
          </div>
        </div>
      ) : !d ? (
        <div className="space-y-3">
          <Link className="inline-block text-sm text-primary hover:underline" to={profile.path + search}>
            返回{profile.title}
          </Link>
          <p className="text-sm text-muted-foreground">正在读取设备…</p>
        </div>
      ) : d.category !== profile.category ? (
        <div className="space-y-3">
          <Link className="inline-block text-sm text-primary hover:underline" to={profile.path + search}>
            返回{profile.title}
          </Link>
          <p className="text-sm">该设备不属于{profile.title}。</p>
        </div>
      ) : (
        <>
          <EquipmentHeader profile={profile} device={d} search={search} />
          <Tabs value={tab} onValueChange={(value) => goTab(String(value))} className="w-full min-w-0">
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
              <InventorySummary device={d} profile={profile} />
            </TabsContent>

            <TabsContent value="changes" className="min-w-0">
              {tab === "changes" && <HardwareChanges device={d} />}
            </TabsContent>

            {supportsLogical && (
              <TabsContent value="logical" className="min-w-0">
                <LogicalConfiguration device={d} />
              </TabsContent>
            )}

            <TabsContent value="alerts" className="min-w-0">
              <AlertsWorkspace device={d} />
            </TabsContent>

            <TabsContent value="monitoring" className="min-w-0">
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
