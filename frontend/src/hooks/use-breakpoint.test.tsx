// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useBreakpoint } from "./use-breakpoint"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined
}

function Probe({ name }: { name: "lg" | "wide" }) {
  return <span data-testid="result">{String(useBreakpoint(name))}</span>
}

describe("useBreakpoint", () => {
  const originalMatchMedia = window.matchMedia
  let container: HTMLDivElement | null = null
  let root: ReturnType<typeof createRoot> | null = null

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount()
      })
      root = null
    }
    container?.remove()
    container = null
    globalThis.IS_REACT_ACT_ENVIRONMENT = false
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
  })

  it("returns false safely when window.matchMedia is unavailable", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: undefined,
    })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(<Probe name="wide" />)
    })
    expect(container.querySelector('[data-testid="result"]')?.textContent).toBe("false")
  })

  it("tracks media query change events", async () => {
    const listeners = new Set<() => void>()
    let matches = false
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        get matches() {
          return matches
        },
        media: query,
        addEventListener: (_event: string, listener: () => void) => {
          listeners.add(listener)
        },
        removeEventListener: (_event: string, listener: () => void) => {
          listeners.delete(listener)
        },
      })),
    })

    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(<Probe name="lg" />)
    })
    expect(container.querySelector('[data-testid="result"]')?.textContent).toBe("false")

    await act(async () => {
      matches = true
      listeners.forEach((fn) => fn())
    })
    expect(container.querySelector('[data-testid="result"]')?.textContent).toBe("true")
  })
})
