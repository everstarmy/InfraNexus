import { useState } from "react"
import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { addDays, format, isValid, parseISO, startOfDay } from "date-fns"
import { DataTableDateRangeFilter } from "@/components/data-table"
import { SearchPicker } from "@/components/receiving/search-picker"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { queryKeys } from "@/lib/query-keys"
import { assetsService } from "@/services/assets"

export const serverHardwareFilters = [
  { field: "cpu_model_id", kind: "cpu", label: "CPU 型号" },
  { field: "memory_model_id", kind: "memory", label: "内存型号" },
  { field: "disk_model_id", kind: "disk", label: "硬盘型号" },
  { field: "nic_model_id", kind: "nic", label: "网卡型号" },
  { field: "hba_model_id", kind: "hba", label: "HBA 型号" },
  { field: "controller_model_id", kind: "controller", label: "RAID 卡型号" },
] as const

const serverPrimaryFilterFields = ["purchase_batch_id", "room_id", "rack_id"] as const
const serverSecondaryFilterFields = [
  ...serverHardwareFilters.map(({ field }) => field),
  "management_ip",
  "warranty_contract_no",
  "warranty_state",
  "warranty_months",
  "warranty_end_from",
  "warranty_end_to",
] as const
const serverFilterFields = [...serverPrimaryFilterFields, ...serverSecondaryFilterFields] as const

type ServerFilterField = (typeof serverFilterFields)[number]
export type ServerFilters = Partial<Record<ServerFilterField, string>>

export const warrantyFilterStates: Readonly<Record<string, string>> = {
  active: "在保",
  expiring: "30 天内到期",
  expired: "已到期",
  pending: "待生效",
  unset: "未约定",
}

const warrantyDatePresets = [30, 90].map((days) => ({
  label: `未来 ${days} 天`,
  range: (today: Date) => ({ from: startOfDay(today), to: addDays(today, days) }),
}))

export function isIPv4(value: string) {
  const parts = value.split(".")
  return (
    parts.length === 4 &&
    parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
  )
}

function isValidWarrantyMonths(value: string) {
  return /^(0|[1-9]\d{0,2})$/.test(value) && Number(value) <= 600
}

function dateValue(value?: string) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined
  const date = parseISO(value)
  return isValid(date) ? date : undefined
}

export function readServerFilters(params: URLSearchParams): ServerFilters {
  return Object.fromEntries(
    serverFilterFields.flatMap((field) => {
      const value = params.get(field)
      return value ? [[field, value]] : []
    }),
  )
}

export function validServerFilters(filters: ServerFilters): ServerFilters {
  const entries = serverFilterFields.flatMap((field): [ServerFilterField, string][] => {
    const value = filters[field]
    if (!value) return []
    if (field === "management_ip" && !isIPv4(value)) return []
    if (field === "warranty_state" && !Object.hasOwn(warrantyFilterStates, value)) return []
    if (field === "warranty_months" && !isValidWarrantyMonths(value)) return []
    if ((field === "warranty_end_from" || field === "warranty_end_to") && !dateValue(value))
      return []
    return [[field, value]]
  })
  const next: ServerFilters = Object.fromEntries(entries)
  if (
    next.warranty_end_from &&
    next.warranty_end_to &&
    next.warranty_end_from > next.warranty_end_to
  ) {
    delete next.warranty_end_to
  }
  return next
}

export function countSecondaryServerFilters(filters: ServerFilters): number {
  const count = serverSecondaryFilterFields.reduce(
    (count, field) => count + Number(Boolean(filters[field])),
    0,
  )
  return count - Number(Boolean(filters.warranty_end_from && filters.warranty_end_to))
}

export function warrantyPeriodLabel(months: string) {
  return months === "0" ? "固定起止日期" : months + " 个月"
}

function WarrantyPeriodPicker({
  value,
  onChange,
}: {
  value?: string
  onChange: (value: string) => void
}) {
  const [search, setSearch] = useState("")
  const term = search.trim()
  const choices = term
    ? isValidWarrantyMonths(term)
      ? [term]
      : []
    : [...new Set(["0", "12", "24", "36", "48", "60", ...(value ? [value] : [])])]
  if (term && "固定起止日期".includes(term) && !choices.includes("0")) choices.push("0")
  const options = term
    ? choices.map((id) => ({ id, label: warrantyPeriodLabel(id) }))
    : [
        { id: "all", label: "全部维保周期" },
        ...choices.map((id) => ({ id, label: warrantyPeriodLabel(id) })),
      ]
  return (
    <div className="w-44 max-w-full">
      <SearchPicker
        label="按维保周期筛选（输入月数）"
        valueLabel={value ? `维保：${warrantyPeriodLabel(value)}` : "全部维保周期"}
        selectedId={value || "all"}
        options={options}
        onSelect={(id) => onChange(id === "all" ? "" : id)}
        onClear={value ? () => onChange("") : undefined}
        clearLabel="清除维保周期筛选"
        search={search}
        onSearch={setSearch}
        onOpenChange={(open) => {
          if (!open) setSearch("")
        }}
      />
    </div>
  )
}

export function useServerFilterOption(kind: string, value?: string, roomId?: string) {
  const params = { option_id: value, room_id: roomId }
  return useQuery({
    queryKey: queryKeys.assetDeviceFilterOptions(kind, params),
    queryFn: ({ signal }) => assetsService.deviceFilterOptions({ kind, ...params }, signal),
    select: ({ data }) => data.items.find(({ id }) => id === value)?.label,
    enabled: Boolean(value),
    staleTime: 60_000,
    retry: false,
  })
}

export function ServerFilterPicker({
  kind,
  label,
  value,
  roomId,
  disabledReason,
  onChange,
}: {
  kind: string
  label: string
  value?: string
  roomId?: string
  disabledReason?: string
  onChange: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState("")
  const term = useDebouncedValue(search.trim(), 250)
  const choices = useInfiniteQuery({
    queryKey: queryKeys.assetDeviceFilterOptions(kind, { term, room_id: roomId }),
    queryFn: ({ signal, pageParam }) =>
      assetsService.deviceFilterOptions(
        { kind, search: term || undefined, page: pageParam, room_id: roomId },
        signal,
      ),
    initialPageParam: 1,
    getNextPageParam: ({ data }) =>
      data.total > data.page * data.page_size ? data.page + 1 : undefined,
    enabled: open && !disabledReason,
    retry: false,
  })
  const options = choices.data?.pages.flatMap(({ data }) => data.items) ?? []
  const matched = options.find(({ id }) => id === value)
  const current = useServerFilterOption(kind, disabledReason || matched ? undefined : value, roomId)
  const resolvedLabel = matched?.label ?? current.data
  const valueLabel = value
    ? resolvedLabel
      ? `${label}：${resolvedLabel}`
      : current.isPending
        ? `读取${label}…`
        : `已选${label}`
    : `全部${label}`
  const displayedOptions = term ? options : [{ id: "all", label: `全部${label}` }, ...options]
  return (
    <div className="w-44 max-w-full" title={disabledReason}>
      <SearchPicker
        label={"按" + label + "筛选"}
        valueLabel={valueLabel}
        disabled={Boolean(disabledReason)}
        disabledReason={disabledReason}
        selectedId={value || "all"}
        options={displayedOptions}
        onSelect={(id) => onChange(id === "all" ? "" : id)}
        onClear={value ? () => onChange("") : undefined}
        clearLabel={`清除${label}筛选`}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) setSearch("")
        }}
        search={search}
        onSearch={setSearch}
        message={
          choices.isPending ? (
            <p className="p-3 text-sm text-muted-foreground">加载中…</p>
          ) : choices.isError ? (
            <Button type="button" variant="ghost" onClick={() => void choices.refetch()}>
              加载失败，重试
            </Button>
          ) : undefined
        }
        footer={
          choices.hasNextPage && (
            <Button
              className="w-full"
              type="button"
              variant="ghost"
              disabled={choices.isFetchingNextPage}
              onClick={() => void choices.fetchNextPage()}
            >
              加载更多
            </Button>
          )
        }
      />
    </div>
  )
}

export function ServerModelFilters({
  value,
  ipInput,
  onIpInputChange,
  onChange,
}: {
  value: ServerFilters
  ipInput: string
  onIpInputChange: (next: string) => void
  onChange: (next: Partial<ServerFilters>) => void
}) {
  const trimmedIp = ipInput.trim()
  const invalidIp = Boolean(trimmedIp) && !isIPv4(trimmedIp)
  return (
    <>
      {serverHardwareFilters.map(({ field, kind, label }) => (
        <ServerFilterPicker
          key={field}
          kind={kind}
          label={label}
          value={value[field]}
          onChange={(next) => onChange({ [field]: next })}
        />
      ))}
      <div className="flex items-center gap-1.5">
        <Input
          className="h-8 w-44 text-xs"
          aria-label="管理 IPv4 地址"
          aria-invalid={invalidIp}
          title={invalidIp ? "请输入完整 IPv4 地址，例如 10.41.0.20" : "管理 IPv4 地址"}
          placeholder="管理 IPv4 地址"
          value={ipInput}
          onChange={(event) => onIpInputChange(event.target.value)}
        />
        {invalidIp && (
          <span role="status" className="text-xs whitespace-nowrap text-destructive">
            请输入完整 IPv4（如 10.41.0.20）
          </span>
        )}
      </div>
      <Input aria-label="维保合同号" placeholder="完整维保合同号" maxLength={128} className="h-8 w-44 text-xs" value={value.warranty_contract_no ?? ""} onChange={(e)=>onChange({warranty_contract_no:e.target.value})} />
      <Select
        items={[
          { value: "__all__", label: "全部维保状态" },
          ...Object.entries(warrantyFilterStates).map(([state, label]) => ({
            value: state,
            label,
          })),
        ]}
        value={value.warranty_state ? value.warranty_state : "__all__"}
        onValueChange={(next) => onChange({ warranty_state: !next || next === "__all__" ? "" : next })}
      >
        <SelectTrigger aria-label="按维保状态筛选" className="w-36">
          <SelectValue placeholder="全部维保状态" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__all__">全部维保状态</SelectItem>
          {Object.entries(warrantyFilterStates).map(([state, label]) => (
            <SelectItem key={state} value={state}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <WarrantyPeriodPicker
        value={value.warranty_months}
        onChange={(months) => onChange({ warranty_months: months })}
      />
      <DataTableDateRangeFilter
        title="维保到期区间"
        presets={warrantyDatePresets}
        dateRange={
          value.warranty_end_from || value.warranty_end_to
            ? {
                from: dateValue(value.warranty_end_from),
                to: dateValue(value.warranty_end_to),
              }
            : undefined
        }
        onDateRangeChange={(range) =>
          onChange({
            warranty_end_from: range?.from ? format(range.from, "yyyy-MM-dd") : "",
            warranty_end_to: range?.to ? format(range.to, "yyyy-MM-dd") : "",
          })
        }
      />
    </>
  )
}
