import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { Warranty } from "@/services/procurement"

export function validWarranty(w: Warranty) {
  if (w.start_date !== undefined && w.start_date !== null)
    return Boolean(w.start_date && w.end_date && w.end_date >= w.start_date)
  return w.months === undefined || (Number.isInteger(w.months) && w.months >= 1 && w.months <= 600)
}

export function WarrantyFields({
  value: w,
  onChange,
  monthsLabel = "按验收日计算",
  datesLabel = "合同固定日期",
  disabled,
  showContractNumber = true,
}: {
  value: Warranty
  onChange: (value: Warranty) => void
  monthsLabel?: string
  datesLabel?: string
  showContractNumber?: boolean
  disabled?: boolean
}) {
  const mode = w.start_date != null ? "dates" : w.months != null ? "months" : "none"
  return (
    <fieldset disabled={disabled} className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2">
      <legend className="px-1 text-sm font-medium">设备维保</legend>
      <label className={mode === "dates" ? "grid gap-1 text-xs sm:col-span-2" : "grid gap-1 text-xs"}>
        期限类型
        <Select
          items={{ none: "未约定", months: monthsLabel, dates: datesLabel }}
          value={mode}
          onValueChange={(next) => {
            if (!next) return
            onChange(
              next === "months"
                ? { provider: w.provider, contract_no: w.contract_no, sla: w.sla, months: 12 }
                : next === "dates"
                  ? { provider: w.provider, contract_no: w.contract_no, sla: w.sla, start_date: "", end_date: "" }
                  : {},
            )
          }}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">未约定</SelectItem>
            <SelectItem value="months">{monthsLabel}</SelectItem>
            <SelectItem value="dates">{datesLabel}</SelectItem>
          </SelectContent>
        </Select>
      </label>
      {mode === "months" && (
        <label className="grid gap-1 text-xs">
          期限（月）
          <Input
            type="number"
            min={1}
            max={600}
            placeholder="如 36"
            value={w.months || ""}
            onChange={(e) => onChange({ ...w, months: Number(e.target.value) })}
          />
        </label>
      )}
      {mode === "dates" && (
        <>
          <label className="grid gap-1 text-xs">
            维保开始日期
            <Input
              type="date"
              required
              value={w.start_date ?? ""}
              onChange={(e) => onChange({ ...w, start_date: e.target.value })}
            />
          </label>
          <label className="grid gap-1 text-xs">
            维保结束日期
            <Input
              type="date"
              required
              min={w.start_date ?? undefined}
              value={w.end_date ?? ""}
              onChange={(e) => onChange({ ...w, end_date: e.target.value })}
            />
          </label>
        </>
      )}
      {mode !== "none" && (
        <>
          <label className="grid gap-1 text-xs">
            维保服务商
            <Input
              maxLength={128}
              placeholder="如：原厂 / 供应商名称"
              value={w.provider ?? ""}
              onChange={(e) => onChange({ ...w, provider: e.target.value })}
            />
          </label>
          {showContractNumber && (
            <label className="grid gap-1 text-xs">
              维保合同号
              <Input
                maxLength={128}
                placeholder="如：HT-2026-01"
                value={w.contract_no ?? ""}
                onChange={(e) => onChange({ ...w, contract_no: e.target.value })}
              />
            </label>
          )}
          <label className="grid gap-1 text-xs">
            服务时限（SLA）
            <Input
              maxLength={256}
              placeholder="如：7×24 4小时响应"
              value={w.sla ?? ""}
              onChange={(e) => onChange({ ...w, sla: e.target.value })}
            />
          </label>
        </>
      )}
    </fieldset>
  )
}
