import * as React from "react"
import { Inbox, SearchX } from "lucide-react"
import { Button } from "@/components/ui/button"

interface DataTableEmptyProps {
  isFiltered?: boolean
  title?: string
  description?: string
  onResetFilters?: () => void
  action?: React.ReactNode
}

export function DataTableEmpty({
  isFiltered = false,
  title,
  description,
  onResetFilters,
  action,
}: DataTableEmptyProps) {
  const defaultTitle = isFiltered ? "未找到符合条件的结果" : "暂无数据"
  const Icon = isFiltered ? SearchX : Inbox

  return (
    <div className="flex min-h-36 flex-col items-center justify-center px-4 py-6 text-center">
      <div className="flex size-10 items-center justify-center rounded-xl border border-border bg-muted/60 text-muted-foreground">
        <Icon className="size-4.5 stroke-[1.75]"aria-hidden />
      </div>
      <h3 className="mt-3 text-sm font-medium text-foreground">
        {title ?? defaultTitle}
      </h3>
      {description && (
        <p className="mt-1 max-w-sm text-xs text-muted-foreground">
          {description}
        </p>
      )}
      {(isFiltered && onResetFilters) || action ? (
        <div className="mt-3 flex items-center gap-2">
          {isFiltered && onResetFilters && (
            <Button
              variant="outline"
              size="sm"
              onClick={onResetFilters}
              className="h-8 text-xs font-normal"
            >
              重置所有筛选
            </Button>
          )}
          {action}
        </div>
      ) : null}
    </div>
  )
}
