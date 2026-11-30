// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { expect, it, vi } from "vitest"
import { repairReport } from "@/services/disk-repair-report"
import { DiskRepairReport } from "./disk-repair-report"

vi.mock("@/stores/auth-context", () => ({ useAuth: () => ({ can: () => true }) }))
it("opens the selected month's group and links its repair order", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container),
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const group = {
    id: "group",
    model_id: "model",
    model_name: "硬盘",
    part_no: "PN-7",
    warehouse_key: "wh",
    warehouse_name: "库房 A",
    vendor: "测试商",
    failures: 2,
    advances: 2,
    replenished_count: 1,
    average_hours: 12,
  }
  function page<T>(item: T) {
    return {
      code: 200000,
      message: "ok",
      request_id: "test",
      data: { page: 1, page_size: 20, total: 1, items: [item] },
    }
  }
  vi.spyOn(repairReport, "groups").mockResolvedValue(page(group))
  const details = vi
    .spyOn(repairReport, "details")
    .mockResolvedValue(
      page({
        id: "r",
        order_id: "order-a",
        order_number: "WO-A",
        failed_label: "SN-A",
        supply: "stock" as const,
        replenished: true,
        hours: 12,
      }),
    )
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await act(() => new Promise((r) => setTimeout(r, 10)))
    expect(check()).toBe(true)
  }
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <DiskRepairReport />
          </MemoryRouter>
        </QueryClientProvider>,
      ),
    )
    const drill = () =>
      Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "查看明细")
    await until(() => Boolean(drill()))
    const month = container.querySelector("input[type=month]") as HTMLInputElement
    await act(async () => drill()!.click())
    await until(() => !!container.querySelector('a[href="/work-orders/order-a"]'))
    expect(details).toHaveBeenCalledWith(month.value, group, 1, 20, expect.anything())
    expect(container.textContent).toContain("垫件已补回")
  } finally {
    await act(async () => root.unmount())
    client.clear()
    container.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
