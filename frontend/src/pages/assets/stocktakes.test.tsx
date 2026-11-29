// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { expect, it, vi } from "vitest"
import { ConfirmProvider } from "@/components/common/confirm-dialog"
import { stocktakes, type Stocktake } from "@/services/stocktakes"
import { mountsService, type MountOrder } from "@/services/work-orders"
import StocktakesPage from "./stocktakes"

vi.mock("@/stores/auth-context", () => ({ useAuth: () => ({ can: () => true }) }))
function envelope<T>(data: T) {
  return { data, code: 200000, message: "ok", request_id: "test" }
}
async function waitForButton(text: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const button = [...document.querySelectorAll("button")].find(
      (b) => !b.disabled && b.textContent?.includes(text),
    )
    if (button) return button
    await act(() => new Promise((r) => setTimeout(r, 10)))
  }
  throw Error("Missing button " + text)
}
it("creates the correction only after confirmation of the displayed count version", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  let sheet: Stocktake = {
    id: "count-a",
    version: 4,
    state: "counted",
    number: "CNT-A",
    location_name: "备件库",
    created_at: "2026-11-29T00:00:00Z",
    reviewed_at: null,
    order_id: null,
    snapshot: [],
    opening_debt: [],
    review: { differences: [{ label: "D-1", reason: "账内未扫" }], movements: [], outstanding: [] },
  }
  vi.spyOn(stocktakes, "detail").mockImplementation(async () => envelope({ ...sheet, scans: [] }))
  const review = vi.spyOn(stocktakes, "transition").mockImplementation(async () => {
    sheet = { ...sheet, state: "reviewed", version: 5 }
    return envelope(sheet)
  })
  const create = vi
    .spyOn(mountsService, "create")
    .mockResolvedValue(envelope({ id: "wo-1" } as MountOrder))
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ConfirmProvider>
            <MemoryRouter initialEntries={["/assets/stocktakes/count-a"]}>
              <Routes>
                <Route path="/assets/stocktakes/:id" element={<StocktakesPage />} />
                <Route path="/work-orders/:id" element={<p>纠正工单详情</p>} />
              </Routes>
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>,
      ),
    )
    const confirm = await waitForButton("确认复核")
    expect(container.textContent).not.toContain("生成纠正工单")
    await act(async () => confirm.click())
    expect(review).toHaveBeenCalledWith("count-a", "review", 4, expect.any(String))
    const generate = await waitForButton("生成纠正工单")
    await act(async () => generate.click())
    expect(create).toHaveBeenCalledWith({ stocktake_id: "count-a" }, expect.any(String))
  } finally {
    await act(async () => root.unmount())
    client.clear()
    container.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
