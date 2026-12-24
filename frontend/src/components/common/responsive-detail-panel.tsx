import type { ReactNode } from "react"
import { Dialog } from "@base-ui/react/dialog"
import { useBreakpoint } from "@/hooks/use-breakpoint"

interface DetailProps {
  label: string
  slot: string
  onClose: () => void
  returnFocus: () => HTMLElement | null
  children: ReactNode
}

export function ResponsiveDetailPanel({ label, slot, onClose, returnFocus, children }: DetailProps) {
  const docked = useBreakpoint("wide")
  if (docked) {
    return (
      <aside
        aria-label={label}
        data-slot={slot}
        className="flex h-full w-[356px] shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-[var(--shadow-card)]"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.defaultPrevented && event.currentTarget.contains(event.target as Node)) {
            onClose()
            returnFocus()?.focus({ preventScroll: true })
          }
        }}
      >
        {children}
      </aside>
    )
  }

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-[var(--backdrop-color)] backdrop-blur-[1px]" />
        <Dialog.Popup
          aria-label={label}
          data-slot={slot}
          finalFocus={returnFocus}
          className="fixed inset-y-0 right-0 z-50 flex w-full flex-col overflow-hidden bg-card shadow-[var(--shadow-drawer)] outline-none lg:inset-y-2.5 lg:right-2.5 lg:w-[360px] lg:rounded-xl lg:border lg:border-border"
        >
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
