import * as React from "react"
import type { RowData } from "@tanstack/react-table"
import type { Column } from "./types"
import { format, subDays, startOfDay, endOfDay } from "date-fns"
import { Calendar as CalendarIcon } from "lucide-react"
import type { DateRange } from "react-day-picker"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

interface DateRangePreset {
  label: string
  range: (today: Date) => DateRange
}

const defaultPresets: readonly DateRangePreset[] = [
  { label: "今天", range: (today) => ({ from: startOfDay(today), to: today }) },
  ...[7, 30].map((days) => ({
    label: `近 ${days} 天`,
    range: (today: Date) => ({ from: subDays(today, days - 1), to: today }),
  })),
]

interface DataTableDateRangeFilterProps<TData extends RowData, TValue = unknown> {
  column?: Column<TData, TValue>
  title?: string
  dateRange?: DateRange
  onDateRangeChange?: (range: DateRange | undefined) => void
  presets?: readonly DateRangePreset[]
}

export function DataTableDateRangeFilter<TData extends RowData, TValue = unknown>({
  column,
  title = "时间范围",
  dateRange: externalRange,
  onDateRangeChange,
  presets = defaultPresets,
}: DataTableDateRangeFilterProps<TData, TValue>) {
  // Use column filter value or external state
  const columnFilterValue = column?.getFilterValue() as
    [Date | undefined, Date | undefined] | undefined
  const [internalRange, setInternalRange] = React.useState<DateRange | undefined>(() => {
    if (externalRange) return externalRange
    if (columnFilterValue && (columnFilterValue[0] || columnFilterValue[1])) {
      return { from: columnFilterValue[0], to: columnFilterValue[1] }
    }
    return undefined
  })

  const range = onDateRangeChange
    ? externalRange
    : column
      ? { from: columnFilterValue?.[0], to: columnFilterValue?.[1] }
      : internalRange

  const applyRange = (newRange: DateRange | undefined) => {
    setInternalRange(newRange)
    if (onDateRangeChange) {
      onDateRangeChange(newRange)
    }
    if (column) {
      if (newRange?.from || newRange?.to) {
        column.setFilterValue([
          newRange?.from ? startOfDay(newRange.from) : undefined,
          newRange?.to ? endOfDay(newRange.to) : undefined,
        ])
      } else {
        column.setFilterValue(undefined)
      }
    }
  }

  const clear = (e: React.MouseEvent) => {
    e.stopPropagation()
    applyRange(undefined)
  }

  const hasRange = Boolean(range?.from || range?.to)

  return (
    <Popover>
      <PopoverTrigger
        className={cn(
"inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border bg-control px-2.5 text-xs font-medium text-subtle-foreground transition-colors outline-none hover:border-border-strong hover:bg-accent hover:text-foreground",
          hasRange && "border-primary/25 bg-secondary text-secondary-foreground",
        )}
      >
        <CalendarIcon className="size-3.5 text-muted-foreground" />
        <span>{title}</span>
        {hasRange ? (
          <>
            <span className="text-muted-foreground">:</span>
            <span className="font-semibold text-primary">
              {range?.from ? format(range.from, "yyyy/MM/dd") : ""}
              {range?.to ? ` ~ ${format(range.to, "yyyy/MM/dd")}` : ""}
            </span>
          </>
        ) : null}
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0 text-xs" align="start">
        {/* Quick presets */}
        <div className="flex flex-wrap items-center gap-1 border-b bg-muted/30 p-2">
          {presets.length > 0 && (
            <span className="mr-1 text-[11px] text-muted-foreground">快捷筛选</span>
          )}
          {presets.map((preset) => (
            <Button
              key={preset.label}
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => applyRange(preset.range(new Date()))}
              className="h-7 px-2 text-xs"
            >
              {preset.label}
            </Button>
          ))}
          {hasRange && (
            <Button
              variant="ghost"
              size="sm"
              onClick={clear}
              className="h-7 px-2 text-xs text-destructive hover:text-destructive"
            >
              清空
            </Button>
          )}
        </div>

        {/* DatePicker Calendar */}
        <div className="p-2">
          <Calendar mode="range" selected={range} onSelect={applyRange} numberOfMonths={2} />
        </div>
      </PopoverContent>
    </Popover>
  )
}
