import { DataTableSelectionControls } from "./data-table-selection-controls"
import type { DataTableSelectionArea } from "./data-table-selection-area"
import * as React from "react"
import type { RowData } from "@tanstack/react-table"
import type { Table } from "./types"
import { ChevronLeft, ChevronRight } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

export interface DataTablePaginationProps<TData extends RowData> {
  table: Table<TData>
  pageSizeOptions?: number[]
  totalCount?: number
  selectionArea?: DataTableSelectionArea
  batchActions?: (selectedRows: TData[], resetSelection: () => void) => React.ReactNode
  selection?: { count: number; estimated?: boolean }
  jumpPage?: string
  onJumpPageChange?: (value: string) => void
  /** When true, omits horizontal/bottom padding because DataTableCard owns card padding. */
  embedded?: boolean
}

function buildPageNumbers(current: number, total: number): (number |"ellipsis")[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1)
  const pages: (number |"ellipsis")[] = [1]
  if (current > 3) pages.push("ellipsis")
  const start = Math.max(2, current - 1)
  const end = Math.min(total - 1, current + 1)
  for (let i = start; i <= end; i++) pages.push(i)
  if (current < total - 2) pages.push("ellipsis")
  pages.push(total)
  return pages
}

export function DataTablePagination<TData extends RowData>({
  table,
  pageSizeOptions = [10, 20, 50, 100],
  totalCount,
  selection,
  selectionArea,
  batchActions,
  jumpPage: controlledJumpPage,
  onJumpPageChange,
  embedded = false,
}: DataTablePaginationProps<TData>) {
  const jumpRangeId = React.useId()
  const [localJumpPage, setLocalJumpPage] = React.useState<string>("")
  const jumpPage = controlledJumpPage ?? localJumpPage
  const setJumpPage = (next: string) => {
    setLocalJumpPage(next)
    onJumpPageChange?.(next)
  }

  const currentPage = table.getState().pagination.pageIndex + 1
  const pageCount = table.getPageCount() || 1
  const pageSize = table.getState().pagination.pageSize
  const selectedCount = selection?.count ?? table.getFilteredSelectedRowModel().rows.length
  const totalRows = totalCount ?? table.getFilteredRowModel().rows.length
  const selectionInToolbar = selectionArea?.placement === "toolbar"
  const selectionInDock = selectionArea?.placement === "dock"
  const showPaginationSelection = !selectionInToolbar && !selectionInDock
  const invalidJump =
    jumpPage !== "" &&
    (!Number.isInteger(Number(jumpPage)) ||
      Number(jumpPage) < 1 ||
      Number(jumpPage) > pageCount)

  const handleJump = () => {
    const pageNum = Number(jumpPage)
    if (jumpPage !== "" && !invalidJump) {
      table.setPageIndex(pageNum - 1)
      setJumpPage("")
    }
  }

  const pageNumbers = buildPageNumbers(currentPage, pageCount)

  return (
    <div
      data-slot="data-table-pagination"
      role="group"
      aria-label={`第 ${currentPage} / ${pageCount} 页`}
      className={cn(
"flex shrink-0 flex-col gap-2 border-t border-border text-xs text-subtle-foreground tabular-nums sm:flex-row sm:items-center sm:justify-between",
        embedded ? "pt-2.5": "px-3.5 py-2.5",
      )}
    >
      <div className="flex h-8 min-w-0 flex-wrap items-center gap-3">
        {showPaginationSelection && (selectionArea || batchActions) ? (
          <DataTableSelectionControls
            total={totalRows}
            selectionArea={selectionArea}
            selectedRows={table.getFilteredSelectedRowModel().rows.map((row) => row.original)}
            batchActions={batchActions}
            onClear={() => table.resetRowSelection()}
          />
        ) : (
          <span>
            {showPaginationSelection && selectedCount > 0
              ? `已选择 ${selectedCount} / ${totalRows} 行`
              : `共 ${totalRows} 条记录`}
          </span>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger className="inline-flex h-8 cursor-pointer items-center justify-center rounded-lg border border-border bg-muted/70 px-2.5 text-xs font-medium text-foreground outline-none hover:bg-accent">
            {pageSize} 条/页
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-28 text-xs">
            {pageSizeOptions.map((size) => (
              <DropdownMenuItem
                key={size}
                onClick={() => table.setPageSize(size)}
                className="cursor-pointer"
              >
                {size} 条/页
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* INDS v3 Numbered Pagination Controls */}
      <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-3">
        {pageCount > 7 && (
          <div className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:flex">
            <span>跳至</span>
            <Input
              aria-label="跳转页码"
              aria-invalid={invalidJump}
              aria-describedby={jumpRangeId}
              title={`输入 1 至 ${pageCount} 页`}
              type="number"
              min={1}
              max={pageCount}
              value={jumpPage}
              onChange={(e) => setJumpPage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleJump()
              }}
              placeholder={String(currentPage)}
              className="h-8 w-14 px-1 text-center text-xs"
            />
            <Button
              variant="ghost"
              size="xs"
              onClick={handleJump}
              disabled={!jumpPage || invalidJump}
            >
              跳转
            </Button>
            <span
              id={jumpRangeId}
              className={invalidJump ? "text-destructive": "sr-only"}
              role={invalidJump ? "alert": undefined}
            >
              请输入 1–{pageCount} 的整数页码
            </span>
          </div>
        )}

        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon-sm"
            className="size-8 rounded-lg p-0"
            onClick={() => table.previousPage()}
            disabled={!table.getCanPreviousPage()}
            title="上一页"
            aria-label="上一页"
          >
            <ChevronLeft className="size-4" />
          </Button>
          {pageNumbers.map((num, idx) =>
            num === "ellipsis" ? (
              <span
                key={`e-${idx}`}
                aria-hidden
                className="flex size-8 items-center justify-center text-xs text-muted-foreground"
              >
                …
              </span>
            ) : (
              <button
                key={num}
                type="button"
                aria-current={num === currentPage ? "page": undefined}
                onClick={() => table.setPageIndex(num - 1)}
                className={cn(
"flex h-8 min-w-8 items-center justify-center rounded-lg border px-2 text-[13px] font-medium transition-colors",
                  num === currentPage
                    ? "border-primary bg-primary text-primary-foreground shadow-[var(--shadow-btn-primary)]"
                    :"border-border bg-card text-subtle-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                {num}
              </button>
            ),
          )}
          <Button
            variant="outline"
            size="icon-sm"
            className="size-8 rounded-lg p-0"
            onClick={() => table.nextPage()}
            disabled={!table.getCanNextPage()}
            title="下一页"
            aria-label="下一页"
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>
    </div>
  )
}
