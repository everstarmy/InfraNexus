import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import { CheckCircle2, Clock, Layers, Server } from "lucide-react"
import { computeRackStats, RackElevation } from "@/components/common/location-cascader"
import { StatCard, StatGrid } from "@/components/common/stat-card"
import { Card, CardContent } from "@/components/ui/card"
import { locationsService, type LocationNode, type RackExt } from "@/services/locations"

interface RackElevationViewProps {
  rack: LocationNode
  onEditSecurityZone?: () => void
}

export function RackElevationView({ rack }: RackElevationViewProps) {
  const ext = (rack.ext ?? {}) as RackExt
  const heightU = Number(ext.height_u ?? 42)

  const unitsQuery = useQuery({
    queryKey: ["location-nodes", "units", rack.uid],
    queryFn: ({ signal }) => locationsService.units(rack.uid, signal),
  })

  const rawUnits = useMemo(() => unitsQuery.data?.data?.units ?? [], [unitsQuery.data])
  const stats = useMemo(() => computeRackStats(heightU, rawUnits), [heightU, rawUnits])

  const subtitle = [
    ext.row || ext.column ? `${ext.row ?? "-"} 排 ${ext.column ?? "-"} 列` : undefined,
    ext.power_capacity_w
      ? `承载功率 ${ext.power_capacity_w}W (${(ext.power_capacity_w / 1000).toFixed(1)}kW)`
      : undefined,
  ]
    .filter(Boolean)
    .join(" · ")

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto pr-1">
      {/* Rack summary stats */}
      <StatGrid>
        <StatCard
          label="总高度"
          value={`${heightU} U`}
          icon={Layers}
          tone="default"
          loading={unitsQuery.isLoading}
          hint={`行 ${ext.row ?? "-"} · 列 ${ext.column ?? "-"}`}
        />
        <StatCard
          label="已占用"
          value={`${stats.inUse} U`}
          icon={Server}
          tone="primary"
          loading={unitsQuery.isLoading}
          hint={`使用率 ${stats.usagePercent}%`}
        />
        <StatCard
          label="预留中"
          value={`${stats.reserved} U`}
          icon={Clock}
          tone="warning"
          loading={unitsQuery.isLoading}
        />
        <StatCard
          label="空闲可用"
          value={`${stats.free} U`}
          icon={CheckCircle2}
          tone="success"
          loading={unitsQuery.isLoading}
          hint={
            ext.power_capacity_w
              ? `承载功率 ${ext.power_capacity_w}W (${(ext.power_capacity_w / 1000).toFixed(1)}kW)`
              : undefined
          }
        />
      </StatGrid>

      {/* Shared EIA-310 Physical Rack Elevation Visualizer */}
      <Card size="sm" className="rounded-xl border border-border/80 bg-card py-0 ring-0 shadow-xs">
        <CardContent className="p-4">
          <div className="mx-auto max-w-2xl">
            <RackElevation
              rackName={rack.name}
              rackSubtitle={subtitle || undefined}
              heightU={heightU}
              units={rawUnits}
              loading={unitsQuery.isPending}
              error={unitsQuery.error}
              onRetry={() => void unitsQuery.refetch()}
              onRefresh={() => void unitsQuery.refetch()}
              isRefreshing={unitsQuery.isFetching}
              maxHeightClassName="max-h-none"
            />
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
