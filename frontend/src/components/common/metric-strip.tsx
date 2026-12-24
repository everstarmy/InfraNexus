import * as React from "react"
import { Link } from "react-router-dom"
import { ArrowUpRight } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

export interface MetricItem {
  key: string
  label: string
  value: React.ReactNode
  /** Numeric hint used to apply calm zero-value de-emphasis. */
  numericValue?: number | null
  hint?: React.ReactNode
  tone?: "default" | "primary" | "success" | "warning" | "destructive" | "info"
  to?: string
  onClick?: () => void
  loading?: boolean
}

const activeToneClass: Record<NonNullable<MetricItem["tone"]>, string> = {
  default: "text-foreground",
  primary: "text-primary",
  success: "text-success",
  warning: "text-warning",
  destructive: "text-destructive",
  info: "text-info",
}

export function MetricStrip({
  items,
  embedded = false,
  columns = 4,
  className,
}: {
  items: MetricItem[]
  embedded?: boolean
  columns?: 2 | 3 | 4 | 5
  className?: string
}) {
  const gridCols = {
    2: "grid-cols-2",
    3: "grid-cols-1 sm:grid-cols-3",
    4: "grid-cols-2 xl:grid-cols-4",
    5: "grid-cols-2 md:grid-cols-3 xl:grid-cols-5",
  }[columns]

  return (
    <div
      data-slot="metric-strip"
      className={cn(
"grid divide-y divide-border sm:divide-y-0 sm:divide-x",
        gridCols,
        !embedded && "overflow-hidden rounded-xl border border-border bg-card shadow-[var(--shadow-card)]",
        className,
      )}
    >
      {items.map((item) => {
        const isZero = item.numericValue === 0
        const valueClass = isZero
          ? "text-muted-foreground font-medium"
          : cn("font-semibold", activeToneClass[item.tone ?? "default"])

        const inner = (
          <>
            <div className="flex min-w-0 items-center justify-between gap-2">
              <span className="truncate text-xs font-medium text-subtle-foreground">
                {item.label}
              </span>
              {(item.to || item.onClick) && (
                <ArrowUpRight
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground/70 transition-colors group-hover/metric:text-primary"
                />
              )}
            </div>
            <div className="mt-1 flex items-baseline justify-between gap-2">
              {item.loading ? (
                <Skeleton className="h-6 w-12 rounded"/>
              ) : (
                <span className={cn("font-mono text-xl leading-none tracking-tight tabular-nums", valueClass)}>
                  {item.value}
                </span>
              )}
              {item.hint && !item.loading && (
                <span className="truncate text-[11px] text-muted-foreground tabular-nums">
                  {item.hint}
                </span>
              )}
            </div>
          </>
        )

        const cellClass = cn(
"group/metric flex min-w-0 flex-col justify-between px-3.5 py-2.5 text-left transition-colors",
          (item.to || item.onClick) && "hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none",
        )

        if (item.to) {
          return (
            <Link key={item.key} to={item.to} className={cellClass}>
              {inner}
            </Link>
          )
        }
        if (item.onClick) {
          return (
            <button key={item.key} type="button" onClick={item.onClick} className={cellClass}>
              {inner}
            </button>
          )
        }
        return (
          <div key={item.key} className={cellClass}>
            {inner}
          </div>
        )
      })}
    </div>
  )
}
