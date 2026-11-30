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
    version: 1,
    promised_date: null,
    contact_note: "",
    contacted_at: null,
    received_at: null,
    follower_name: "",
    overdue: false,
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
  const follow = vi
    .spyOn(assetsService, "followRepair")
    .mockImplementation(async (_id, _v, date, note) => {
      items = [
        {
          ...advance,
          version: 2,
          promised_date: date,
          contact_note: note,
          contacted_at: "2026-11-27T00:00:00Z",
          follower_name: "库管甲",
          overdue: true,
        },
      ]
      return envelope(items[0])
    })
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
    const button = (title: string) =>
      Array.from(container.querySelectorAll("button")).find((b) => b.textContent === title)!
    await act(async () => button("登记跟进").click())
    const fields = container.querySelector("fieldset")!.querySelectorAll("input")
    await act(async () => {
      for (const [i, value] of ["2026-11-26", "已向厂商确认"].entries()) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          fields[i],
          value,
        )
        fields[i].dispatchEvent(new Event("input", { bubbles: true }))
        fields[i].dispatchEvent(new Event("change", { bubbles: true }))
      }
    })
    await act(async () => button("保存跟进").click())
    await until(() => Boolean(container.textContent?.includes("库管甲")))
    expect(follow).toHaveBeenCalledWith(
      "repair",
      1,
      "2026-11-26",
      "已向厂商确认",
      expect.any(String),
    )
    expect(container.textContent).toContain("已逾期")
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
