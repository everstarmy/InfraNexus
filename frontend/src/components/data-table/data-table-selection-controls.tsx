import * as React from "react"
import { Popover } from "@base-ui/react/popover"
import { ChevronDown, ChevronUp, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { DataTableSelectionArea } from "./data-table-selection-area"

export function DataTableSelectionControls<TData>({
  total,
  selectionArea,
  selectedRows,
  batchActions,
  onClear,
}: {
  total: number
  selectionArea?: DataTableSelectionArea
  selectedRows: TData[]
  batchActions?: (rows: TData[], clear: () => void) => React.ReactNode
  onClear: () => void
}) {
  const [open, setOpen] = React.useState(false)
  const count = selectionArea?.count ?? selectedRows.length
  const clear = selectionArea?.onClear ?? onClear
  const currentCount = selectionArea?.currentPageCount ?? selectedRows.length
  const toolbar = selectionArea?.placement === "toolbar"
  const label = selectionArea?.actionLabel ?? "批量操作"
  const unit = selectionArea?.unit ?? "条"
  const summary = `已选 ${selectionArea?.estimated ? "约 " : ""}${count} ${unit}`
  const triggerLabel = `${summary} · ${label}`
  if (count === 0) return <span>共 {total} 条记录</span>
  return (
    <div className="flex min-w-0 items-center gap-2" data-slot="data-table-selection-controls">
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger
          render={
            <Button
              size="sm"
              variant={toolbar ? "default" : "outline"}
              disabled={selectionArea?.disabled}
              className="h-8 min-w-0"
            />
          }
          aria-label={toolbar ? triggerLabel : label}
        >
          <span className="truncate">{triggerLabel}</span>
          {toolbar ? <ChevronDown /> : <ChevronUp />}
        </Popover.Trigger>
        {/* Preserve pending actions when the popup closes. */}
        <Popover.Portal keepMounted>
          <Popover.Positioner
            side={toolbar ? "bottom" : "top"}
            align={toolbar ? "end" : "start"}
            sideOffset={8}
            className="z-50"
          >
            <Popover.Popup
              hidden={!open}
              className="inds-glass flex max-h-[min(70svh,var(--available-height))] w-80 max-w-[calc(100vw-2rem)] flex-col gap-3 overflow-x-hidden overflow-y-auto rounded-xl border p-3.5 text-sm text-popover-foreground shadow-[var(--shadow-popover)] outline-none"
            >
              <Popover.Title className="font-semibold">{label}</Popover.Title>
              <p role="status">
                {summary} · 当前页 {currentCount} {unit}
              </p>
              {selectionArea?.selectAll && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={selectionArea.disabled}
                  onClick={selectionArea.selectAll.onSelect}
                >
                  选择全部匹配 {selectionArea.selectAll.count} {unit}
                </Button>
              )}
              <div
                role="region"
                aria-label={label}
                className="flex flex-wrap gap-2"
                onClick={(event) => {
                  const button = (event.target as HTMLElement).closest("button")
                  if (
                    button &&
                    event.currentTarget.contains(button) &&
                    !button.disabled &&
                    !button.hasAttribute("aria-haspopup")
                  )
                    setOpen(false)
                }}
              >
                {selectionArea ? selectionArea.actions : batchActions?.(selectedRows, clear)}
              </div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label="取消选择"
        title="取消选择"
        disabled={selectionArea?.disabled}
        onClick={() => {
          clear()
          setOpen(false)
        }}
      >
        <X />
      </Button>
    </div>
  )
}

/**
 * INDS v3 Floating Selection Dock.
 * Floats centered above the pagination bar with zero layout shift when rows are checked.
 */
export function DataTableSelectionDock({
  selectionArea,
}: {
  selectionArea: DataTableSelectionArea
}) {
  const count = selectionArea.count
  if (count <= 0) return null
  const unit = selectionArea.unit ?? "条"
  const label = selectionArea.actionLabel ?? "批量操作"
  return (
    <div
      role="region"
      aria-label={label}
      data-slot="data-table-selection-dock"
      className="pointer-events-none absolute inset-x-0 bottom-28 z-30 sm:bottom-16 flex justify-center px-3"
    >
      <div className="inds-glass pointer-events-auto flex max-w-full flex-wrap items-center gap-2.5 rounded-xl sm:flex-nowrap [--glass-bg:var(--dock-bg)] px-3.5 py-2 text-[13px] text-[var(--dock-ink)] shadow-[var(--shadow-dock)] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-2 duration-150">
        <div className="flex flex-wrap items-center gap-2 font-medium tabular-nums sm:shrink-0">
          <span role="status">
            已选 {selectionArea.estimated ? "约": ""}
            {count} {unit}
            <span className="sr-only">，当前页 {selectionArea.currentPageCount} {unit}</span>
          </span>
          {selectionArea.selectAll && (
            <button
              type="button"
              disabled={selectionArea.disabled}
              onClick={selectionArea.selectAll.onSelect}
              className="text-xs font-normal text-[var(--dock-muted)] underline underline-offset-2 hover:text-[var(--dock-ink)] disabled:opacity-50"
            >
              选择全部匹配 {selectionArea.selectAll.count} {unit}
            </button>
          )}
        </div>
        <span aria-hidden className="h-4 w-px shrink-0 bg-[var(--dock-divider)]"/>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 [&_button]:h-7 [&_button]:rounded-lg [&_button]:border-transparent [&_button]:bg-[var(--dock-btn)] [&_button]:px-2.5 [&_button]:text-xs [&_button]:font-medium [&_button]:text-[var(--dock-ink)] [&_button]:shadow-none [&_button:hover:not(:disabled)]:bg-[var(--dock-btn-hover)]">
          {selectionArea.actions}
        </div>
        <button
          type="button"
          aria-label="取消选择"
          title="取消选择"
          disabled={selectionArea.disabled}
          onClick={selectionArea.onClear}
          className="ml-0.5 flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--dock-muted)] transition-colors hover:bg-[var(--dock-btn-hover)] hover:text-[var(--dock-ink)] disabled:opacity-50"
        >
          <X className="size-3.5"/>
        </button>
      </div>
    </div>
  )
}
