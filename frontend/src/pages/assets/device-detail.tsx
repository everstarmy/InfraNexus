import { DevicePorts } from "./device-ports"
import { DeviceContracts } from "./device-contracts"
import { DeviceRepairs } from "./device-repairs"
import { buildInitialWorkOrderTasks } from "./server-work-actions"
import { hardwareSummary } from "./hardware-summary"
import { getWarrantyMeta } from "./warranty"
import { formatYuan, hasProcurementRole, warrantyLabel } from "@/lib/procurement"
import { cn } from "@/lib/utils"
import { procurement } from "@/services/procurement"
import { useMemo, useState } from "react"
import { useLocation, useNavigate, useParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { ArrowLeft, ArrowRight, Eye, History, Info, Lock, Server } from "lucide-react"
import { PageHeader } from "@/components/common/page-header"
import { deviceAssetViews, equipmentDetailPath } from "@/routing/device-asset-views"
import {
  AssetStatusBadge,
  formatSpecSummary,
  labelComponentKind,
  useReceivingMetadata,
} from "@/components/receiving/receiving-meta"
import { ReceivingHistorySheet } from "@/components/receiving/receiving-history-sheet"
import {
  VersionConflictAlert,
  type VersionConflictState,
} from "@/components/receiving/version-conflict-alert"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { getErrorMessage, getReceivingError, isVersionConflict } from "@/lib/api-error"
import { formatDateTime } from "@/lib/format"
import { queryKeys } from "@/lib/query-keys"
import { assetsService, type ConfigurationDiffKind } from "@/services/assets"
import { attachmentContentUrl, type AssetAttachmentDTO } from "@/services/receipts"
import { fetchAllPages } from "@/lib/fetch-all-pages"
import { useAuth } from "@/stores/auth-context"
import { DeviceMountHistory } from "./device-mount-history"

const DETAIL_PAGE_SIZE = 100

export default function DeviceAssetDetailPage() {
  const { id = "" } = useParams<{ id: string }>()
  return <DeviceDetail key={id} id={id} />
}

function DeviceDetail({ id }: { id: string }) {
  const navigate = useNavigate()
  const { state } = useLocation()
  const previousList = state?.deviceAssetList
  const returnTo =
    typeof previousList === "string" && Object.hasOwn(deviceAssetViews, previousList.split("?")[0])
      ? previousList
      : "/assets/devices"
  const { can, user } = useAuth()
  const showCost =
    hasProcurementRole(user) &&
    can("arrival-orders:pricing") &&
    can("api:GET:/api/v1/assets/devices/:id/acquisition-cost")
  const cost = useQuery({
    queryKey: ["procurement", "asset-cost", id],
    queryFn: ({ signal }) => procurement.cost(id, signal),
    enabled: showCost && Boolean(id),
  })

  const canRead = can("assets:devices:read")
  const canHistory = can("assets:devices:history")
  const canReadComponents = can("assets:components:read")
  const canReadMountHistory = can("work-orders:read")

  const [activeTab, setActiveTab] = useState<"original" | "current" | "diff" | "ports" | "mount-history">("current")
  const [includeCurrentIdentity, setIncludeCurrentIdentity] = useState(false)
  const [diffFilter, setDiffFilter] = useState<"all" | ConfigurationDiffKind>("all")
  const [expectedConfigVersion, setExpectedConfigVersion] = useState<number | undefined>(undefined)
  const [conflict, setConflict] = useState<VersionConflictState | null>(null)
  const [previewPhoto, setPreviewPhoto] = useState<AssetAttachmentDTO | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)

  const metadataQuery = useReceivingMetadata(canRead)

  const deviceQuery = useQuery({
    queryKey: queryKeys.assetDevice(id),
    queryFn: ({ signal }) => assetsService.getDevice(id, signal),
    enabled: canRead && Boolean(id),
  })

  const originalQuery = useQuery({
    queryKey: queryKeys.assetDeviceOriginal(id),
    queryFn: ({ signal }) => assetsService.getOriginalConfiguration(id, signal),
    enabled: canRead && Boolean(id),
  })

  const originalItemsQuery = useQuery({
    queryKey: queryKeys.assetDeviceOriginalItems(id, {
      all: true,
      page_size: DETAIL_PAGE_SIZE,
      include_current_identity: includeCurrentIdentity,
    }),
    queryFn: ({ signal }) =>
      fetchAllPages((page) =>
        assetsService.listOriginalConfigurationItems(
          id,
          { page, page_size: DETAIL_PAGE_SIZE, include_current_identity: includeCurrentIdentity },
          signal,
        ),
      ),
    enabled: canRead && Boolean(id),
  })

  const handleConfigError = (err: unknown) => {
    if (isVersionConflict(err)) {
      const info = getReceivingError(err)
      setConflict({
        message: getErrorMessage(err, "设备配置版本已变更，请重新加载当前配置"),
        currentVersion: info?.current_version,
      })
    }
  }

  const currentSummaryQuery = useQuery({
    queryKey: queryKeys.assetDeviceCurrent(id, expectedConfigVersion),
    queryFn: async ({ signal }) => {
      try {
        const res = await assetsService.getCurrentConfiguration(id, expectedConfigVersion, signal)
        if (!expectedConfigVersion) {
          setExpectedConfigVersion(res.data.configuration_version)
        }
        return res
      } catch (err) {
        handleConfigError(err)
        throw err
      }
    },
    enabled: canRead && Boolean(id),
  })

  const [showUnitDetails, setShowUnitDetails] = useState(false)
  const currentItemsQuery = useQuery({
    queryKey: queryKeys.assetDeviceCurrentItems(id, {
      all: true,
      page_size: DETAIL_PAGE_SIZE,
      expected_configuration_version: expectedConfigVersion,
    }),
    queryFn: async ({ signal }) => {
      try {
        return await fetchAllPages((page) =>
          assetsService.listCurrentConfigurationItems(
            id,
            {
              page,
              page_size: DETAIL_PAGE_SIZE,
              expected_configuration_version: expectedConfigVersion,
            },
            signal,
          ),
        )
      } catch (err) {
        handleConfigError(err)
        throw err
      }
    },
    enabled:
      canRead &&
      Boolean(id) &&
      (showUnitDetails || activeTab === "diff") &&
      expectedConfigVersion !== undefined,
  })

  const diffQuery = useQuery({
    queryKey: queryKeys.assetDeviceDiff(id, {
      all: true,
      page_size: DETAIL_PAGE_SIZE,
      filter: diffFilter === "all" ? undefined : diffFilter,
      expected_configuration_version: expectedConfigVersion,
    }),
    queryFn: async ({ signal }) => {
      try {
        return await fetchAllPages((page) =>
          assetsService.getConfigurationDiff(
            id,
            {
              page,
              page_size: DETAIL_PAGE_SIZE,
              filter: diffFilter === "all" ? undefined : diffFilter,
              expected_configuration_version: expectedConfigVersion,
            },
            signal,
          ),
        )
      } catch (err) {
        handleConfigError(err)
        throw err
      }
    },
    enabled: canRead && Boolean(id),
  })

  const device = deviceQuery.data?.data

  const original = originalQuery.data?.data
  const originalItems = useMemo(() => originalItemsQuery.data ?? [], [originalItemsQuery.data])
  const currentSummary = currentSummaryQuery.data?.data
  const hardwareByKind = useMemo(() => {
    const groups = new Map<string, NonNullable<typeof device>["hardware"]>()
    for (const g of device?.hardware ?? []) groups.set(g.kind, [...(groups.get(g.kind) ?? []), g])
    return groups
  }, [device])
  const unitsByRevision = useMemo(() => {
    const units = currentItemsQuery.data ?? []
    const groups = new Map<string, typeof units>()
    for (const unit of units) {
      const key = unit.part.part_model_revision_id
      const group = groups.get(key)
      if (group) group.push(unit)
      else groups.set(key, [unit])
    }
    return groups
  }, [currentItemsQuery.data])

  const partLookup = useMemo(() => {
    const revisionNameById = new Map<string, string>()
    for (const group of device?.hardware ?? []) {
      revisionNameById.set(group.revision_id, group.name)
    }
    for (const group of original?.hardware ?? []) {
      if (!revisionNameById.has(group.revision_id)) {
        revisionNameById.set(group.revision_id, group.name)
      }
    }
    const map = new Map<
      string,
      { name?: string; internalCode?: string; serialNumber?: string | null }
    >()
    for (const item of originalItems) {
      map.set(item.part_item_id, {
        name: item.snapshot.name,
        internalCode: item.current_identity?.internal_code,
        serialNumber: item.current_identity?.serial_number ?? item.serial_number_at_receipt,
      })
    }
    for (const alloc of currentItemsQuery.data ?? []) {
      const prev = map.get(alloc.part_item_id)
      map.set(alloc.part_item_id, {
        name: prev?.name ?? revisionNameById.get(alloc.part.part_model_revision_id),
        internalCode: alloc.part.internal_code || prev?.internalCode,
        serialNumber: alloc.part.serial_number ?? prev?.serialNumber,
      })
    }
    return map
  }, [device?.hardware, original?.hardware, originalItems, currentItemsQuery.data])

  const diffItems = diffQuery.data ?? []
  const canMoveComponents = Boolean(metadataQuery.data?.data.capabilities.component_movement)

  if (deviceQuery.isLoading) {
    return (
      <div className="flex h-60 items-center justify-center">
        <Spinner className="size-6 text-muted-foreground" />
      </div>
    )
  }

  const equipPath = device ? equipmentDetailPath(device.category, device.id) : null

  return (
    <div className="space-y-4">
      <PageHeader
        title={device ? `${device.asset_code} · SN ${device.serial_number}` : "设备资产详情"}
        description={
          device
            ? `${[device.manufacturer_name, device.model_name].filter(Boolean).join(" ") || "型号未记录"} · 供应商：${device.supplier_name || "未记录"}`
            : ""
        }
        badge={device ? <AssetStatusBadge state={device.lifecycle_state} /> : undefined}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => navigate(returnTo)}>
              <ArrowLeft className="mr-1.5 size-4" />
              返回列表
            </Button>
            {equipPath && (
              <Button size="sm" variant="outline" onClick={() => navigate(equipPath)}>
                <Server className="mr-1.5 size-4" />
                设备工作台
              </Button>
            )}
            {device && can("work-orders:plan") && can("work-orders:change") &&
              ["in_stock", "in_service"].includes(device.lifecycle_state) && (
                <Button size="sm" onClick={() => navigate("/work-orders/new?task_type=device.configuration", {
                  state: {
                    ...buildInitialWorkOrderTasks([device], "device.configuration"),
                    repairDevice: id,
                    returnTo: `/assets/devices/${id}`,
                  },
                })}>发起维修换件</Button>
              )}
            {canReadComponents && device && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => navigate(`/assets/components?current_device_id=${device.id}`)}
              >
                查看当前机内组件台账
              </Button>
            )}
            {canHistory && device && (
              <Button size="sm" variant="outline" onClick={() => setHistoryOpen(true)}>
                <History className="mr-1.5 size-4" />
                操作历史
              </Button>
            )}
          </div>
        }
      />

      {device && canRead && <DeviceContracts contracts={device.contracts} />}
      {device && canRead && <DeviceRepairs device={id} />}
      <VersionConflictAlert
        conflict={conflict}
        onDismiss={() => setConflict(null)}
        onReload={async () => {
          const updated = await deviceQuery.refetch()
          if (updated.isSuccess) {
            setExpectedConfigVersion(updated.data.data.configuration_version)
            setConflict(null)
          }
        }}
      />

      {device && (
        <div className="grid grid-cols-12 gap-4">
          <div className="col-span-12 md:col-span-4">
            <Card className="h-full">
              <CardHeader className="pb-2">
                <CardDescription className="text-xs">当前位置</CardDescription>
                <CardTitle className="text-sm font-medium">
                  {device.location_path || device.location?.path ||
                    [device.location?.warehouse_name, device.location?.bin_name]
                      .filter(Boolean)
                      .join(" / ") ||
                    device.current_custody_location_id || "位置未登记"}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-1.5 text-xs text-muted-foreground">
                <div>入库时间：{formatDateTime(device.created_at, "yyyy-MM-dd HH:mm")}</div>
                {device.management_ips && device.management_ips.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span>管理 IP：</span>
                    {device.management_ips.map((ip) => (
                      <Badge
                        key={ip.role + ip.address}
                        variant="outline"
                        className="h-4.5 gap-1 px-1.5 font-mono text-[11px] font-normal text-foreground"
                      >
                        <span className="font-sans text-[10px] text-muted-foreground">
                          {ip.role === "primary_management" ? "主" : "备"}
                        </span>
                        <span>{ip.address}</span>
                      </Badge>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="col-span-12 md:col-span-4">
            <Card className="h-full">
              <CardHeader className="pb-2">
                <CardDescription className="text-xs">采购与验收</CardDescription>
                <CardTitle className="text-xs font-mono">
                  验收单：
                  {can("receipts:read") && device.receipt_id ? (
                    <button
                      className="text-primary hover:underline"
                      onClick={() => navigate(`/receipts/${device.receipt_id}`)}
                    >
                      {device.receipt_number}
                    </button>
                  ) : (
                    device.receipt_number || "未记录"
                  )}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground space-y-1">
                {(() => {
                  const warrantyMeta = getWarrantyMeta(device.warranty)
                  const hasCurrentContract = Boolean(device.contracts?.some((c) => c.current))
                  return (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {hasCurrentContract ? (
                        <>
                          <span>维保状态：</span>
                          <Badge
                            variant={warrantyMeta.variant}
                            className={cn("h-4 px-1.5 text-[10px] font-normal", warrantyMeta.className)}
                          >
                            {warrantyMeta.label}
                          </Badge>
                          {device.warranty?.end_date && (
                            <span>到期 {device.warranty.end_date}</span>
                          )}
                        </>
                      ) : (
                        <>
                          <span>维保：{warrantyLabel(device.warranty)}</span>
                          <Badge
                            variant={warrantyMeta.variant}
                            className={cn("h-4 px-1.5 text-[10px] font-normal", warrantyMeta.className)}
                          >
                            {warrantyMeta.label}
                          </Badge>
                        </>
                      )}
                    </div>
                  )
                })()}
                {showCost && (
                  <div>
                    采购单价：
                    {cost.isError ? (
                      <Button variant="link" onClick={() => cost.refetch()}>
                        加载失败，重试
                      </Button>
                    ) : cost.isPending ? (
                      "读取中…"
                    ) : (
                      formatYuan(cost.data.data.acquisition_cents)
                    )}
                  </div>
                )}
                <div>订购配置：{device.configuration_name || "未记录"}</div>
                <div>采购订单：{device.purchase_batch_id && can("arrival-orders:read") ? (
                  <button className="text-primary wrap-anywhere hover:underline" onClick={() => navigate(`/arrival-orders/${device.purchase_batch_id}`)}>
                    {device.order_number || "查看采购订单"}
                  </button>
                ) : device.order_number || "未记录"}</div>
                <div>入库验收时间：{formatDateTime(original?.accepted_at, "yyyy-MM-dd HH:mm")}</div>
              </CardContent>
            </Card>
          </div>

          <div className="col-span-12 md:col-span-4">
            <Card className="h-full">
              <CardHeader className="pb-2">
                <CardDescription className="text-xs">当前实装组件汇总</CardDescription>
                <CardTitle className="text-2xl font-semibold">
                  {currentSummary?.component_count ?? "—"} 件
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                未分配槽位：{currentSummary?.unknown_slot_count ?? 0} 件
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as "original" | "current" | "diff" | "ports" | "mount-history")}
        className="w-full"
      >
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="original">到货原始配置（验收基线 · 只读）</TabsTrigger>
          <TabsTrigger value="current">
            当前配置（v{currentSummary?.configuration_version ?? device?.configuration_version ?? 1}
            ）
          </TabsTrigger>
          <TabsTrigger value="ports">端口实例</TabsTrigger>
          <TabsTrigger value="diff">配置差异对比</TabsTrigger>
          {canReadMountHistory && <TabsTrigger value="mount-history">机位与 IP 履历</TabsTrigger>}
        </TabsList>

        <TabsContent value="original" className="mt-4 space-y-4">
          <Alert>
            <Lock className="size-4" />
            <AlertTitle className="text-xs font-medium">到货原始配置不可修改</AlertTitle>
            <AlertDescription className="text-xs text-muted-foreground">
              此处忠实保留设备在「到货验收通过瞬间」确认的配置快照与验收照片；后续组件补录序列号或变更安装位置，均不会修改此原始基线。
            </AlertDescription>
          </Alert>

          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base">
                    到货原始组件基线 ({original?.component_count ?? originalItems.length} 件)
                  </CardTitle>
                  <CardDescription className="text-xs">
                    {original?.snapshot.manufacturer_name} · {original?.snapshot.name} · 基线动作{" "}
                    {original?.action_id}
                  </CardDescription>
                </div>

                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <Checkbox
                    checked={includeCurrentIdentity}
                    onCheckedChange={(checked) => setIncludeCurrentIdentity(Boolean(checked))}
                  />
                  <span>附加对照：显示当前补录后的组件序列号</span>
                </label>
              </div>
            </CardHeader>

            <CardContent className="space-y-3">
              {originalItems.length === 0 ? (
                <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
                  验收基线无组件条目
                </div>
              ) : (
                <div className="space-y-2">
                  {originalItems.map((item, idx) => (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-xs"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="outline" className="font-mono text-[11px]">
                            #{idx + 1}
                          </Badge>
                          <span className="font-medium">{item.snapshot.name}</span>
                          <AssetStatusBadge state={item.original_placement} />
                          {item.original_slot_key && (
                            <Badge variant="outline" className="font-mono text-[11px]">
                              原始槽位: {item.original_slot_key}
                            </Badge>
                          )}
                        </div>
                        <div className="text-[11px] text-muted-foreground flex flex-wrap items-center gap-3">
                          <span>规格：{formatSpecSummary(item.snapshot.spec)}</span>
                          <span>
                            到货时序列号：
                            <span className="font-mono text-foreground">
                              {item.serial_number_at_receipt ?? "（验收时未录/待补）"}
                            </span>
                          </span>
                          {includeCurrentIdentity && item.current_identity && (
                            <span className="text-primary">
                              当前序列号：
                              <span className="font-mono">
                                {item.current_identity.serial_number ?? "仍待补"}
                              </span>
                            </span>
                          )}
                        </div>
                      </div>

                      {canReadComponents && (
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => navigate(`/assets/components/${item.part_item_id}`)}
                        >
                          组件详情
                          <ArrowRight className="ml-1 size-3.5" />
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                验收照片凭证 ({original?.photos.length ?? 0})
              </CardTitle>
              <CardDescription className="text-xs">验收归档后的原始照片附件</CardDescription>
            </CardHeader>
            <CardContent>
              {!original?.photos || original.photos.length === 0 ? (
                <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
                  暂无关联照片
                </div>
              ) : (
                <div className="grid grid-cols-12 gap-3">
                  {original.photos.map((photo) => (
                    <div
                      key={photo.id}
                      className="col-span-6 sm:col-span-4 md:col-span-3 rounded-lg border overflow-hidden cursor-pointer bg-muted/20"
                      onClick={() => setPreviewPhoto(photo)}
                    >
                      <div className="aspect-video overflow-hidden bg-muted">
                        <img
                          src={attachmentContentUrl(photo.id)}
                          alt={photo.original_filename}
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <div className="flex items-center justify-between px-2.5 py-1.5 text-[11px]">
                        <span className="truncate">{photo.original_filename}</span>
                        <Eye className="size-3.5 shrink-0 text-muted-foreground" />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="current" className="mt-4 space-y-4">
          {!canMoveComponents && (
            <Alert>
              <Info className="size-4" />
              <AlertTitle className="text-xs font-medium">组件安装变更状态说明</AlertTitle>
              <AlertDescription className="text-xs text-muted-foreground">
                {device?.category === "server"
                  ? "当前配置来自实物在位记录。组件拆装可通过上方「发起维修换件」或在服务器台账创建配置调整工单。"
                  : "当前配置来自实物在位记录，后续组件变动将同步更新配置版本。"}
              </AlertDescription>
            </Alert>
          )}

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                当前装机配置（{currentSummary?.component_count ?? "—"} 件）
              </CardTitle>
              <CardDescription className="text-xs">
                配置版本 v{currentSummary?.configuration_version ?? device?.configuration_version} ·
                最近确认时间 {formatDateTime(currentSummary?.confirmed_at, "yyyy-MM-dd HH:mm")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {deviceQuery.isError ? (
                <Button variant="outline" onClick={() => deviceQuery.refetch()}>
                  配置加载失败，重试
                </Button>
              ) : hardwareByKind.size === 0 ? (
                <p>暂无在位组件记录</p>
              ) : (
                Array.from(hardwareByKind, ([kind, groups]) => (
                  <section key={kind} className="space-y-2">
                    <h3 className="text-sm font-medium">{labelComponentKind(kind)}</h3>
                    {groups.map((group) => (
                      <details
                        key={group.revision_id}
                        className="rounded-lg border p-3"
                        onToggle={(e) => {
                          if (e.currentTarget.open) setShowUnitDetails(true)
                        }}
                      >
                        <summary className="cursor-pointer text-sm">
                          {group.name} × {group.quantity} · {formatSpecSummary(group.spec)}
                        </summary>
                        {currentItemsQuery.isError ? (
                          <Button variant="outline" onClick={() => currentItemsQuery.refetch()}>
                            组件加载失败，重试
                          </Button>
                        ) : currentItemsQuery.isPending ? (
                          <Spinner />
                        ) : (
                          (unitsByRevision.get(group.revision_id) ?? []).map((alloc, idx) => (
                            <div
                              key={alloc.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-xs"
                            >
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <Badge variant="outline" className="font-mono text-[11px]">
                                    #{idx + 1}
                                  </Badge>
                                  <span className="font-mono font-semibold">
                                    {alloc.part.internal_code}
                                  </span>
                                  <AssetStatusBadge state={alloc.part.quality_state} />
                                  {alloc.slot_key && (
                                    <Badge variant="outline" className="font-mono text-[11px]">
                                      当前槽位: {alloc.slot_key}
                                    </Badge>
                                  )}
                                </div>
                                <div className="text-[11px] text-muted-foreground flex flex-wrap items-center gap-3">
                                  <span>
                                    当前序列号：
                                    {alloc.part.serial_number ? (
                                      <span className="font-mono text-foreground">
                                        {alloc.part.serial_number}
                                      </span>
                                    ) : (
                                      <span className="text-amber-600 font-medium">待补录</span>
                                    )}
                                  </span>
                                  <span>
                                    记录时间：
                                    {formatDateTime(alloc.recorded_at, "yyyy-MM-dd HH:mm")}
                                  </span>
                                </div>
                              </div>

                              {canReadComponents && (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={() =>
                                    navigate(`/assets/components/${alloc.part_item_id}`)
                                  }
                                >
                                  {alloc.part.serial_number ? "查看组件详情" : "前往补录 SN"}
                                  <ArrowRight className="ml-1 size-3.5" />
                                </Button>
                              )}
                            </div>
                          ))
                        )}
                      </details>
                    ))}
                  </section>
                ))
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="ports" className="mt-4 min-w-0">
          {activeTab === "ports" && canRead && <DevicePorts id={id} />}
        </TabsContent>

        <TabsContent value="diff" className="mt-4 space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base">到货原始配置 vs 当前配置差异</CardTitle>
                  <CardDescription className="text-xs">
                    比对组件去向与槽位变化（不包含组件序列号补录本身，补录属于同一组件身份完善）
                  </CardDescription>
                </div>
                <NativeSelect
                  aria-label="筛选配置差异类型"
                  value={diffFilter}
                  onChange={(e) => setDiffFilter(e.target.value as "all" | ConfigurationDiffKind)}
                >
                  <NativeSelectOption value="all">全部差异条目</NativeSelectOption>
                  <NativeSelectOption value="added">新增 (added)</NativeSelectOption>
                  <NativeSelectOption value="removed">移除 (removed)</NativeSelectOption>
                  <NativeSelectOption value="moved">槽位变更 (moved)</NativeSelectOption>
                  <NativeSelectOption value="unchanged">一致 (unchanged)</NativeSelectOption>
                </NativeSelect>
              </div>
            </CardHeader>

            <CardContent className="space-y-2">
              {original?.hardware && device?.hardware && (
                <dl className="grid gap-3 rounded-lg bg-muted/40 p-3 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-xs text-muted-foreground">验收时装机配置</dt>
                    <dd>{hardwareSummary(original.hardware)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">当前装机配置</dt>
                    <dd>{hardwareSummary(device.hardware)}</dd>
                  </div>
                </dl>
              )}
              {diffItems.length === 0 ? (
                <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
                  当前筛选条件下无差异记录
                </div>
              ) : (
                diffItems.map((row) => {
                  const partInfo = partLookup.get(row.part_item_id)
                  return (
                    <div
                      key={row.part_item_id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <AssetStatusBadge state={row.change} />
                        {partInfo?.internalCode ? (
                          <span className="font-mono font-semibold">{partInfo.internalCode}</span>
                        ) : (
                          <span className="font-mono">组件 ID: {row.part_item_id}</span>
                        )}
                        {partInfo?.name && <span className="font-medium">{partInfo.name}</span>}
                        {partInfo?.serialNumber && (
                          <span className="font-mono text-[11px] text-muted-foreground">
                            SN: {partInfo.serialNumber}
                          </span>
                        )}
                        <span className="text-muted-foreground">
                          原始槽位：{row.original_slot_key ?? "未指定"} → 当前槽位：
                          {row.current_slot_key ?? "未指定"}
                        </span>
                      </div>
                      {canReadComponents && (
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => navigate(`/assets/components/${row.part_item_id}`)}
                        >
                          组件详情
                        </Button>
                      )}
                    </div>
                  )
                })
              )}
            </CardContent>
          </Card>
        </TabsContent>
        {canReadMountHistory && (
          <TabsContent value="mount-history" className="mt-4">
            {activeTab === "mount-history" && <DeviceMountHistory device={id} />}
          </TabsContent>
        )}
      </Tabs>

      <Dialog open={Boolean(previewPhoto)} onOpenChange={(open) => !open && setPreviewPhoto(null)}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="text-sm truncate">
              {previewPhoto?.original_filename}
            </DialogTitle>
          </DialogHeader>
          {previewPhoto && (
            <div className="max-h-[75vh] overflow-auto flex items-center justify-center rounded-md bg-muted/30 p-2">
              <img
                src={attachmentContentUrl(previewPhoto.id)}
                alt={previewPhoto.original_filename}
                className="max-h-[70vh] w-auto object-contain rounded"
              />
            </div>
          )}
        </DialogContent>
      </Dialog>

      <ReceivingHistorySheet
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        title="设备资产"
        recordLabel={device ? `${device.asset_code} (${device.serial_number})` : undefined}
        recordId={id}
        queryKey={(page) => queryKeys.assetDeviceHistory(id, page)}
        fetchHistory={(targetId, params, signal) =>
          assetsService.getDeviceHistory(targetId, params, signal)
        }
      />
    </div>
  )
}
