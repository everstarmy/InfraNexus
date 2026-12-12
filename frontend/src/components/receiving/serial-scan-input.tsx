import type { ComponentProps } from "react"
import { BarcodeScanButton } from "@/components/barcode-scanner"
import { serialFromLabel, validateSerialLabel } from "./serial-label"
import { Input } from "@/components/ui/input"

export function SerialScanButton({
  disabled,
  onScan,
}: {
  disabled?: boolean
  onScan: (value: string) => void
}) {
  return (
    <BarcodeScanButton
      disabled={disabled}
      title="扫描序列号"
      description="对准 SN 或 S/N 标签。单码稳定后自动填入，多码请点选。"
      validate={validateSerialLabel}
      onScan={(text) => onScan(serialFromLabel(text))}
    />
  )
}

export function SerialScanInput({
  onValueChange,
  ...props
}: Omit<ComponentProps<typeof Input>, "onChange"> & {
  onValueChange: (value: string) => void
}) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Input
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        {...props}
        onChange={(e) => onValueChange(e.target.value)}
      />
      {!props.readOnly && !props.disabled && <SerialScanButton onScan={onValueChange} />}
    </div>
  )
}
