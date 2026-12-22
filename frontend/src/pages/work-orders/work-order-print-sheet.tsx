import { warrantyLabel } from "@/lib/procurement"
import { useEffect, useMemo, useState } from "react"
import { createPortal } from "react-dom"
import { Printer } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { formatDateTime } from "@/lib/format"
import { hardwareSummary } from "@/pages/assets/hardware-summary"
import {
  mountOutcomes,
  mountRoles,
  mountStates,
  type ConfigurationTaskPayload,
  type ManagementIPTaskPayload,
  type ManualTaskPayload,
  type MountFact,
  type MountOrderDetail,
  type MountTaskPayload,
  type OffboardTaskPayload,
  type RelocateTaskPayload,
  type WarrantyTaskPayload,
  type WorkOrderTask,
} from "@/services/work-orders"
import {
  formatDestinationLabel,
  formatDeviceCurrentLocation,
  formatDeviceModel,
} from "./device-identity"
import { mountUnitRange } from "./mount-planning"
import { buildExecutionTargets, taskPluginRegistry } from "./task-registry"
import { formatRackLabel, formatSubnetLabel } from "./task-target-details"
import type { ExecutionTargetItem } from "./workflow-dialogs"

function isTargetCompleted(task: WorkOrderTask, latest?: MountFact): boolean {
  if (task.state === "completed") return true
  if (!latest || latest.outcome === "restored") return false
  if (task.task_type === "device.offboard") return latest.outcome === "stored"
  return true
}

function buildMaterialSummary(order: MountOrderDetail) {
  const pickupDevices: Array<{ label: string; sn: string; from: string }> = []
  const pickupParts: Array<{
    partName: string
    sn: string
    from: string
    targetDevice: string
    slot?: string
  }> = []
  const returnItems: Array<{ kind: string; desc: string; to: string }> = []

  for (const task of order.tasks) {
    if (task.state === "canceled") continue

    if (task.task_type === "device.mount") {
      const p = task.payload as unknown as MountTaskPayload
      for (const item of p.items ?? []) {
        const dev = order.device_context?.[item.device_id]
        pickupDevices.push({
          label: formatDeviceModel(dev) || item.device_id,
          sn: dev?.serial_number || "—",
          from: dev?.custody_path || dev?.warehouse_name || "库房待定位",
        })
      }
    } else if (task.task_type === "device.configuration") {
      const p = task.payload as unknown as ConfigurationTaskPayload
      const destLabel =
        formatDestinationLabel(p.destination, order.warehouse_context, order.bin_context) ||
        "指定回库库房"
      for (const item of p.items ?? []) {
        const dev = order.device_context?.[item.device_id]
        const devLabel = `${formatDeviceModel(dev) || item.device_id}${dev?.serial_number ? ` (SN:${dev.serial_number})` : ""}`
        for (const ch of item.parts ?? []) {
          const part = order.part_context?.[ch.part_id]
          const partName = part
            ? part.manufacturer_name
              ? `${part.manufacturer_name} ${part.model_name}`
              : part.model_name
            : ch.label || ch.part_id
          const sn = part?.serial_number || part?.internal_code || "—"
          if (ch.operation === "install") {
            pickupParts.push({
              partName,
              sn,
              from: part?.custody_path || "备件库房",
              targetDevice: devLabel,
              slot: ch.slot_key || undefined,
            })
          } else {
            returnItems.push({
              kind: "拆下配件",
              desc: `${partName} (${sn}) ← ${devLabel}`,
              to: ch.repair?.disposition === "vendor" ? ch.repair.vendor : ch.repair ? `${destLabel}（故障件隔离）` : destLabel,
            })
          }
        }
      }
    } else if (task.task_type === "device.offboard") {
      const p = task.payload as unknown as OffboardTaskPayload
      const destLabel =
        formatDestinationLabel(p.destination, order.warehouse_context, order.bin_context) ||
        "指定回库库房"
      for (const item of p.items ?? []) {
        const dev = order.device_context?.[item.device_id]
        returnItems.push({
          kind: "下线设备",
          desc: `${formatDeviceModel(dev) || item.device_id}${dev?.serial_number ? ` (SN:${dev.serial_number})` : ""}`,
          to: destLabel,
        })
      }
    }
  }

  return { pickupDevices, pickupParts, returnItems }
}

function renderPrintInstructions(
  order: MountOrderDetail,
  task: WorkOrderTask,
  target: ExecutionTargetItem,
) {
  const dev = target.deviceId ? order.device_context?.[target.deviceId] : undefined

  if(task.task_type==="cabling.change")return <div>{target.title} · {target.subtitle}</div>
  if (task.task_type === "generic.manual") {
    const p = task.payload as unknown as ManualTaskPayload
    const item = p.items?.find((it) => it.item_key === target.subjectKey)
    return (
      <div className="space-y-1">
        <div className="font-semibold">
          [{item?.required ? "必检" : "可选"}] {target.title}
        </div>
        {item?.description && <div>检查标准：{item.description}</div>}
        {p.instructions && <div className="text-neutral-700">作业说明：{p.instructions}</div>}
      </div>
    )
  }

  switch (task.task_type) {
    case "device.mount": {
      const p = task.payload as unknown as MountTaskPayload
      const item = p.items?.find((i) => i.device_id === target.deviceId)
      if (!item) return null
      const rackName = formatRackLabel(item.rack_id, order.rack_context)
      const rackInfo = order.rack_context?.[item.rack_id]
      const uRange = mountUnitRange(item.start_unit, item.height_u || dev?.height_u || 1)
      return (
        <div className="space-y-1">
          <div>
            <strong>① 物理上架：</strong>
            {rackName} · <strong>{uRange}</strong>
            {rackInfo?.security_zone_name ? `（安全域：${rackInfo.security_zone_name}）` : ""}
          </div>
          {(item.addresses?.length ?? 0) > 0 && (
            <div>
              <strong>② 网络配置：</strong>
              {item.addresses!.map((ip, i) => (
                <div key={i} className="pl-3 font-mono text-[11px]">
                  • {ip.address} ({mountRoles[ip.role] || ip.role}
                  {ip.port ? ` / ${ip.port}` : ""}) —{" "}
                  {formatSubnetLabel(ip.subnet_id, order.subnet_context)}
                </div>
              ))}
            </div>
          )}
        </div>
      )
    }

    case "device.relocate": {
      const p = task.payload as unknown as RelocateTaskPayload
      const item = p.items?.find((i) => i.device_id === target.deviceId)
      if (!item) return null
      const rackName = formatRackLabel(item.rack_id, order.rack_context)
      const targetRack = order.rack_context?.[item.rack_id]
      const uRange = mountUnitRange(item.start_unit, item.height_u || dev?.height_u || 1)
      const crossZone =
        dev?.security_zone_id &&
        targetRack?.security_zone_id &&
        dev.security_zone_id !== targetRack.security_zone_id
      return (
        <div className="space-y-1">
          <div>
            <strong>① 原机位下架</strong> → <strong>② 迁入目标机位：</strong>
            {rackName} · <strong>{uRange}</strong>
          </div>
          {crossZone && targetRack?.security_zone_name && (
            <div className="font-semibold">
              ⚠ 跨安全域迁移：目标安全域 {targetRack.security_zone_name}，请注意线缆与网段核验
            </div>
          )}
        </div>
      )
    }

    case "device.management_ip": {
      const p = task.payload as unknown as ManagementIPTaskPayload
      const item = p.items?.find((i) => i.device_id === target.deviceId)
      if (!item) return null
      const released = (item.release_address_ids ?? []).map((aid) => {
        const match = dev?.allocated_ips?.find((ip) => ip.address_id === aid)
        if (match) {
          return `${match.address} (${mountRoles[match.role] || match.role})`
        }
        return order.address_context?.[aid] || "原管理 IP"
      })
      return (
        <div className="space-y-1">
          {(item.addresses?.length ?? 0) > 0 && (
            <div>
              <strong>新配 IP：</strong>
              {item.addresses!.map((ip, i) => (
                <div key={i} className="pl-3 font-mono text-[11px]">
                  • {ip.address} ({mountRoles[ip.role] || ip.role}
                  {ip.port ? ` / ${ip.port}` : ""}) —{" "}
                  {formatSubnetLabel(ip.subnet_id, order.subnet_context)}
                </div>
              ))}
            </div>
          )}
          {released.length > 0 && (
            <div>
              <strong>清理释放旧 IP：</strong>
              <span className="font-mono">{released.join("、")}</span>
            </div>
          )}
        </div>
      )
    }

    case "device.configuration": {
      const p = task.payload as unknown as ConfigurationTaskPayload
      const item = p.items?.find((i) => i.device_id === target.deviceId)
      if (!item) return null
      const destLabel = formatDestinationLabel(
        p.destination,
        order.warehouse_context,
        order.bin_context,
      )
      return (
        <div className="space-y-1">
          {item.parts.map((ch, idx) => {
            const part = order.part_context?.[ch.part_id]
            const name = part
              ? part.manufacturer_name
                ? `${part.manufacturer_name} ${part.model_name}`
                : part.model_name
              : ch.label || ch.part_id
            const sn = part?.serial_number ? `SN:${part.serial_number}` : part?.internal_code || ""
            return (
              <div key={`${ch.part_id}-${idx}`}>
                <strong>{ch.operation === "install" ? "[+ 加装]" : "[- 拆除]"}</strong> {name}
                {sn ? <span className="font-mono"> ({sn})</span> : null}
                {ch.operation === "install" && part?.custody_path
                  ? ` · 领料：${part.custody_path}`
                  : ""}
                {ch.repair && <span> · {ch.repair.vendor} · {ch.repair.source === "stock" ? "库房垫件，待厂商补件" : "厂商直供 SN " + ch.repair.serial} · {ch.repair.fault} · {ch.repair.disposition === "vendor" ? "故障件交厂商" : "故障件隔离留存"}</span>}
{ch.slot_key ? ` · 槽位：${ch.slot_key}` : ""}
                {ch.operation === "remove" && part?.slot_key && !ch.slot_key
                  ? ` · 原槽位：${part.slot_key}`
                  : ""}
              </div>
            )
          })}
          {destLabel && (
            <div className="font-medium">拆下组件回库位置：{destLabel}</div>
          )}
        </div>
      )
    }

    case "device.warranty": {
      const p = task.payload as unknown as WarrantyTaskPayload
      return (
        <div>
          更新维保期限：<strong>{warrantyLabel(p.warranty)}</strong>
        </div>
      )
    }

    case "device.offboard": {
      const p = task.payload as unknown as OffboardTaskPayload
      const destLabel =
        formatDestinationLabel(p.destination, order.warehouse_context, order.bin_context) ||
        "指定回库库房"
      return (
        <div className="space-y-1">
          <div>
            <strong>四步退网流程：</strong>
            <span className="font-mono">☐ 1.断电 &nbsp;☐ 2.释IP &nbsp;☐ 3.下架 &nbsp;☐ 4.回库</span>
          </div>
          <div>
            <strong>回库位置：</strong>
            {destLabel}
          </div>
        </div>
      )
    }
  }
}

export function WorkOrderPrintSheet({
  order,
  waveGroups,
  factsBySubject,
  onlyPending = false,
  includeSignoff = true,
  printedAt,
}: {
  order: MountOrderDetail
  waveGroups: Array<{ stage: number; tasks: WorkOrderTask[] }>
  factsBySubject: Map<string, MountFact>
  onlyPending?: boolean
  includeSignoff?: boolean
  printedAt?: string
}) {
  const material = useMemo(() => buildMaterialSummary(order), [order])
  const hasMaterial =
    material.pickupDevices.length > 0 ||
    material.pickupParts.length > 0 ||
    material.returnItems.length > 0

  const uniqueDeviceCount = Object.keys(order.device_context ?? {}).length
  const activeTaskCount = order.tasks.filter((t) => t.state !== "canceled").length
  const printTime = printedAt ?? formatDateTime(new Date().toISOString())

  const executorNames = useMemo(() => {
    const names = new Set<string>()
    for (const t of order.tasks) {
      if (t.state === "canceled") continue
      if (t.assignee_name) names.add(t.assignee_name)
    }
    return [...names].join("、") || "按角色池认领"
  }, [order.tasks])

  let seq = 0

  const printableWaves = waveGroups
    .map((group) => {
      const tasks = group.tasks
        .filter((t) => t.state !== "canceled")
        .map((task) => {
          const allTargets = buildExecutionTargets(task, order.device_context)
          const filteredTargets = onlyPending
            ? allTargets.filter(
                (tg) => !isTargetCompleted(task, factsBySubject.get(`${task.id}:${tg.subjectKey}`)),
              )
            : allTargets
          return { task, allTargets, filteredTargets }
        })
        .filter(({ task, filteredTargets }) => {
          if (onlyPending && task.execution_mode !== "auto" && filteredTargets.length === 0) {
            return false
          }
          if (onlyPending && task.execution_mode === "auto" && task.state === "completed") {
            return false
          }
          return true
        })
      return { stage: group.stage, tasks }
    })
    .filter((g) => g.tasks.length > 0)

  return (
    <div
      className="mx-auto w-full bg-white text-black"
      style={{ fontSize: "12px", lineHeight: 1.45 }}
    >
      {/* Document Header */}
      <div className="flex items-start justify-between gap-4 border-b-2 border-black pb-3">
        <div>
          <div className="text-[11px] font-medium tracking-wider text-neutral-600 uppercase">
            InfraNexus · 机房现场施工单
          </div>
          <h1 className="mt-0.5 text-lg font-bold text-black">{order.title}</h1>
        </div>
        <div className="shrink-0 rounded border border-black px-3 py-1.5 text-right">
          <div className="font-mono text-sm font-bold">{order.number}</div>
          <div className="text-[11px] text-neutral-700">
            状态：{mountStates[order.state] ?? order.state} · 打印：{printTime}
          </div>
        </div>
      </div>

      {/* Key Meta Table */}
      <table className="mt-3 w-full border-collapse text-xs">
        <tbody>
          <tr>
            <td className="w-[14%] border border-neutral-400 bg-neutral-100 px-2 py-1 font-semibold">
              工单创建人
            </td>
            <td className="w-[36%] border border-neutral-400 px-2 py-1">
              {order.creator_name || "—"}（{formatDateTime(order.created_at)}）
            </td>
            <td className="w-[16%] border border-neutral-400 bg-neutral-100 px-2 py-1 font-semibold">
              允许执行确认人
            </td>
            <td className="w-[34%] border border-neutral-400 px-2 py-1">
              {order.approved_by_name || "待确认"}
              {order.approved_at ? `（${formatDateTime(order.approved_at)}）` : ""}
            </td>
          </tr>
          <tr>
            <td className="border border-neutral-400 bg-neutral-100 px-2 py-1 font-semibold">
              指定执行人
            </td>
            <td className="border border-neutral-400 px-2 py-1">{executorNames}</td>
            <td className="border border-neutral-400 bg-neutral-100 px-2 py-1 font-semibold">
              工单规模
            </td>
            <td className="border border-neutral-400 px-2 py-1">
              {activeTaskCount} 项有效任务 · 涉及 {uniqueDeviceCount} 台设备
              {order.workflow_snapshot?.name ? ` · ${order.workflow_snapshot.name}` : ""}
            </td>
          </tr>
          {order.notes && (
            <tr>
              <td className="border border-neutral-400 bg-neutral-100 px-2 py-1 font-semibold">
                施工备注
              </td>
              <td colSpan={3} className="border border-neutral-400 px-2 py-1 whitespace-pre-wrap">
                {order.notes}
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {/* Pre-work Material Preparation Summary */}
      {hasMaterial && (
        <section className="mt-4" style={{ breakInside: "avoid" }}>
          <h2 className="mb-1.5 border-l-4 border-black pl-2 text-xs font-bold">
            一、施工前领料与退库清单（请先前往库房备料）
          </h2>
          <div className="rounded border border-neutral-400 p-2.5 text-[11px]">
            {material.pickupDevices.length > 0 && (
              <div className="mb-2">
                <div className="font-bold">
                  1. 需领出上架服务器（共 {material.pickupDevices.length} 台）：
                </div>
                <ul className="mt-0.5 space-y-0.5 pl-4">
                  {material.pickupDevices.map((d, i) => (
                    <li key={i}>
                      ☐ {d.label} · <span className="font-mono">SN: {d.sn}</span> · 库位：{d.from}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {material.pickupParts.length > 0 && (
              <div className="mb-2">
                <div className="font-bold">
                  {material.pickupDevices.length > 0 ? "2" : "1"}. 需从库房领出加装配件（共{" "}
                  {material.pickupParts.length} 件）：
                </div>
                <ul className="mt-0.5 space-y-0.5 pl-4">
                  {material.pickupParts.map((p, i) => (
                    <li key={i}>
                      ☐ {p.partName}（<span className="font-mono">{p.sn}</span>）· 领料位置：
                      <strong>{p.from}</strong> → 装入 {p.targetDevice}
                      {p.slot ? ` [${p.slot}]` : ""}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {material.returnItems.length > 0 && (
              <div>
                <div className="font-bold">
                  需拆下并交接的物资（共 {material.returnItems.length} 项）：
                </div>
                <ul className="mt-0.5 space-y-0.5 pl-4">
                  {material.returnItems.map((r, i) => (
                    <li key={i}>
                      ☐ [{r.kind}] {r.desc} → 回库至：<strong>{r.to}</strong>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Wave-by-Wave Action Checklist */}
      <section className="mt-4">
        <h2 className="mb-2 border-l-4 border-black pl-2 text-xs font-bold">
          {hasMaterial ? "二" : "一"}、分波次现场施工操作清单（请逐项核对设备型号与 SN 后执行）
        </h2>

        {printableWaves.length === 0 ? (
          <div className="rounded border border-neutral-400 bg-neutral-50 px-3 py-4 text-center text-xs text-neutral-700">
            {onlyPending
              ? "当前工单所有现场施工条目均已报工完成，暂无待执行项（取消勾选「仅打印待执行条目」可打印完整归档施工单）。"
              : "当前工单暂无有效施工条目。"}
          </div>
        ) : (
          <div className="space-y-4">
            {printableWaves.map((group) => (
              <div key={group.stage} className="space-y-2.5">
                {group.tasks.map(({ task, allTargets, filteredTargets }) => {
                  const plugin = taskPluginRegistry[task.task_type]

                  return (
                    <div key={task.id} className="space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2 border border-black bg-neutral-100 px-2.5 py-1 text-xs font-bold">
                        <span>
                          [第 {group.stage} 波次] {task.title}
                          {plugin?.label && plugin.label !== task.title.trim()
                            ? `（${plugin.label}）`
                            : ""}
                        </span>
                        <span className="font-normal text-neutral-700">
                          执行方式：{task.execution_mode === "auto" ? "系统自动" : "人工现场"} ·
                          负责人：{task.assignee_name || "待认领池"}
                        </span>
                      </div>

                      {task.execution_mode === "auto" ? (
                        <div className="border border-t-0 border-neutral-400 px-2.5 py-1.5 text-[11px] text-neutral-700">
                          本子任务由系统自动执行，现场无需人工操作（涉及 {allTargets.length} 项）。
                        </div>
                      ) : filteredTargets.length === 0 ? (
                        <div className="border border-t-0 border-neutral-400 px-2.5 py-1.5 text-[11px] text-neutral-700">
                          当前筛选条件下无可打印条目。
                        </div>
                      ) : (
                        <table className="w-full border-collapse text-[11px]">
                          <thead>
                            <tr className="bg-neutral-50">
                              <th className="w-[6%] whitespace-nowrap border border-neutral-400 px-1 py-1 text-center font-semibold">
                                序号
                              </th>
                              <th className="w-[24%] border border-neutral-400 px-2 py-1 text-left font-semibold">
                                设备型号 / 序列号 (SN)
                              </th>
                              <th className="w-[19%] border border-neutral-400 px-2 py-1 text-left font-semibold">
                                原位置 / 当前状态
                              </th>
                              <th className="w-[27%] border border-neutral-400 px-2 py-1 text-left font-semibold">
                                具体施工操作指令
                              </th>
                              <th className="w-[13%] whitespace-nowrap border border-neutral-400 px-1.5 py-1 text-center font-semibold">
                                现场勾选
                              </th>
                              <th className="w-[11%] whitespace-nowrap border border-neutral-400 px-1.5 py-1 text-left font-semibold">
                                备注 / 核对
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredTargets.map((target) => {
                              seq++
                              const dev = target.deviceId
                                ? order.device_context?.[target.deviceId]
                                : undefined
                              const latest = factsBySubject.get(`${task.id}:${target.subjectKey}`)
                              const done = isTargetCompleted(task, latest)
                              const hw = dev?.hardware?.length
                                ? hardwareSummary(dev.hardware)
                                : dev?.configuration_name || ""
                              const needsNet =
                                task.task_type === "device.mount" ||
                                task.task_type === "device.management_ip"

                              return (
                                <tr
                                  key={`${task.id}-${target.subjectKey}`}
                                  style={{ breakInside: "avoid" }}
                                >
                                  <td className="border border-neutral-400 px-1 py-1.5 text-center font-mono font-bold">
                                    {seq}
                                  </td>
                                  <td className="border border-neutral-400 px-2 py-1.5 align-top">
                                    {task.task_type === "cabling.change" ? (
                                      <span className="font-semibold">线路变更</span>
                                    ) : task.task_type === "generic.manual" ? (
                                      <span className="font-semibold">人工核验项</span>
                                    ) : (
                                      <div className="space-y-0.5">
                                        <div className="font-bold">
                                          {formatDeviceModel(dev) || target.title}
                                          {dev?.height_u ? ` (${dev.height_u}U)` : ""}
                                        </div>
                                        {dev?.serial_number && (
                                          <div className="font-mono font-semibold">
                                            SN: {dev.serial_number}
                                          </div>
                                        )}
                                        {hw && (
                                          <div className="text-[10px] text-neutral-700">{hw}</div>
                                        )}
                                      </div>
                                    )}
                                  </td>
                                  <td className="border border-neutral-400 px-2 py-1.5 align-top">
                                    {!target.deviceId ? (
                                      <span className="text-neutral-600">—</span>
                                    ) : (
                                      <div className="space-y-0.5">
                                        <div>{formatDeviceCurrentLocation(dev)}</div>
                                        {(dev?.allocated_ips?.length ?? 0) > 0 && (
                                          <div className="font-mono text-[10px] text-neutral-700">
                                            IP: {dev!.allocated_ips!.map((ip) => ip.address).join(", ")}
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </td>
                                  <td className="border border-neutral-400 px-2 py-1.5 align-top">
                                    {renderPrintInstructions(order, task, target)}
                                  </td>
                                  <td className="border border-neutral-400 px-1.5 py-1.5 text-center align-top font-mono">
                                    {done ? (
                                      <div className="space-y-0.5">
                                        <div className="whitespace-nowrap font-bold">☑ 已报工</div>
                                        {latest?.outcome && (
                                          <div className="text-[10px] whitespace-nowrap">
                                            {mountOutcomes[latest.outcome] ?? latest.outcome}
                                          </div>
                                        )}
                                      </div>
                                    ) : (
                                      <div className="space-y-1 pl-1 text-left whitespace-nowrap">
                                        <div>☐ 完成</div>
                                        {needsNet && <div>☐ 连通</div>}
                                      </div>
                                    )}
                                  </td>
                                  <td className="border border-neutral-400 px-1.5 py-1.5 align-top text-[10px] text-neutral-700">
                                    {latest?.evidence || ""}
                                  </td>
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      )}
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Sign-off & Exception Notes */}
      {includeSignoff && (
        <section className="mt-5" style={{ breakInside: "avoid" }}>
          <h2 className="mb-1.5 border-l-4 border-black pl-2 text-xs font-bold">
            {hasMaterial ? "三" : "二"}、现场异常记录与签字确认
          </h2>
          <div className="mb-3 rounded border border-neutral-400 px-2.5 py-2 text-[11px]">
            <div className="font-semibold text-neutral-700">现场异常 / 变更补充说明：</div>
            <div className="mt-5 border-b border-dashed border-neutral-400" />
            <div className="mt-5 border-b border-dashed border-neutral-400" />
          </div>
          <table className="w-full border-collapse text-xs">
            <tbody>
              <tr>
                <td className="w-1/3 border border-neutral-400 px-2.5 py-3 align-top">
                  <div className="font-semibold">现场执行人签字：</div>
                  <div className="mt-6 text-[11px] text-neutral-700">
                    完成时间：20___年___月___日 ___:___
                  </div>
                </td>
                <td className="w-1/3 border border-neutral-400 px-2.5 py-3 align-top">
                  <div className="font-semibold">机房陪同 / 复核签字：</div>
                  <div className="mt-6 text-[11px] text-neutral-700">
                    复核时间：20___年___月___日 ___:___
                  </div>
                </td>
                <td className="w-1/3 border border-neutral-400 px-2.5 py-3 align-top">
                  <div className="font-semibold">验收人签字：</div>
                  <div className="mt-6 text-[11px] text-neutral-700">
                    验收时间：20___年___月___日 ___:___
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      )}
    </div>
  )
}

export function WorkOrderPrintDialog({
  open,
  order,
  waveGroups,
  factsBySubject,
  onClose,
}: {
  open: boolean
  order: MountOrderDetail
  waveGroups: Array<{ stage: number; tasks: WorkOrderTask[] }>
  factsBySubject: Map<string, MountFact>
  onClose: () => void
}) {
  const [onlyPending, setOnlyPending] = useState(false)
  const [includeSignoff, setIncludeSignoff] = useState(true)
  const [printing, setPrinting] = useState(false)

  useEffect(() => {
    if (!printing) return
    document.body.classList.add("printing-work-order")
    const cleanup = () => {
      document.body.classList.remove("printing-work-order")
      setPrinting(false)
    }
    window.addEventListener("afterprint", cleanup)
    const timer = window.setTimeout(() => {
      window.print()
      // Fallback cleanup in environments where afterprint does not fire synchronously
      window.setTimeout(cleanup, 500)
    }, 50)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener("afterprint", cleanup)
      document.body.classList.remove("printing-work-order")
    }
  }, [printing])

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
        <DialogContent className="flex max-h-[calc(100svh-2rem)] flex-col gap-4 sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Printer className="size-4 text-primary" />
              打印纸质施工单 · {order.number}
            </DialogTitle>
            <DialogDescription>
              已按 A4 纸张黑白高对比度排版，包含领料/回库清单、逐台设备型号与 SN 施工指令及现场签字栏。
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-surface/60 px-3 py-2">
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <Switch
                  id="print-only-pending"
                  checked={onlyPending}
                  onCheckedChange={setOnlyPending}
                />
                <Label htmlFor="print-only-pending" className="cursor-pointer text-xs font-normal">
                  仅打印待执行条目
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  id="print-include-signoff"
                  checked={includeSignoff}
                  onCheckedChange={setIncludeSignoff}
                />
                <Label
                  htmlFor="print-include-signoff"
                  className="cursor-pointer text-xs font-normal"
                >
                  包含现场异常记录与签字栏
                </Label>
              </div>
            </div>

            <Button type="button" size="sm" onClick={() => setPrinting(true)}>
              <Printer data-icon="inline-start" />
              立即打印 / 导出 PDF
            </Button>
          </div>

          <div className="min-h-0 flex-1 overflow-auto rounded-xl border bg-muted/50 p-3 sm:p-6">
            <div className="mx-auto min-w-[680px] max-w-[794px] rounded-md border bg-white p-6 shadow-sm sm:p-8">
              <WorkOrderPrintSheet
                order={order}
                waveGroups={waveGroups}
                factsBySubject={factsBySubject}
                onlyPending={onlyPending}
                includeSignoff={includeSignoff}
              />
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              关闭预览
            </Button>
            <Button type="button" onClick={() => setPrinting(true)}>
              <Printer data-icon="inline-start" />
              立即打印 / 导出 PDF
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {printing &&
        createPortal(
          <div data-work-order-print-root="true" className="hidden print:block">
            <WorkOrderPrintSheet
              order={order}
              waveGroups={waveGroups}
              factsBySubject={factsBySubject}
              onlyPending={onlyPending}
              includeSignoff={includeSignoff}
            />
          </div>,
          document.body,
        )}
    </>
  )
}
