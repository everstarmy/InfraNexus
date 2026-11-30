// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { expect, it, vi } from "vitest"
import { assetsService, type WarrantyRepairListItem } from "@/services/assets"
import { diskStockPolicies, type StockBalance } from "@/services/disk-stock-policies"
import { DiskShortageReminder } from "./disk-stock-policies"
import { DeviceRepairs, WarehouseReminder } from "./device-repairs"

vi.mock("@/stores/auth-context", () => ({ useAuth: () => ({ can: () => true }) }))

it("shows the oldest advance and clears both warehouse views after receipt", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const advance: WarrantyRepairListItem = {
    id: "repair",
    device_id: "device",
    order_id: "order",
    order_number: "WO-42",
    failed_id: "failed",
    installed_id: "stock",
    received_id: null,
    supply: "stock",
    vendor: "厂商甲",
    fault: "坏盘",
    disposition: "vendor",
    installed_label: "DISK-A",
    waiting_days: 3,
    created_at: "2026-11-24T00:00:00Z",
  }
  const envelope = <T,>(data: T) => ({ data, code: 200000, message: "ok", request_id: "test" })
  let items = [advance]
  vi.spyOn(assetsService, "repairs").mockImplementation(async () =>
    envelope({ page: 1, page_size: 20, total: items.length, items }),
  )
  const balance: StockBalance = {
    id: "policy",
    version: 1,
    model_id: "disk-model",
    location_id: "bin",
    minimum: 2,
    location_name: "备件库 / A",
    model_name: "硬盘",
    part_no: "SSD-A",
    available: 1,
    shortage: 1,
    outstanding: 1,
  }
  vi.spyOn(diskStockPolicies, "list").mockImplementation(async () =>
    envelope({ page: 1, page_size: 3, total: items.length, items: items.length ? [balance] : [] }),
  )
  const receive = vi.spyOn(assetsService, "receiveRepair").mockImplementation(async () => {
    items = []
    return envelope({ ...advance, received_id: "replacement" })
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  async function until(check: () => boolean) {
    for (let i = 0; i < 100 && !check(); i++)
      await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
    expect(check()).toBe(true)
  }
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <WarehouseReminder />
            <DiskShortageReminder />
            <DeviceRepairs />
          </MemoryRouter>
        </QueryClientProvider>,
      ),
    )
    await until(() => Boolean(container.querySelector("input")))
    const reminder = container.querySelector('[aria-label="库房待补件提醒"]')!
    expect(reminder.textContent).toContain("已等 3 天")
    expect(reminder.textContent).toContain("WO-42")
    expect(reminder.textContent).toContain("DISK-A")
    expect(reminder.querySelector("a")?.getAttribute("href")).toBe(
      "/assets/components?replenishments=1",
    )
    expect(container.textContent).toContain("可用 1 / 最低 2 · 缺 1 块 · 待补 1 块")
    expect(container.querySelector('a[href="/assets/components?stockPolicies=low"]')).not.toBeNull()
    const input = container.querySelector("input")!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "NEW-DISK",
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    const submit = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("补件入原领料库位"),
    )!
    await act(async () => submit.click())
    await until(() => Boolean(container.textContent?.includes("暂无待补件")))
    await until(() => !container.textContent?.includes("查看库存缺口"))
    expect(receive).toHaveBeenCalledWith("device", "repair", "NEW-DISK", expect.any(String))
    expect(container.querySelector('[aria-label="库房待补件提醒"]')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    client.clear()
    container.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
