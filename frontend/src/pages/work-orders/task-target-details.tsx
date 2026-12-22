import { warrantyLabel } from "@/lib/procurement"
import {
  ArrowRight,
  Check,
  ClipboardCheck,
  Cpu,
  HardDrive,
  Network,
  PackageMinus,
  ShieldCheck,
  Wrench,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent } from "@/components/ui/card"
import { formatDateTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { SubnetDTO } from "@/services/ipam"
import {
  mountRoles,
  type ConfigurationTaskPayload,
  type ManagementIPTaskPayload,
  type ManualTaskPayload,
  type MountDeviceOption,
  type MountFact,
  type MountOrderDetail,
  type MountRackOption,
  type MountTaskPayload,
  type OffboardTaskPayload,
  type RelocateTaskPayload,
  type WarrantyTaskPayload,
  type WorkOrderTask,
  type WorkPartOption,
} from "@/services/work-orders"
import {
  DeviceNameplate,
  formatDestinationLabel,
  formatDeviceCurrentLocation,
} from "./device-identity"
import { mountUnitRange } from "./mount-planning"
import type { ExecutionTargetItem } from "./workflow-dialogs"

function resolveStepIndex(order: MountOrderDetail): number {
  switch (order.state) {
    case "draft":
    case "rejected":
      return 0
    case "submitted":
      return 1
    case "approved":
    case "executing":
      return 2
    case "acceptance_pending":
    case "completed":
      return 3
    default:
      return 0
  }
}

export function WorkOrderProgressStepper({ order }: { order: MountOrderDetail }) {
  const activeIdx = resolveStepIndex(order)
  const pendingStep = order.approval_steps.find((s) => s.state === "pending")
  const activeTasks = order.tasks.filter((t) => t.state !== "canceled")
  const totalTasks = activeTasks.length
  const completedTasks = activeTasks.filter((t) => t.state === "completed").length
  const autoTasks = activeTasks.filter((t) => t.execution_mode === "auto").length
  const acceptorRoles = order.workflow_snapshot?.acceptor_roles ?? []
  const taskAssignees = [
    ...new Set(activeTasks.map((t) => t.assignee_name).filter(Boolean) as string[]),
  ]
  const executorActor =
    order.acceptance_submitted_by_name ||
    taskAssignees.join("、") ||
    (order.started_by_name && order.started_by_name !== order.approved_by_name
      ? order.started_by_name
      : "") ||
    (totalTasks > 0 && autoTasks === totalTasks ? "系统自动执行" : "待执行人认领")

  const stages = [
    {
      key: "create",
      stepNo: "1",
      title: "1. 工单创建人",
      actor: order.creator_name || "发起人",
      timeText: formatDateTime(order.created_at),
      done: order.state !== "draft" && order.state !== "rejected",
      active: order.state === "draft" || order.state === "rejected",
      statusText:
        order.state === "draft"
          ? "草稿编写中"
          : order.state === "rejected"
            ? "已驳回待修订"
            : "已提交需求",
    },
    {
      key: "approve",
      stepNo: "2",
      title: "2. 允许执行确认人",
      actor:
        order.approved_by_name ||
        (order.workflow_snapshot?.approval_mode === "none"
          ? "免审批自动通过"
          : pendingStep
            ? `待签核：${pendingStep.step_name}`
            : "等待审批人确认"),
      timeText: order.approved_at ? formatDateTime(order.approved_at) : "锁定预占",
      done:
        order.state === "approved" ||
        order.state === "executing" ||
        order.state === "acceptance_pending" ||
        order.state === "completed",
      active: order.state === "submitted",
      statusText:
        order.state === "submitted"
          ? "待允许执行确认"
          : activeIdx >= 2
            ? "已允许执行"
            : "未开始",
    },
    {
      key: "execute",
      stepNo: "3",
      title: "3. 工单执行人",
      actor: executorActor,
      timeText: order.acceptance_submitted_at
        ? formatDateTime(order.acceptance_submitted_at)
        : order.started_at
          ? formatDateTime(order.started_at)
          : autoTasks > 0
            ? `含 ${autoTasks} 项自动`
            : "现场逐条施工",
      done: order.state === "acceptance_pending" || order.state === "completed",
      active: order.state === "approved" || order.state === "executing",
      statusText:
        order.state === "executing"
          ? `执行中 ${completedTasks}/${totalTasks}`
          : order.state === "approved"
            ? `待开始 · ${totalTasks} 项`
            : activeIdx >= 3
              ? `已完成 ${completedTasks}/${totalTasks}`
              : "等待批准",
    },
    {
      key: "accept",
      stepNo: "4",
      title: "4. 验收人",
      actor:
        order.completed_by_name ||
        (order.acceptance_submitted_by_name
          ? `${order.acceptance_submitted_by_name} 已提请`
          : acceptorRoles.length > 0
            ? `角色：${acceptorRoles.join(" / ")}`
            : "非执行人核验归档"),
      timeText: order.completed_at
        ? formatDateTime(order.completed_at)
        : order.acceptance_submitted_at
          ? formatDateTime(order.acceptance_submitted_at)
          : "核验后落账",
      done: order.state === "completed",
      active: order.state === "acceptance_pending",
      statusText:
        order.state === "completed"
          ? "已验收归档"
          : order.state === "acceptance_pending"
            ? "待验收确认"
            : "待提交验收",
    },
  ]

  return (
    <Card size="sm" aria-label="工单四步流转进度">
      <CardContent>
        <ol className="grid grid-cols-12 gap-2.5">
          {stages.map((st, idx) => (
            <li
              key={st.key}
              className={cn(
                "relative col-span-12 flex items-center gap-2 rounded-lg px-2.5 py-2 transition-colors md:col-span-6 xl:col-span-3",
                st.active && "bg-primary/5 ring-1 ring-primary/25",
                st.done && "bg-surface/60",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums",
                  st.done
                    ? "bg-success text-success-foreground"
                    : st.active
                      ? "bg-primary text-primary-foreground ring-4 ring-primary/15"
                      : "bg-muted text-muted-foreground",
                )}
              >
                {st.done ? <Check className="size-3" /> : st.stepNo}
              </span>

              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-xs font-semibold text-foreground">{st.title}</span>
                  <Badge
                    variant={st.done ? "secondary" : st.active ? "default" : "outline"}
                    className="h-4.5 px-1.5 text-[11px]"
                  >
                    {st.statusText}
                  </Badge>
                </div>
                <div className="flex min-w-0 items-center justify-between gap-1.5 text-xs">
                  <span
                    title={st.actor}
                    className="min-w-0 truncate font-medium text-foreground/90"
                  >
                    {st.actor}
                  </span>
                  <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                    {st.timeText}
                  </span>
                </div>
              </div>

              {idx < stages.length - 1 && (
                <span
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute top-1/2 -right-2 hidden h-px w-2.5 -translate-y-1/2 xl:block",
                    st.done ? "bg-success/60" : "bg-border",
                  )}
                />
              )}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  )
}

export function formatSubnetLabel(subnetId: string, subnets?: Record<string, SubnetDTO>) {
  const s = subnets?.[subnetId]
  if (!s) return subnetId
  return `${s.name || s.cidr} (${s.cidr}${s.vlan_id ? ` · VLAN ${s.vlan_id}` : ""})`
}

export function formatRackLabel(rackId: string, racks?: Record<string, MountRackOption>) {
  const r = racks?.[rackId]
  if (!r) return rackId || "未指定机柜"
  return r.path || r.name
}

export interface TargetChangeSummary {
  beforeText: string
  afterText: string
  actionHeadline: string
  quickPresets: string[]
  crossZoneName?: string
}

export function summarizeTargetChange({
  task,
  target,
  latestFact,
  deviceContext,
  rackContext,
  partContext,
  warehouseContext,
  binContext,
}: {
  task: WorkOrderTask
  target: ExecutionTargetItem
  latestFact?: MountFact
  deviceContext?: Record<string, MountDeviceOption>
  rackContext?: Record<string, MountRackOption>
  subnetContext?: Record<string, SubnetDTO>
  partContext?: Record<string, WorkPartOption>
  warehouseContext?: Record<string, string>
  binContext?: Record<string, string>
}): TargetChangeSummary {
  const dev = target.deviceId ? deviceContext?.[target.deviceId] : undefined
  const currentLoc = formatDeviceCurrentLocation(dev)

  if(task.task_type==="cabling.change")return {beforeText:target.subtitle||"",afterText:target.title,actionHeadline:target.title,quickPresets:[]}
  if (task.task_type === "generic.manual") {
    const p = task.payload as unknown as ManualTaskPayload
    const item = p.items?.find((it) => it.item_key === target.subjectKey)
    return {
      beforeText: item?.required ? "人工必检项" : "人工可选项",
      afterText: item?.description || p.instructions || target.title,
      actionHeadline: `现场检查确认：${target.title}`,
      quickPresets: [
        "现场逐项核验无异常，符合变更预期",
        "双路供电、指示灯与线缆标签均已复核通过",
      ],
    }
  }

  switch (task.task_type) {
    case "device.mount": {
      const p = task.payload as unknown as MountTaskPayload
      const item = p.items?.find((i) => i.device_id === target.deviceId)
      const rackName = item?.rack_id ? formatRackLabel(item.rack_id, rackContext) : "待指定机柜"
      const uRange = item?.start_unit
        ? mountUnitRange(item.start_unit, item.height_u || dev?.height_u || 1)
        : "待排U"
      const ipStr =
        item?.addresses && item.addresses.length > 0
          ? ` · 配 IP ${item.addresses.map((ip) => ip.address).join(", ")}`
          : ""
      return {
        beforeText: `在库（${dev?.custody_path || dev?.warehouse_name || "库房"}）`,
        afterText: `上架至 ${rackName} · ${uRange}${ipStr}`,
        actionHeadline: `领出设备上架至「${rackName} · ${uRange}」${ipStr ? "并完成网口配置" : ""}`,
        quickPresets: [
          "已核对设备型号与SN，完成导轨上架、双路加电与网线连接",
          "已按目标U位安装固定，BMC与管理地址连通测试正常",
        ],
      }
    }
    case "device.relocate": {
      const p = task.payload as unknown as RelocateTaskPayload
      const item = p.items?.find((i) => i.device_id === target.deviceId)
      const targetRack = item?.rack_id ? rackContext?.[item.rack_id] : undefined
      const rackName = item?.rack_id ? formatRackLabel(item.rack_id, rackContext) : "待指定机柜"
      const uRange = item?.start_unit
        ? mountUnitRange(item.start_unit, item.height_u || dev?.height_u || 1)
        : "待排U"
      const crossZone =
        dev?.security_zone_id &&
        targetRack?.security_zone_id &&
        dev.security_zone_id !== targetRack.security_zone_id
          ? targetRack.security_zone_name || "新安全域"
          : undefined
      return {
        beforeText: currentLoc,
        afterText: `迁入 ${rackName} · ${uRange}`,
        actionHeadline: `从原机位拆出，搬迁安装至「${rackName} · ${uRange}」`,
        crossZoneName: crossZone,
        quickPresets: [
          "已核对型号与SN，从原机柜安全下架并迁入目标机柜U位固定通电",
          "已完成物理迁柜与线缆重接，现场面板状态正常",
        ],
      }
    }
    case "device.management_ip": {
      const p = task.payload as unknown as ManagementIPTaskPayload
      const item = p.items?.find((i) => i.device_id === target.deviceId)
      const currentIps =
        dev?.allocated_ips?.map((ip) => ip.address).join(", ") || "无在用管理 IP"
      const addIps = item?.addresses?.map((ip) => ip.address).join(", ") || ""
      const relCount = item?.release_address_ids?.length ?? 0
      const summaryParts = [
        addIps ? `分配 ${addIps}` : "",
        relCount > 0 ? `释放 ${relCount} 个旧 IP` : "",
      ].filter(Boolean)
      return {
        beforeText: `在用 IP：${currentIps}`,
        afterText: summaryParts.join(" · ") || "管理地址调整",
        actionHeadline: `登录带外/系统切换管理地址（${summaryParts.join("，") || "按计划配置"}）`,
        quickPresets: [
          "已完成新管理IP配置并Ping/SSH验证网络可达",
          "已切换BMC管理网段，旧地址已清理下线",
        ],
      }
    }
    case "device.configuration": {
      const p = task.payload as unknown as ConfigurationTaskPayload
      const item = p.items?.find((i) => i.device_id === target.deviceId)
      const changes = (item?.parts ?? []).map((ch) => {
        const part = partContext?.[ch.part_id]
        const name = part ? part.model_name : ch.label || "指定配件"
        return `${ch.operation === "install" ? "加装" : "拆除"} ${name}${ch.slot_key ? `[${ch.slot_key}]` : ""}`
      })
      const destLabel = formatDestinationLabel(p.destination, warehouseContext, binContext)
      return {
        beforeText: currentLoc,
        afterText:
          changes.join("；") + (destLabel ? `（拆件回库：${destLabel}）` : ""),
        actionHeadline: `开箱执行配件变更：${changes.join("、") || "按计划拆装配件"}`,
        quickPresets: [
          "已核对配件型号与SN，完成拆装并通过POST自检识别",
          "配件变更完成，拆下组件已贴标交接回库",
        ],
      }
    }
    case "device.warranty": {
      const p = task.payload as unknown as WarrantyTaskPayload
      const oldW = warrantyLabel(dev?.warranty)
      const newW = warrantyLabel(p.warranty)
      return {
        beforeText: oldW,
        afterText: `更新为 ${newW}`,
        actionHeadline: `更新设备维保台账：${newW}`,
        quickPresets: ["已核对原厂服务合同号并更新维保期限"],
      }
    }
    case "device.offboard": {
      const p = task.payload as unknown as OffboardTaskPayload
      const destLabel =
        formatDestinationLabel(p.destination, warehouseContext, binContext) || "指定库房"
      const presetByOutcome: Record<string, string> = {
        "": "已通知业务停机并拔除双路电源线完成断电",
        powered_off: "已清理带外与业务管理IP配置，确认地址可释放回收",
        ips_released: "已拆除网线光纤与导轨，将服务器安全移出机柜",
        dismounted: `已将下线服务器送达「${destLabel}」完成入库清点交接`,
      }
      return {
        beforeText: currentLoc,
        afterText: `退网下线并回库至「${destLabel}」`,
        actionHeadline: `分步退网下线 → 最终回库至「${destLabel}」`,
        quickPresets: [
          presetByOutcome[latestFact?.outcome ?? ""] ||
            "已核对型号与SN，按退网规程完成当前阶段操作",
        ],
      }
    }
  }
}

const WRAPPING_BADGE_CLS =
  "h-auto max-w-full shrink whitespace-normal break-words py-0.5 text-left leading-snug"

export function TaskTargetDetails({
  task,
  target,
  latestFact,
  deviceContext,
  rackContext,
  subnetContext,
  partContext,
  addressContext,
  warehouseContext,
  binContext,
  leading,
  trailing,
}: {
  task: WorkOrderTask
  target: ExecutionTargetItem
  latestFact?: MountFact
  deviceContext?: Record<string, MountDeviceOption>
  rackContext?: Record<string, MountRackOption>
  subnetContext?: Record<string, SubnetDTO>
  partContext?: Record<string, WorkPartOption>
  addressContext?: Record<string, string>
  warehouseContext?: Record<string, string>
  binContext?: Record<string, string>
  leading?: React.ReactNode
  trailing?: React.ReactNode
}) {
  const dev = target.deviceId ? deviceContext?.[target.deviceId] : undefined

  if(task.task_type==="cabling.change")return <div className="flex flex-wrap items-center gap-2">{leading}<strong>{target.title}</strong><span className="break-all text-xs">{target.subtitle}</span>{trailing}</div>
  if (task.task_type === "generic.manual") {
    const p = task.payload as unknown as ManualTaskPayload
    const item = p.items?.find((it) => it.item_key === target.subjectKey)
    return (
      <div className="grid min-w-0 flex-1 grid-cols-1 gap-2.5 text-xs md:grid-cols-[minmax(0,1fr)_auto] md:items-start md:gap-x-4">
        <div className="flex min-w-0 items-start gap-2.5 sm:gap-3 md:col-start-1 md:row-start-1">
          {leading}
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <ClipboardCheck className="size-4 shrink-0 text-primary" />
              <span className="break-words">{target.title}</span>
            </span>
            <Badge variant={item?.required ? "secondary" : "outline"}>
              {item?.required ? "必检项" : "可选项"}
            </Badge>
          </div>
        </div>
        {(item?.description || p.instructions) && (
          <div className="flex min-w-0 flex-col gap-1 rounded-lg border border-primary/20 border-l-4 border-l-primary bg-primary/[0.04] px-3 py-2.5 text-xs sm:px-3.5 md:col-span-2 md:row-start-2">
            <div className="font-semibold text-primary">具体核验要求</div>
            {item?.description && (
              <div className="break-words text-foreground/90">• 检查标准：{item.description}</div>
            )}
            {p.instructions && (
              <div className="break-words text-muted-foreground">• 作业说明：{p.instructions}</div>
            )}
          </div>
        )}
        {trailing && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 md:col-start-2 md:row-start-1 md:flex-col md:items-end md:justify-start md:gap-1.5 md:border-t-0 md:pt-0">
            {trailing}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="grid min-w-0 flex-1 grid-cols-1 gap-2.5 text-xs md:grid-cols-[minmax(0,1fr)_auto] md:items-start md:gap-x-4">
      <div className="flex min-w-0 items-start gap-2.5 sm:gap-3 md:col-start-1 md:row-start-1">
        {leading}
        <DeviceNameplate
          dev={dev}
          fallbackTitle={target.title}
          copyableSn
          showHardware
          showLocation
          showIps
        />
      </div>

      {/* 突出展示：占满整行宽度，消除右侧空白 */}
      <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-primary/20 border-l-4 border-l-primary bg-primary/[0.04] px-3 py-2.5 text-xs sm:px-3.5 md:col-span-2 md:row-start-2">
        <div className="flex items-center gap-1.5 font-semibold text-primary">
          <Wrench className="size-3.5 shrink-0" />
          <span>具体执行动作</span>
        </div>

        {task.task_type === "device.mount" &&
          (() => {
            const p = task.payload as unknown as MountTaskPayload
            const item = p.items?.find((i) => i.device_id === target.deviceId)
            if (!item) return null
            const targetRack = item.rack_id ? rackContext?.[item.rack_id] : undefined
            const uRange = mountUnitRange(
              item.start_unit,
              item.height_u || dev?.height_u || 1,
            )
            return (
              <ol className="flex min-w-0 flex-col gap-1.5 text-foreground/90">
                <li className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="shrink-0 font-mono font-bold text-primary">①</span>
                  <HardDrive className="size-3.5 shrink-0 text-primary/80" />
                  <span className="shrink-0">物理上架至目标机柜槽位：</span>
                  <Badge
                    variant="outline"
                    className={cn(WRAPPING_BADGE_CLS, "rounded-md bg-card font-mono font-semibold")}
                  >
                    {formatRackLabel(item.rack_id, rackContext)} · {uRange}
                  </Badge>
                  {targetRack?.security_zone_name && (
                    <Badge variant="secondary" className={WRAPPING_BADGE_CLS}>
                      安全域：{targetRack.security_zone_name}
                    </Badge>
                  )}
                </li>
                {(item.addresses?.length ?? 0) > 0 && (
                  <li className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="shrink-0 font-mono font-bold text-primary">②</span>
                    <Network className="size-3.5 shrink-0 text-primary/80" />
                    <span className="shrink-0">配置网络地址并测试连通：</span>
                    {item.addresses!.map((ip) => (
                      <Badge
                        key={`${ip.subnet_id}-${ip.address}`}
                        variant="secondary"
                        className={cn(WRAPPING_BADGE_CLS, "font-mono")}
                      >
                        {ip.address} · {mountRoles[ip.role] || ip.role}
                        {ip.port ? ` (${ip.port})` : ""} ·{" "}
                        {formatSubnetLabel(ip.subnet_id, subnetContext)}
                      </Badge>
                    ))}
                  </li>
                )}
              </ol>
            )
          })()}

        {task.task_type === "device.relocate" &&
          (() => {
            const p = task.payload as unknown as RelocateTaskPayload
            const item = p.items?.find((i) => i.device_id === target.deviceId)
            if (!item) return null
            const targetRack = item.rack_id ? rackContext?.[item.rack_id] : undefined
            const crossZone = Boolean(
              dev?.security_zone_id &&
                targetRack?.security_zone_id &&
                dev.security_zone_id !== targetRack.security_zone_id,
            )
            return (
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-foreground/90">
                <span className="break-words">
                  从{" "}
                  <strong className="font-medium text-foreground">
                    {dev?.rack_path || "原机柜"}{" "}
                    {dev?.start_unit ? mountUnitRange(dev.start_unit, dev.height_u) : ""}
                  </strong>{" "}
                  下架
                </span>
                <ArrowRight className="size-3.5 shrink-0 text-primary" />
                <span className="shrink-0">迁入目标机位：</span>
                <Badge
                  variant="outline"
                  className={cn(WRAPPING_BADGE_CLS, "rounded-md bg-card font-mono font-semibold")}
                >
                  {formatRackLabel(item.rack_id, rackContext)} ·{" "}
                  {mountUnitRange(item.start_unit, item.height_u || dev?.height_u || 1)}
                </Badge>
                {crossZone && targetRack?.security_zone_name && (
                  <Badge
                    variant="outline"
                    className={cn(WRAPPING_BADGE_CLS, "border-warning/50 text-warning")}
                  >
                    跨安全域迁至 {targetRack.security_zone_name}
                  </Badge>
                )}
              </div>
            )
          })()}

        {task.task_type === "device.management_ip" &&
          (() => {
            const p = task.payload as unknown as ManagementIPTaskPayload
            const item = p.items?.find((i) => i.device_id === target.deviceId)
            if (!item) return null
            const releasedList = (item.release_address_ids ?? []).map((aid) => {
              const match = dev?.allocated_ips?.find((ip) => ip.address_id === aid)
              if (match) {
                return `${match.address} (${mountRoles[match.role] || match.role}${match.port ? ` · ${match.port}` : ""})`
              }
              return addressContext?.[aid] || "原管理 IP"
            })
            return (
              <div className="flex min-w-0 flex-col gap-1.5 text-foreground/90">
                {(item.addresses?.length ?? 0) > 0 && (
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Network className="size-3.5 shrink-0 text-primary/80" />
                    <span className="shrink-0">配置新管理 IP：</span>
                    {item.addresses!.map((ip) => (
                      <Badge
                        key={`${ip.subnet_id}-${ip.address}`}
                        variant="secondary"
                        className={cn(WRAPPING_BADGE_CLS, "font-mono")}
                      >
                        {ip.address} · {mountRoles[ip.role] || ip.role}
                        {ip.port ? ` (${ip.port})` : ""} ·{" "}
                        {formatSubnetLabel(ip.subnet_id, subnetContext)}
                      </Badge>
                    ))}
                  </div>
                )}
                {releasedList.length > 0 && (
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="shrink-0">停用并释放原 IP：</span>
                    {releasedList.map((txt, idx) => (
                      <Badge
                        key={idx}
                        variant="destructive"
                        className={cn(WRAPPING_BADGE_CLS, "font-mono")}
                      >
                        释放 {txt}
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            )
          })()}

        {task.task_type === "device.configuration" &&
          (() => {
            const p = task.payload as unknown as ConfigurationTaskPayload
            const item = p.items?.find((i) => i.device_id === target.deviceId)
            if (!item) return null
            const destLabel = formatDestinationLabel(
              p.destination,
              warehouseContext,
              binContext,
            )
            return (
              <div className="flex min-w-0 flex-col gap-1.5 text-foreground/90">
                <div className="flex min-w-0 flex-wrap gap-1.5">
                  {item.parts.map((ch, idx) => {
                    const part = partContext?.[ch.part_id]
                    const partTitle = part
                      ? [
                          part.model_name,
                          part.serial_number ? `SN:${part.serial_number}` : undefined,
                          part.custody_path || undefined,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : ch.label || "指定配件"
                    return (
                      <Badge
                        key={`${ch.part_id}-${idx}`}
                        variant={ch.operation === "install" ? "secondary" : "outline"}
                        className={cn(WRAPPING_BADGE_CLS, "items-start rounded-md")}
                      >
                        <Cpu data-icon="inline-start" className="mt-0.5 shrink-0" />
                        <span>
                          {ch.operation === "install" ? "加装配件" : "拆除配件"}：{partTitle}
                          {ch.repair && <span> · {ch.repair.vendor} · {ch.repair.source === "stock" ? "库房垫件，待厂商补件" : "厂商直供 SN " + ch.repair.serial} · {ch.repair.fault} · {ch.repair.disposition === "vendor" ? "故障件交厂商" : "故障件隔离留存"}</span>}
{ch.slot_key ? ` [槽位: ${ch.slot_key}]` : ""}
                        </span>
                      </Badge>
                    )
                  })}
                </div>
                {destLabel && (
                  <div className="break-words text-muted-foreground">
                    拆下配件交接回库位置：
                    <strong className="font-medium text-foreground">{destLabel}</strong>
                  </div>
                )}
              </div>
            )
          })()}

        {task.task_type === "device.warranty" &&
          (() => {
            const p = task.payload as unknown as WarrantyTaskPayload
            return (
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-foreground/90">
                <ShieldCheck className="size-3.5 shrink-0 text-primary" />
                <span className="break-words">
                  维保变更为：<strong>{warrantyLabel(p.warranty)}</strong>
                </span>
                {dev?.warranty?.months !== undefined && (
                  <span className="break-words text-muted-foreground">
                    （变更前：{dev.warranty.months} 个月
                    {dev.warranty.provider ? ` / ${dev.warranty.provider}` : ""}）
                  </span>
                )}
              </div>
            )
          })()}

        {task.task_type === "device.offboard" &&
          (() => {
            const p = task.payload as unknown as OffboardTaskPayload
            const destLabel = formatDestinationLabel(
              p.destination,
              warehouseContext,
              binContext,
            )
            const steps = [
              { code: "powered_off", label: "① 断电停机" },
              { code: "ips_released", label: "② 释放 IP" },
              { code: "dismounted", label: "③ 拆机出柜" },
              { code: "stored", label: "④ 回库交接" },
            ]
            const currentStepIdx = steps.findIndex((s) => s.code === latestFact?.outcome)
            return (
              <div className="flex min-w-0 flex-col gap-1.5 text-foreground/90">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <PackageMinus className="size-3.5 shrink-0 text-primary" />
                  <span className="shrink-0">严格按序推进：</span>
                  {steps.map((st, idx) => (
                    <Badge
                      key={st.code}
                      variant={
                        currentStepIdx >= idx
                          ? "default"
                          : currentStepIdx + 1 === idx
                            ? "secondary"
                            : "outline"
                      }
                    >
                      {st.label}
                    </Badge>
                  ))}
                </div>
                {destLabel && (
                  <div className="break-words text-muted-foreground">
                    下线设备回库目标位置：
                    <strong className="font-medium text-foreground">{destLabel}</strong>
                  </div>
                )}
              </div>
            )
          })()}
      </div>

      {trailing && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 md:col-start-2 md:row-start-1 md:flex-col md:items-end md:justify-start md:gap-1.5 md:border-t-0 md:pt-0">
          {trailing}
        </div>
      )}
    </div>
  )
}
