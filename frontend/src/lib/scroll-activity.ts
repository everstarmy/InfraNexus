const SCROLL_SELECTOR = '.inds-scroll, .data-table-scrollbar, [data-slot="table-container"]'
const HIDE_DELAY_MS = 850

let installedCleanup: (() => void) | null = null

/**
 * Tracks active scrolling on styled scroll containers and toggles
 * `data-scrolling="true"` so thin scrollbars remain invisible at rest
 * and appear cleanly only while scrolling (with zero layout shift).
 */
export function installScrollActivityTracker(): () => void {
  if (typeof document === "undefined") return () => {}
  if (installedCleanup) return installedCleanup

  const timers = new WeakMap<HTMLElement, number>()

  const onScroll = (event: Event) => {
    const target = event.target
    if (!(target instanceof HTMLElement) || !target.matches(SCROLL_SELECTOR)) return

    if (target.dataset.scrolling !== "true") {
      target.dataset.scrolling = "true"
    }

    const prev = timers.get(target)
    if (prev !== undefined) window.clearTimeout(prev)

    const next = window.setTimeout(() => {
      delete target.dataset.scrolling
      timers.delete(target)
    }, HIDE_DELAY_MS)
    timers.set(target, next)
  }

  document.addEventListener("scroll", onScroll, { capture: true, passive: true })

  const cleanup = () => {
    document.removeEventListener("scroll", onScroll, { capture: true })
    installedCleanup = null
  }
  installedCleanup = cleanup
  return cleanup
}
