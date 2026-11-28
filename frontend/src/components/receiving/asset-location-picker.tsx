import { StorageLocationCascader } from "@/components/common/location-cascader"
import type { AssetLocationInput } from "@/services/receiving-metadata"

export function AssetLocationPicker({
  value,
  onChange,
  disabled,
  idPrefix = "loc",
  showLabels = true,
  allowClear = false,
}: {
  value: AssetLocationInput | null
  onChange: (next: AssetLocationInput | null) => void
  disabled?: boolean
  idPrefix?: string
  showLabels?: boolean
  allowClear?: boolean
}) {
  return (
    <StorageLocationCascader
      inline
      showLabels={showLabels}
      idPrefix={idPrefix}
      value={value}
      onChange={onChange}
      disabled={disabled}
      allowClear={allowClear}
    />
  )
}
