import * as React from "react"
import { createPortal } from "react-dom"

interface SecondarySidebarContextValue {
  open: boolean
  setOpen: (open: boolean) => void
  toggle: () => void
  slotNode: HTMLElement | null
  setSlotNode: (node: HTMLElement | null) => void
  hasSlotContent: boolean
  registerSlotContent: () => () => void
  mobileNavOpen: boolean
  setMobileNavOpen: (open: boolean) => void
}

const noop = () => {}
const defaultValue: SecondarySidebarContextValue = {
  open: true,
  setOpen: noop,
  toggle: noop,
  slotNode: null,
  setSlotNode: noop,
  hasSlotContent: false,
  registerSlotContent: () => noop,
  mobileNavOpen: false,
  setMobileNavOpen: noop,
}

const SecondarySidebarContext = React.createContext<SecondarySidebarContextValue>(defaultValue)

const STORAGE_KEY = "infranexus:inds-secondary-open:v1"

export function SecondarySidebarProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpenState] = React.useState<boolean>(() => {
    if (typeof window === "undefined") return true
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY)
      return saved === null ? true : saved !== "0"
    } catch {
      return true
    }
  })
  const [slotNode, setSlotNode] = React.useState<HTMLElement | null>(null)
  const [slotCount, setSlotCount] = React.useState(0)
  const [mobileNavOpen, setMobileNavOpen] = React.useState(false)

  const setOpen = React.useCallback((next: boolean) => {
    setOpenState(next)
    try {
      window.localStorage.setItem(STORAGE_KEY, next ? "1": "0")
    } catch {
      // Optional UI preference
    }
  }, [])

  const toggle = React.useCallback(() => {
    setOpenState((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem(STORAGE_KEY, next ? "1": "0")
      } catch {
        // Optional UI preference
      }
      return next
    })
  }, [])

  const registerSlotContent = React.useCallback(() => {
    setSlotCount((c) => c + 1)
    return () => setSlotCount((c) => Math.max(0, c - 1))
  }, [])

  const value = React.useMemo<SecondarySidebarContextValue>(
    () => ({
      open,
      setOpen,
      toggle,
      slotNode,
      setSlotNode,
      hasSlotContent: slotCount > 0,
      registerSlotContent,
      mobileNavOpen,
      setMobileNavOpen,
    }),
    [open, setOpen, toggle, slotNode, slotCount, registerSlotContent, mobileNavOpen],
  )

  return (
    <SecondarySidebarContext.Provider value={value}>
      {children}
    </SecondarySidebarContext.Provider>
  )
}

export function useSecondarySidebar() {
  return React.useContext(SecondarySidebarContext)
}

/**
 * Portals page-scoped contextual controls (e.g. DepartmentTree, LocationTree)
 * into the lower independent-scrolling area of the Inset Secondary Panel.
 * Falls back cleanly to null on narrow viewports where pages show their own drawer.
 */
export function SecondarySidebarSlot({ children }: { children: React.ReactNode }) {
  const { slotNode, registerSlotContent } = useSecondarySidebar()

  React.useEffect(() => {
    return registerSlotContent()
  }, [registerSlotContent])

  if (!slotNode) return null
  return createPortal(children, slotNode)
}
