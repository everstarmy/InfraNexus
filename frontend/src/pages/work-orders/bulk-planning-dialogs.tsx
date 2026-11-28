import { useId, useMemo, useRef, useState, type FormEvent } from "react"
import { useQueries, useQuery } from "@tanstack/react-query"
import { useStore } from "@tanstack/react-form"
import { AlertCircle, CheckCircle2, Plus, Server, X } from "lucide-react"
import { z } from "zod"
import {
  RackElevation,
  RackLocationCascader,
  type RackPreviewPlacement,
} from "@/components/common/location-cascader"
import { FormField, useAppForm } from "@/components/form"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { getErrorMessage } from "@/lib/api-error"
import { cn } from "@/lib/utils"
import {
  mountsService,
  mountRoles,
  type MountPlanItem,
  type MountRackOption,
  type MountRole,
} from "@/services/work-orders"
import { formatDeviceHeadline, formatDeviceModel } from "./device-identity"
import {
  mountUnitRange,
  planConsecutiveAddresses,
  planRackPositions,
  subnetMatchesRole,
} from "./mount-planning"
import { mountQueries } from "./mount-query"

interface PlanDialogProps {
  selected: Set<string>
  items: MountPlanItem[]
  allowSelfOverlap?: boolean
  onApply: (items: MountPlanItem[]) => void
  onClose: () => void
}

type RackChoice = {
  key: number
  rackId: string
  rack?: MountRackOption
  start: string
}

export function RackPlanDialog({
  selected,
  items,
  allowSelfOverlap = false,
  onApply,
  onClose,
}: PlanDialogProps) {
  const groupId = useId()
  const selectedItems = useMemo(
    () => items.filter((item) => selected.has(item.device_id)),
    [items, selected],
  )
  const single = selected.size === 1 ? selectedItems[0] : undefined
  const firstSelected = selectedItems[0]
  const nextKey = useRef(1)
  const [choices, setChoices] = useState<RackChoice[]>(() => [
    { key: 0, rackId: single?.rack_id ?? "", start: String(single?.start_unit || 1) },
  ])
  const [activeChoiceKey, setActiveChoiceKey] = useState<number>(0)

  const unitReads = useQueries({
    queries: choices.map(({ rackId, key }) => ({
      queryKey: mountQueries.options("units", rackId || { key }),
      queryFn: ({ signal }: { signal: AbortSignal }) => mountsService.units(rackId, signal),
      enabled: !!rackId,
      staleTime: 0,
    })),
  })

  const rows = choices.map((choice, index) => {
    const query = unitReads[index]
    const view = query.data?.data
    const option = choice.rack
    const path = option?.path || (single?.rack_id === choice.rackId ? single.rack_path : "")
    const height = view?.units.length ?? option?.height_u
    const start = Number(choice.start)
    const invalid = !!height && (!Number.isInteger(start) || start < 1 || start > height)
    const target =
      view && query.isSuccess && !query.isFetching && !invalid && height
        ? { rack: { id: view.rack_id, path, height_u: height }, units: view.units, start }
        : null
    const freeCount = view ? view.units.filter(({ available }) => available).length : option?.free_units
    return { choice, query, option, path, height, invalid, target, freeCount }
  })

  const activeIndex = Math.max(
    0,
    rows.findIndex((r) => r.choice.key === activeChoiceKey),
  )
  const activeRow = rows[activeIndex] ?? rows[0]

  const otherChosenIds = useMemo(
    () =>
      new Set(
        choices
          .filter((c) => c.key !== activeRow.choice.key && c.rackId)
          .map((c) => c.rackId),
      ),
    [choices, activeRow.choice.key],
  )

  const targets = rows.flatMap(({ target }) => (target ? [target] : []))
  const plan =
    targets.length === choices.length
      ? planRackPositions(items, selected, targets, allowSelfOverlap)
      : null

  // Compute units occupied by OTHER non-selected items in the same draft on the active rack
  const { blockedUnits, previewPlacements } = useMemo(() => {
    const blocked = new Set<number>()
    const placements: RackPreviewPlacement[] = []
    const rackId = activeRow.choice.rackId
    if (!rackId) return { blockedUnits: blocked, previewPlacements: placements }

    for (const item of items) {
      if (item.rack_id !== rackId || selected.has(item.device_id) || item.start_unit <= 0) continue
      for (let u = item.start_unit; u < item.start_unit + Math.max(1, item.height_u); u++) {
        blocked.add(u)
      }
      placements.push({
        startUnit: item.start_unit,
        heightU: Math.max(1, item.height_u),
        label: `本单已排 · ${formatDeviceModel(item) || formatDeviceHeadline(item, item.device_id)}`,
        sublabel: item.serial_number ? `SN: ${item.serial_number}` : undefined,
        active: false,
      })
    }

    const plannedRack = plan?.racks.find((r) => r.rack.id === rackId)
    if (plannedRack) {
      for (const assigned of plannedRack.assigned) {
        placements.push({
          startUnit: assigned.start_unit,
          heightU: Math.max(1, assigned.height_u),
          label: formatDeviceModel(assigned) || formatDeviceHeadline(assigned, assigned.device_id),
          sublabel: assigned.serial_number ? `SN: ${assigned.serial_number}` : undefined,
          active: true,
        })
      }
    }
    return { blockedUnits: blocked, previewPlacements: placements }
  }, [activeRow.choice.rackId, items, plan, selected])

  function changeChoice(key: number, update: Partial<RackChoice>) {
    setChoices((current) =>
      current.map((choice) => (choice.key === key ? { ...choice, ...update } : choice)),
    )
  }

  function apply(event: FormEvent) {
    event.preventDefault()
    event.stopPropagation()
    if (plan && !plan.unplaced.length) {
      onApply(plan.items)
    }
  }

  const activeStartNum = Number(activeRow.choice.start)
  const activeValidStart =
    Number.isInteger(activeStartNum) && activeStartNum >= 1 ? activeStartNum : null
  const activeUnits = activeRow.query.data?.data?.units ?? []

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>设置机位</DialogTitle>
          <DialogDescription>
            {selected.size > 1
              ? `逐级选择目标机柜并在右侧 U 位立面图确认起始位置，为所选 ${selected.size} 台设备排布机位。`
              : `按「数据中心 → 楼栋 → 机房 → 机柜」选择机柜，在右侧立面图直接点选空闲 U 位（设备高度 ${firstSelected?.height_u || 1}U）。`}
          </DialogDescription>
        </DialogHeader>

        <form className="flex flex-col gap-4" onSubmit={apply}>
          <div className="grid grid-cols-12 gap-5">
            {/* Left Column: Streamlined Cascading Dropdowns + Start U */}
            <div className="col-span-12 flex flex-col gap-4 md:col-span-5">
              {/* Compact Multi-Rack Switcher (only shown for multi-device batch planning) */}
              {selected.size > 1 && (
                <div className="flex flex-col gap-2 rounded-xl border bg-surface/50 p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      目标机柜队列（{choices.length}）
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={
                        choices.length >= selected.size || choices.some(({ rackId }) => !rackId)
                      }
                      onClick={() => {
                        const key = nextKey.current++
                        setChoices((current) => [...current, { key, rackId: "", start: "1" }])
                        setActiveChoiceKey(key)
                      }}
                    >
                      <Plus data-icon="inline-start" />
                      添加机柜
                    </Button>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    {rows.map(({ choice, option, path }, idx) => {
                      const isActive = choice.key === activeRow.choice.key
                      return (
                        <div
                          key={choice.key}
                          className={cn(
                            "flex items-center justify-between gap-1.5 rounded-lg border px-2 py-1.5 text-xs transition-colors",
                            isActive
                              ? "border-primary bg-primary/[0.06] font-medium text-foreground"
                              : "bg-background hover:bg-muted/50",
                          )}
                        >
                          <button
                            type="button"
                            aria-label={`目标机柜 ${idx + 1}`}
                            aria-pressed={isActive}
                            onClick={() => setActiveChoiceKey(choice.key)}
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                          >
                            <Badge variant={isActive ? "default" : "secondary"} className="font-mono">
                              #{idx + 1}
                            </Badge>
                            <span className="truncate">
                              {option?.name || path || "待选机柜"}
                            </span>
                            {choice.rackId && (
                              <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                                U{choice.start || 1} 起
                              </span>
                            )}
                          </button>

                          {choices.length > 1 && (
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              aria-label={`移除目标机柜 ${idx + 1}`}
                              onClick={() => {
                                setChoices((current) =>
                                  current.filter(({ key }) => key !== choice.key),
                                )
                                if (isActive) {
                                  const fallback = choices.find(({ key }) => key !== choice.key)
                                  if (fallback) setActiveChoiceKey(fallback.key)
                                }
                              }}
                            >
                              <X />
                            </Button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* 4-Level Lazy Cascading Dropdowns */}
              <div className="flex flex-col gap-3 rounded-xl border bg-surface/40 p-3.5">
                <RackLocationCascader
                  key={activeRow.choice.key}
                  value={activeRow.choice.rackId}
                  initialRack={activeRow.choice.rack}
                  source="work-orders"
                  layout="stacked"
                  disabledRackIds={otherChosenIds}
                  idPrefix={`${groupId}-choice-${activeRow.choice.key}`}
                  onChange={(rack) => {
                    if (!rack) {
                      changeChoice(activeRow.choice.key, {
                        rackId: "",
                        rack: undefined,
                        start: "1",
                      })
                      return
                    }
                    changeChoice(activeRow.choice.key, {
                      rackId: rack.id,
                      rack,
                      start: activeRow.choice.rackId === rack.id ? activeRow.choice.start : "1",
                    })
                  }}
                />

                {/* Start Unit Input (synced bidirectionally with right-hand Elevation) */}
                <Field data-invalid={activeRow.invalid || undefined}>
                  <FieldLabel htmlFor={`${groupId}-unit-${activeRow.choice.key}`} className="text-xs">
                    起始 U 位
                  </FieldLabel>
                  <Input
                    id={`${groupId}-unit-${activeRow.choice.key}`}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={activeRow.height}
                    required
                    disabled={!activeRow.choice.rackId}
                    aria-invalid={activeRow.invalid || undefined}
                    aria-label={`目标机柜 ${activeIndex + 1} 起始 U 位`}
                    value={activeRow.choice.start}
                    className="bg-background font-mono"
                    onChange={(event) =>
                      changeChoice(activeRow.choice.key, { start: event.target.value })
                    }
                  />
                  {activeRow.invalid && (
                    <p className="text-xs text-destructive">
                      请输入 1 到 {activeRow.height} 之间的整数 U 位。
                    </p>
                  )}
                  {activeRow.query.error && (
                    <div
                      className="flex flex-wrap items-center gap-2 text-xs text-destructive"
                      role="alert"
                    >
                      {getErrorMessage(activeRow.query.error, "机位信息加载失败")}
                      <Button
                        size="xs"
                        type="button"
                        variant="outline"
                        onClick={() => void activeRow.query.refetch()}
                      >
                        重试
                      </Button>
                    </div>
                  )}
                </Field>
              </div>

              {plan && (
                <RackPlanPreview plan={plan} single={selected.size === 1} count={selected.size} />
              )}
            </div>

            {/* Right Column: Clean Interactive EIA-310 Rack U-Slot Occupancy Visualizer */}
            <div className="col-span-12 md:col-span-7">
              {activeRow.choice.rackId ? (
                <RackElevation
                  rackName={
                    activeRow.option?.name ||
                    activeRow.path.split(" / ").at(-1) ||
                    "目标机柜"
                  }
                  rackSubtitle={
                    activeRow.option?.security_zone_name
                      ? `${activeRow.path} · ${activeRow.option.security_zone_name}`
                      : activeRow.path || undefined
                  }
                  heightU={activeRow.height || 42}
                  units={activeUnits}
                  loading={activeRow.query.isPending}
                  error={activeRow.query.error}
                  onRetry={() => void activeRow.query.refetch()}
                  onRefresh={() => void activeRow.query.refetch()}
                  isRefreshing={activeRow.query.isFetching}
                  interactive
                  requiredHeightU={firstSelected?.height_u || 1}
                  selectedStartUnit={activeValidStart}
                  allowSelfSubjectIds={allowSelfOverlap ? selected : undefined}
                  previewPlacements={previewPlacements}
                  blockedUnits={blockedUnits}
                  compact
                  maxHeightClassName="max-h-[400px]"
                  onSelectStartUnit={(startUnit) => {
                    changeChoice(activeRow.choice.key, { start: String(startUnit) })
                  }}
                />
              ) : (
                <div className="flex h-full min-h-80 flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed bg-surface/40 p-6 text-center">
                  <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                    <Server className="size-5" />
                  </div>
                  <div className="flex flex-col gap-1">
                    <p className="text-sm font-medium text-foreground">机柜 U 位立面图</p>
                    <p className="max-w-xs text-xs text-muted-foreground">
                      在左侧按「数据中心 → 楼栋 → 机房 → 机柜」逐级选择目标机柜后，此处将实时展示机柜内部 U 位占用情况并支持直接点选。
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={!plan || plan.unplaced.length > 0}>
              <CheckCircle2 data-icon="inline-start" />
              应用机位
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function RackPlanPreview({
  plan,
  single,
  count,
}: {
  plan: ReturnType<typeof planRackPositions>
  single: boolean
  count: number
}) {
  const remaining = plan.unplaced.length
  return (
    <section
      className="flex flex-col gap-2 rounded-lg border bg-surface/60 p-3"
      aria-label="机位预览"
    >
      <p className="text-sm font-medium" role="status">
        已安排 {count - remaining}/{count} 台
      </p>
      {remaining > 0 && (
        <p className="text-xs text-destructive">
          {single
            ? "指定 U 位无法容纳该设备，请调整起始 U 位。"
            : "还有 " + remaining + " 台设备需要连续空闲 U 位，请添加机柜或调整起始 U 位。"}
        </p>
      )}
      <ul className="flex flex-col gap-1.5 text-xs">
        {plan.racks.map(({ rack, assigned }) => (
          <li key={rack.id}>
            <details>
              <summary className="cursor-pointer break-words py-1">
                {rack.path} · {assigned.length} 台 ·{" "}
                {assigned.reduce((total, item) => total + item.height_u, 0)}U
              </summary>
              <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto px-3 py-1">
                {assigned.map((item) => (
                  <li key={item.device_id} className="flex flex-wrap justify-between gap-x-3">
                    <span>{formatDeviceHeadline(item, item.device_id)}</span>
                    <span className="font-mono">
                      {mountUnitRange(item.start_unit, item.height_u)}
                    </span>
                  </li>
                ))}
                {assigned.length === 0 && <li className="text-muted-foreground">没有分配设备</li>}
              </ul>
            </details>
          </li>
        ))}
      </ul>
    </section>
  )
}

interface AddressPlanValues {
  role: MountRole
  subnetId: string
  start: string
  port: string
}

const addressPlanSchema = z.object({
  role: z.enum(["primary_management", "backup_management", "business", "heartbeat"]),
  subnetId: z.string().min(1, "请选择目标子网"),
  start: z.string().trim().pipe(z.ipv4("请输入合法的起始 IPv4 地址（如 10.20.30.20）")),
  port: z.string().max(64, "端口标识不能超过 64 个字符"),
})

export function AddressPlanDialog({
  selected,
  items,
  onApply,
  onClose,
  managementOnly,
}: PlanDialogProps & { managementOnly?: boolean }) {
  const groupId = useId()
  const [search, setSearch] = useState("")
  const [planError, setPlanError] = useState("")
  const term = useDebouncedValue(search.trim(), 250)
  const params = { search: term || undefined, page_size: 100 }
  const subnets = useQuery({
    queryKey: mountQueries.options("subnets", params),
    queryFn: ({ signal }) => mountsService.subnets(params, signal),
  })

  const defaultValues = useMemo<AddressPlanValues>(
    () => ({ role: "primary_management", subnetId: "", start: "", port: "" }),
    [],
  )

  const { form, formRef, submit } = useAppForm<AddressPlanValues>({
    defaultValues,
    schema: addressPlanSchema,
    onSubmit: async (values) => {
      setPlanError("")
      const matched = (subnets.data?.data.items ?? []).find((row) => row.id === values.subnetId)
      if (!matched) {
        setPlanError("未找到所选子网，请重新选择")
        return
      }
      try {
        onApply(
          planConsecutiveAddresses(
            items,
            selected,
            matched,
            values.role,
            values.start.trim(),
            values.port.trim(),
          ),
        )
      } catch (cause) {
        setPlanError(cause instanceof Error ? cause.message : "无法规划地址")
      }
    },
  })

  const role = useStore(form.store, (s) => s.values.role)
  const options = (subnets.data?.data.items ?? []).filter((subnet) =>
    subnetMatchesRole(role, subnet.usage_type),
  )

  const roleItems = Object.entries(mountRoles)
    .filter(
      ([value]) =>
        !managementOnly || value === "primary_management" || value === "backup_management",
    )
    .map(([value, label]) => ({ value, label }))

  const subnetItems = options.map((opt) => ({
    value: opt.id,
    label: `${opt.name} · ${opt.cidr}`,
  }))

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>分配计划 IP</DialogTitle>
          <DialogDescription>
            从起始 IP 按清单顺序分配给 {selected.size}{" "}
            台设备。每台设备的主管理和备用管理地址各可配置一个。
          </DialogDescription>
        </DialogHeader>
        <form
          ref={formRef}
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            event.stopPropagation()
            void submit()
          }}
        >
          <FieldGroup>
            <form.Field name="role">
              {(field) => (
                <FormField field={field} id={`${groupId}-role`} label="地址用途" required>
                  {(props) => (
                    <Select
                      value={field.state.value}
                      items={roleItems}
                      onValueChange={(v) => {
                        if (!v) return
                        field.handleChange(v as MountRole)
                        form.setFieldValue("subnetId", "")
                      }}
                    >
                      <SelectTrigger id={props.id} aria-label="地址用途" className="w-full">
                        <SelectValue placeholder="请选择地址用途" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {roleItems.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>
                              {opt.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  )}
                </FormField>
              )}
            </form.Field>

            <Input
              aria-label="搜索子网"
              placeholder="搜索子网名称或 CIDR"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />

            <form.Field name="subnetId">
              {(field) => (
                <FormField
                  field={field}
                  id={`${groupId}-subnet`}
                  label="目标子网"
                  required
                  description="子网须与计划机柜属于同一安全域。"
                >
                  {(props) => (
                    <div className="flex flex-col gap-2">
                      <Select
                        value={field.state.value}
                        items={subnetItems}
                        onValueChange={(v) => field.handleChange(String(v ?? ""))}
                      >
                        <SelectTrigger
                          id={props.id}
                          aria-label="目标子网"
                          aria-invalid={props["aria-invalid"]}
                          aria-describedby={props["aria-describedby"]}
                          className="w-full"
                        >
                          <SelectValue
                            placeholder={subnets.isPending ? "正在查找子网…" : "请选择子网"}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {subnetItems.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value}>
                                {opt.label}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                      {subnets.error && (
                        <Alert variant="destructive">
                          <AlertCircle />
                          <AlertDescription className="flex flex-wrap items-center gap-2 text-xs">
                            <span>
                              子网加载失败。{getErrorMessage(subnets.error, "请重试。")}
                            </span>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={subnets.isFetching}
                              onClick={() => void subnets.refetch()}
                            >
                              重新加载子网
                            </Button>
                          </AlertDescription>
                        </Alert>
                      )}
                    </div>
                  )}
                </FormField>
              )}
            </form.Field>

            <form.Field name="start">
              {(field) => (
                <FormField field={field} id={`${groupId}-address`} label="起始 IPv4" required>
                  {(props) => (
                    <Input
                      {...props}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="10.20.30.20"
                      className="font-mono"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                    />
                  )}
                </FormField>
              )}
            </form.Field>

            <form.Field name="port">
              {(field) => (
                <FormField field={field} id={`${groupId}-port`} label="端口标识（选填）">
                  {(props) => (
                    <Input
                      {...props}
                      maxLength={64}
                      placeholder="例如 BMC 或 eth0"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(event) => field.handleChange(event.target.value)}
                    />
                  )}
                </FormField>
              )}
            </form.Field>

            {planError && (
              <Alert variant="destructive">
                <AlertCircle />
                <AlertDescription>{planError}</AlertDescription>
              </Alert>
            )}
          </FieldGroup>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit">应用 IP 计划</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
