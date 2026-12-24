import type { ReactNode } from "react"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { useBreakpoint } from "@/hooks/use-breakpoint"
import { SecondarySidebarSlot } from "./secondary-sidebar-context"

interface ResourceTreeProps {
  title: string
  open: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
}

// Mount exactly one tree so its inputs, query observers and keyboard handlers are unique.
export function ResourceTreePanel({ title, open, onOpenChange, children }: ResourceTreeProps) {
  const desktop = useBreakpoint("lg")
  if (desktop) return <SecondarySidebarSlot>{children}</SecondarySidebarSlot>
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="left" className="gap-0 p-0 data-[side=left]:w-[min(100%,320px)]">
        <SheetTitle className="sr-only">{title}</SheetTitle>
        {children}
      </SheetContent>
    </Sheet>
  )
}
