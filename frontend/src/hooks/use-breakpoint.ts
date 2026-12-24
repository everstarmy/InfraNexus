import { useMemo, useSyncExternalStore } from "react"

// Match Tailwind's lg and wide queries, including a non-default browser font size.
export function useBreakpoint(name: "lg" | "wide") {
  const store = useMemo(() => {
    const media = window.matchMedia(`(min-width: ${name === "lg" ? 64 : 95}rem)`)
    return {
      subscribe(listener: () => void) {
        media.addEventListener("change", listener)
        return () => media.removeEventListener("change", listener)
      },
      matches: () => media.matches,
    }
  }, [name])
  return useSyncExternalStore(store.subscribe, store.matches)
}
