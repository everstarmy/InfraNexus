// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { expect, it, vi } from "vitest"
import { renewals } from "@/services/warranty-renewals"
import { WarrantyReminders } from "./warranty-reminders"

it("首页按设备数显示三个维保状态并链接到对应清单", async () => {
  const counts = { expiring: 8, expired: 0, unknown: 3 }
  const request = vi.spyOn(renewals, "counts").mockResolvedValue({
    code: 200000,
    message: "ok",
    timestamp: 0,
    request_id: "test",
    data: counts,
  })
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const container = document.createElement("div")
  const root = createRoot(container)
  const client = new QueryClient()
  try {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <QueryClientProvider client={client}>
            <WarrantyReminders />
          </QueryClientProvider>
        </MemoryRouter>,
      ),
    )
    await vi.waitFor(async () => {
      await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
      for (const [bucket, count] of Object.entries(counts)) {
        expect(
          container.querySelector(`a[href="/assets/warranty-renewals?bucket=${bucket}"] strong`)
            ?.textContent,
        ).toBe(String(count))
      }
    })
  } finally {
    await act(async () => root.unmount())
    client.clear()
    request.mockRestore()
    vi.unstubAllGlobals()
  }
})
