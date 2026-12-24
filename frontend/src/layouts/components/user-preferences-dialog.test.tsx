// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { UserPreferencesDialog } from "./user-preferences-dialog"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined
}

vi.mock("@/stores/auth-context", () => ({
  useAuth: () => ({
    user: {
      id: "user-1",
      username: "admin",
      preferences: {
        session_timeout: 1800,
        theme: "system",
      },
    },
    updateUserPreferences: vi.fn(),
  }),
}))

describe("UserPreferencesDialog", () => {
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
  })

  it("displays readable labels for session timeout and theme before opening dropdowns", async () => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => {
      root!.render(<UserPreferencesDialog open onOpenChange={vi.fn()} />)
    })

    const timeoutValue = document
      .getElementById("pref-session-timeout")
      ?.querySelector('[data-slot="select-value"]')
    const themeValue = document
      .getElementById("pref-theme")
      ?.querySelector('[data-slot="select-value"]')

    expect(timeoutValue?.textContent?.trim()).toBe("30 分钟")
    expect(themeValue?.textContent?.trim()).toBe("跟随系统")
  })
})
