import { AssetLocationPicker } from "@/components/receiving/asset-location-picker"
import { WarrantyFields } from "@/components/receiving/warranty-fields"
import type { Warranty as WarrantyTerms } from "@/services/procurement"
import type { AssetLocation as AssetLocationDTO } from "@/services/receiving-metadata"

export { WorkPartDialog } from "./work-part-dialog"

export function DestinationField({
  value,
  onChange,
  disabled,
  label = "回库库房 / 库位",
}: {
  value?: AssetLocationDTO | null
  onChange: (next?: AssetLocationDTO) => void
  disabled?: boolean
  label?: string
}) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border bg-surface/50 p-3">
      <div className="text-xs font-medium text-foreground">{label}</div>
      <AssetLocationPicker
        value={value ? { warehouse_id: value.warehouse_id, bin_id: value.bin_id ?? null } : null}
        onChange={(next) =>
          onChange(
            next?.warehouse_id
              ? { warehouse_id: next.warehouse_id, bin_id: next.bin_id ?? null }
              : undefined,
          )
        }
        disabled={disabled}
        allowClear
      />
    </div>
  )
}

export function WarrantyTermsEditor({
  value,
  onChange,
  disabled,
}: {
  value: WarrantyTerms
  onChange: (next: WarrantyTerms) => void
  disabled?: boolean
}) {
  return (
    <WarrantyFields
      value={value}
      onChange={(next) =>
        onChange({
          contract_no: next.contract_no, sla: next.sla,
          months: next.months ?? 0,
          start_date: next.start_date ?? null,
          end_date: next.end_date ?? null,
          provider: next.provider ?? "",
        })
      }
      disabled={disabled}
    />
  )
}
