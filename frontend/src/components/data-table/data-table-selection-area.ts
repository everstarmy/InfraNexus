import type { ReactNode } from 'react'

/** The host owns IDs, query-wide selection, authorization and pending operations. */
export interface DataTableSelectionArea {
  count: number
  currentPageCount: number
  estimated?: boolean
  disabled?: boolean
  placement?:"toolbar"|"pagination"|"dock"
  actionLabel?: string
  unit?: string
  onClear: () => void
  selectAll?: { count: number; onSelect: () => void }
  /** Remains mounted while the action menu is closed. */
  actions: ReactNode
}
