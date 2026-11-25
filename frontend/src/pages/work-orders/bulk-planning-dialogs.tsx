import { useId, useRef, useState, type FormEvent } from "react"
import { useQueries, useQuery } from "@tanstack/react-query"
import { Plus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { getErrorMessage } from "@/lib/api-error"
import {
  mountsService,
  mountRoles,
  type MountPlanItem,
  type MountRackOption,
  type MountRole,
} from "@/services/work-orders"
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
  const single =
    selected.size === 1 ? items.find((item) => selected.has(item.device_id)) : undefined
  const nextKey = useRef(1)
  const [search, setSearch] = useState("")
  const [choices, setChoices] = useState<RackChoice[]>(() => [
    { key: 0, rackId: single?.rack_id ?? "", start: String(single?.start_unit || 1) },
  ])
  const term = useDebouncedValue(search.trim(), 250)
  const params = { search: term || undefined, page_size: 100 }
  const racks = useQuery({
    queryKey: mountQueries.options("racks", params),
    queryFn: ({ signal }) => mountsService.racks(params, signal),
  })
  const unitReads = useQueries({
    queries: choices.map(({ rackId, key }) => ({
      queryKey: mountQueries.options("units", rackId || { key }),
      queryFn: ({ signal }: { signal: AbortSignal }) => mountsService.units(rackId, signal),
      enabled: !!rackId,
      staleTime: 0,
    })),
  })
  const options = racks.data?.data.items ?? []
  const chosenIds = new Set(choices.map(({ rackId }) => rackId).filter(Boolean))
  const rows = choices.map((choice, index) => {
    const query = unitReads[index]
    const view = query.data?.data
    const option = options.find(({ id }) => id === choice.rackId) ?? choice.rack
    const path = option?.path || (single?.rack_id === choice.rackId ? single.rack_path : "")
    const height = view?.units.length ?? option?.height_u
    const start = Number(choice.start)
    const invalid = !!height && (!Number.isInteger(start) || start < 1 || start > height)
    const target =
      view && query.isSuccess && !query.isFetching && !invalid && height
        ? { rack: { id: view.rack_id, path, height_u: height }, units: view.units, start }
        : null
    return { choice, query, option, path, height, invalid, target }
  })
  const targets = rows.flatMap(({ target }) => (target ? [target] : []))
  const plan =
    targets.length === choices.length
      ? planRackPositions(items, selected, targets, allowSelfOverlap)
      : null

  function changeChoice(key: number, update: Partial<RackChoice>) {
    setChoices((current) =>
      current.map((choice) => (choice.key === key ? { ...choice, ...update } : choice)),
    )
  }

  function apply(event: FormEvent) {
    event.preventDefault()
    if (plan && !plan.unplaced.length) {
      onApply(plan.items)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>设置机位</DialogTitle>
          <DialogDescription>
            {selected.size > 1
              ? "为所选 " + selected.size + " 台设备排 U，按添加顺序优先使用靠前的机柜。"
              : "为所选设备指定准确的起始 U 位。"}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={apply}>
          <Input
            aria-label="搜索机柜"
            placeholder="搜索数据中心、机房或机柜"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {(racks.data?.data.total ?? 0) > options.length && (
            <p className="text-xs text-muted-foreground">可缩小搜索范围查找更多机柜。</p>
          )}
          {racks.error && (
            <p className="text-sm text-destructive" role="alert">
              {getErrorMessage(racks.error, "机柜列表加载失败")}
            </p>
          )}
          {rows.map(({ choice, query, option, path, height, invalid }, index) => {
            const rackInput = groupId + "-rack-" + choice.key
            const unitInput = groupId + "-unit-" + choice.key
            const candidateOptions = options.filter(
              ({ id }) => id === choice.rackId || !chosenIds.has(id),
            )
            return (
              <div
                key={choice.key}
                className="grid grid-cols-12 items-end gap-2 rounded-lg border p-3"
              >
                <div className="col-span-12 min-w-0 space-y-1.5 sm:col-span-8">
                  <Label htmlFor={rackInput}>
                    目标机柜{selected.size > 1 ? " " + (index + 1) : ""}
                  </Label>
                  <NativeSelect
                    id={rackInput}
                    className="w-full min-w-0"
                    value={choice.rackId}
                    onChange={(event) => {
                      const id = event.target.value
                      changeChoice(choice.key, {
                        rackId: id,
                        rack: options.find((rack) => rack.id === id),
                        start: "1",
                      })
                    }}
                  >
                    <NativeSelectOption value="">
                      {racks.isPending ? "正在查找机柜…" : "请选择机柜"}
                    </NativeSelectOption>
                    {choice.rackId && !candidateOptions.some(({ id }) => id === choice.rackId) && (
                      <NativeSelectOption value={choice.rackId}>
                        {path || "原计划机柜"}
                        {height ? " · " + height + "U" : ""}
                      </NativeSelectOption>
                    )}
                    {candidateOptions.map((rack) => (
                      <NativeSelectOption key={rack.id} value={rack.id}>
                        {rack.path} · {rack.height_u}U
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>
                <div className="col-span-10 space-y-1.5 sm:col-span-3">
                  <Label htmlFor={unitInput}>起始 U 位</Label>
                  <Input
                    id={unitInput}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={height}
                    required
                    disabled={!choice.rackId}
                    aria-invalid={invalid || undefined}
                    value={choice.start}
                    onChange={(event) => changeChoice(choice.key, { start: event.target.value })}
                  />
                </div>
                {choices.length > 1 && (
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className="col-span-2 justify-self-end sm:col-span-1"
                    aria-label={"移除目标机柜 " + (index + 1)}
                    onClick={() =>
                      setChoices((current) => current.filter(({ key }) => key !== choice.key))
                    }
                  >
                    <X />
                  </Button>
                )}
                {choice.rackId && query.isFetching && (
                  <p className="col-span-12 text-xs text-muted-foreground" role="status">
                    正在读取机柜空闲 U 位…
                  </p>
                )}
                {query.error && (
                  <div
                    className="col-span-12 flex flex-wrap items-center gap-2 text-xs text-destructive"
                    role="alert"
                  >
                    {getErrorMessage(query.error, "机位信息加载失败")}
                    <Button
                      size="xs"
                      type="button"
                      variant="outline"
                      onClick={() => void query.refetch()}
                    >
                      重试
                    </Button>
                  </div>
                )}
                {invalid && (
                  <p className="col-span-12 text-xs text-destructive">
                    请输入 1 到 {height} 之间的整数 U 位。
                  </p>
                )}
                {!query.isFetching && option && height !== undefined && query.isSuccess && (
                  <p className="col-span-12 text-xs text-muted-foreground">
                    机柜当前空闲 {query.data.data.units.filter(({ available }) => available).length}
                    U
                  </p>
                )}
              </div>
            )
          })}
          {selected.size > 1 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={choices.length >= selected.size || choices.some(({ rackId }) => !rackId)}
              onClick={() => {
                const key = nextKey.current++
                setChoices((current) => [...current, { key, rackId: "", start: "1" }])
              }}
            >
              <Plus />
              添加机柜
            </Button>
          )}
          {plan && (
            <RackPlanPreview plan={plan} single={selected.size === 1} count={selected.size} />
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={!plan || plan.unplaced.length > 0}>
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
    <section className="space-y-2 rounded-lg border bg-muted/30 p-3" aria-label="机位预览">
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
      <ul className="space-y-1.5 text-xs">
        {plan.racks.map(({ rack, assigned }) => (
          <li key={rack.id}>
            <details>
              <summary className="cursor-pointer break-words py-1">
                {rack.path} · {assigned.length} 台 ·{" "}
                {assigned.reduce((total, item) => total + item.height_u, 0)}U
              </summary>
              <ul className="max-h-40 space-y-1 overflow-y-auto px-3 py-1">
                {assigned.map((item) => (
                  <li key={item.device_id} className="flex flex-wrap justify-between gap-x-3">
                    <span>{item.asset_code}</span>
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

export function AddressPlanDialog({
  selected,
  items,
  onApply,
  onClose,
  managementOnly,
}: PlanDialogProps & { managementOnly?: boolean }) {
  const groupId = useId()
  const [search, setSearch] = useState("")
  const [role, setRole] = useState<MountRole>("primary_management")
  const [subnetId, setSubnetId] = useState("")
  const [start, setStart] = useState("")
  const [port, setPort] = useState("")
  const [error, setError] = useState("")
  const term = useDebouncedValue(search.trim(), 250)
  const params = { search: term || undefined, page_size: 100 }
  const subnets = useQuery({
    queryKey: mountQueries.options("subnets", params),
    queryFn: ({ signal }) => mountsService.subnets(params, signal),
  })
  const options = (subnets.data?.data.items ?? []).filter((subnet) =>
    subnetMatchesRole(role, subnet.usage_type),
  )
  const subnet = options.find((row) => row.id === subnetId)
  function apply(event: FormEvent) {
    event.preventDefault()
    if (!subnet) return
    try {
      onApply(planConsecutiveAddresses(items, selected, subnet, role, start, port))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法规划地址")
    }
  }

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
        <form className="space-y-3" onSubmit={apply}>
          <div className="space-y-1.5">
            <Label htmlFor={groupId + "-role"}>用途</Label>
            <NativeSelect
              id={groupId + "-role"}
              className="w-full"
              value={role}
              onChange={(event) => {
                setRole(event.target.value as MountRole)
                setSubnetId("")
              }}
            >
              {Object.entries(mountRoles)
                .filter(
                  ([value]) =>
                    !managementOnly ||
                    value === "primary_management" ||
                    value === "backup_management",
                )
                .map(([value, label]) => (
                  <NativeSelectOption key={value} value={value}>
                    {label}
                  </NativeSelectOption>
                ))}
            </NativeSelect>
          </div>
          <Input
            aria-label="搜索子网"
            placeholder="搜索子网名称或 CIDR"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <div className="space-y-1.5">
            <Label htmlFor={groupId + "-subnet"}>子网</Label>
            <NativeSelect
              id={groupId + "-subnet"}
              className="w-full"
              value={subnetId}
              onChange={(event) => setSubnetId(event.target.value)}
            >
              <NativeSelectOption value="">
                {subnets.isPending ? "正在查找子网…" : "请选择子网"}
              </NativeSelectOption>
              {options.map((option) => (
                <NativeSelectOption key={option.id} value={option.id}>
                  {option.name} · {option.cidr}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <p className="text-xs text-muted-foreground">子网须与计划机柜属于同一安全域。</p>
            {subnets.error && (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm text-destructive" role="alert">
                  子网加载失败。{getErrorMessage(subnets.error, "请重试。")}
                </p>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={subnets.isFetching}
                  onClick={() => void subnets.refetch()}
                >
                  重新加载子网
                </Button>
              </div>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={groupId + "-address"}>起始 IPv4</Label>
            <Input
              id={groupId + "-address"}
              required
              inputMode="decimal"
              autoComplete="off"
              placeholder="10.20.30.20"
              value={start}
              onChange={(event) => setStart(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={groupId + "-port"}>端口标识（选填）</Label>
            <Input
              id={groupId + "-port"}
              maxLength={64}
              placeholder="例如 BMC 或 eth0"
              value={port}
              onChange={(event) => setPort(event.target.value)}
            />
          </div>
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={!subnet || !start.trim()}>
              应用 IP 计划
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
