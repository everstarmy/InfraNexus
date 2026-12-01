// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { afterEach, expect, it, vi } from "vitest"
import { receiptsService } from "@/services/receipts"
import { mountsService } from "@/services/work-orders"
import { OperationsSummary } from "./operations-summary"

const allowed = new Set<string>()
vi.mock("@/stores/auth-context", () => ({
  useAuth: () => ({ can: (permission: string) => allowed.has(permission) }),
}))

const container = document.createElement("div")
let root: ReturnType<typeof createRoot>
async function render(...permissions: string[]) {
  permissions.forEach((p) => allowed.add(p))
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  root = createRoot(container)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => root.render(<MemoryRouter><QueryClientProvider client={client}><OperationsSummary /></QueryClientProvider></MemoryRouter>))
}

afterEach(async () => {
  await act(async () => root.unmount())
  allowed.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function page(total: number) {
  return { code: 200000, message: "ok", timestamp: 0, request_id: "test", data: { total, items: [], page: 1, page_size: 1 } }
}

it("按列表条件显示总数，并区分零条和读取失败", async () => {
  vi.spyOn(receiptsService, "list").mockResolvedValue(page(0))
  vi.spyOn(mountsService, "list").mockImplementation(async (params) => {
    if (params?.scope === "my_acceptance") throw new Error("unavailable")
    return page(params?.scope === "my_execution" ? 37 : 2)
  })
  await render("work-orders:read", "receipts:read")
  await vi.waitFor(async () => {
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
    for (const [url, value] of [
      ["/work-orders?scope=my_execution", "37"], ["/work-orders?scope=my_acceptance", "读取失败"],
      ["/receipts?state=draft", "0"], ["/work-orders?scope=expiring_reservations", "2"],
    ]) expect(container.querySelector(`a[href="${url}"]`)?.children[1]?.textContent).toBe(value)
  })
  expect(receiptsService.list).toHaveBeenCalledWith({ state: "draft", page: 1, page_size: 1 }, expect.anything())
})

it("只有收货读取权限时仅请求和显示收货入口", async () => {
  vi.spyOn(receiptsService, "list").mockResolvedValue(page(1))
  const workOrders = vi.spyOn(mountsService, "list")
  await render("receipts:read")
  expect(container.querySelectorAll("a")).toHaveLength(1)
  expect(container.querySelector("a")?.getAttribute("href")).toBe("/receipts?state=draft")
  expect(workOrders).not.toHaveBeenCalled()
})
