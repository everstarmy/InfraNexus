import type { ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { queryKeys } from "@/lib/query-keys"
import { deviceModelsService } from "@/services/receiving-models"
import type { Envelope } from "@/services/types"
import { companiesService } from "@/services/vendor-management"
import {
  serverHardwareFilters,
  useServerFilterOption,
  warrantyFilterStates,
  warrantyPeriodLabel,
  type ServerFilters,
} from "./server-ledger-filters"

export function filterDateRangeLabel(from?: string, to?: string) {
  if (from && to) return `${from} 至 ${to}`
  if (from) return `${from} 起`
  return to ? `截至 ${to}` : ""
}

export function AppliedFilterChip({
  label,
  value,
  onClear,
}: {
  label: string
  value: string
  onClear: () => void
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="h-7 max-w-full rounded-full border-border/70 bg-muted/40 px-2.5 text-xs font-normal"
      aria-label={`清除${label}筛选`}
      title={`${label} · ${value}`}
      onClick={onClear}
    >
      <span className="truncate">
        {label} · {value}
      </span>
      <X aria-hidden className="size-3 shrink-0 text-muted-foreground" />
    </Button>
  )
}

export function NamedAssetFilterChip({
  label,
  id,
  type,
  onClear,
  enabled = true,
}: {
  label: string
  id: string
  type: "device_model" | "company"
  onClear: () => void
  enabled?: boolean
}) {
  const deviceModel = type === "device_model"
  const name = useQuery<Envelope<{ name: string }>, Error, string>({
    queryKey: deviceModel ? queryKeys.deviceModel(id) : queryKeys.company(id),
    queryFn: ({ signal }) =>
      deviceModel ? deviceModelsService.get(id, signal) : companiesService.get(id, signal),
    select: ({ data }) => data.name,
    enabled,
    staleTime: 60_000,
    retry: false,
  })
  return <AppliedFilterChip label={label} value={name.data ?? "已选"} onClear={onClear} />
}

function HardwareFilterChip({
  kind,
  label,
  id,
  onClear,
}: {
  kind: string
  label: string
  id: string
  onClear: () => void
}) {
  const option = useServerFilterOption(kind, id)
  return <AppliedFilterChip label={label} value={option.data ?? "已选"} onClear={onClear} />
}

export function ServerFilterChips({
  filters,
  onChange,
  onClearIP,
  children,
}: {
  filters: ServerFilters
  onChange: (filters: Partial<ServerFilters>) => void
  onClearIP: () => void
  children: ReactNode
}) {
  const range = filterDateRangeLabel(filters.warranty_end_from, filters.warranty_end_to)
  return (
    <div
      role="group"
      aria-label="已应用的筛选条件"
      className="flex min-w-0 basis-full flex-wrap items-center gap-1.5"
    >
      {serverHardwareFilters.map(({ field, kind, label }) => {
        const id = filters[field]
        return (
          id && (
            <HardwareFilterChip
              key={field}
              kind={kind}
              label={label}
              id={id}
              onClear={() => onChange({ [field]: "" })}
            />
          )
        )
      })}
      {filters.management_ip && (
        <AppliedFilterChip label="管理 IP" value={filters.management_ip} onClear={onClearIP} />
      )}
      {filters.warranty_contract_no && <AppliedFilterChip label="维保合同号" value={filters.warranty_contract_no} onClear={()=>onChange({warranty_contract_no:""})} />}
      {filters.warranty_state && (
        <AppliedFilterChip
          label="维保状态"
          value={warrantyFilterStates[filters.warranty_state]}
          onClear={() => onChange({ warranty_state: "" })}
        />
      )}
      {filters.warranty_months && (
        <AppliedFilterChip
          label="维保周期"
          value={warrantyPeriodLabel(filters.warranty_months)}
          onClear={() => onChange({ warranty_months: "" })}
        />
      )}
      {range && (
        <AppliedFilterChip
          label="维保到期区间"
          value={range}
          onClear={() => onChange({ warranty_end_from: "", warranty_end_to: "" })}
        />
      )}
      {children}
    </div>
  )
}
