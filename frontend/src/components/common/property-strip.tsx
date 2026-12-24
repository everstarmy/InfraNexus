import * as React from "react"
import { cn } from "@/lib/utils"

export interface PropertyStripItem {
  key: string
  label: React.ReactNode
  value: React.ReactNode
  meta?: React.ReactNode
  className?: string
}

export function PropertyStrip({
  items,
  columns = 3,
  className,
}: {
  items: PropertyStripItem[]
  columns?: 2 | 3 | 4
  className?: string
}) {
  const colsClass = {
    2: "grid-cols-1 md:grid-cols-2 md:divide-x",
    3: "grid-cols-1 md:grid-cols-3 md:divide-x",
    4: "grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 sm:divide-x",
  }[columns]

  return (
    <section
      data-slot="property-strip"
      className={cn(
"grid divide-y divide-border overflow-hidden rounded-xl border border-border bg-card shadow-[var(--shadow-card)] md:divide-y-0",
        colsClass,
        className,
      )}
    >
      {items.map((item) => (
        <div key={item.key} className={cn("min-w-0 space-y-1 px-3.5 py-2.5", item.className)}>
          <div className="text-[11px] font-medium text-muted-foreground">{item.label}</div>
          <div className="min-w-0 text-[13px] font-medium text-foreground break-words">
            {item.value}
          </div>
          {item.meta && (
            <div className="min-w-0 space-y-0.5 text-xs text-muted-foreground">{item.meta}</div>
          )}
        </div>
      ))}
    </section>
  )
}
