// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { expect, it, vi } from "vitest"
import { ConfirmProvider } from "@/components/common/confirm-dialog"
import type { Envelope } from "@/services/types"
import {
  mountsService,
  type MountDetail,
  type MountFact,
  type MountPlanItem,
} from "@/services/work-orders"
import MountOrderDetailPage from "./detail"

vi.mock("@/stores/auth-context", () => ({
  useAuth: () => ({
    can: (code: string) => code === "work-orders:execute",
    user: { id: "operator" },
  }),
}))
vi.mock("@/lib/notify", () => ({ notify: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))

function ok<T>(data: T): Envelope<T> {
  return { data, code: 200000, message: "ok", request_id: "test", timestamp: 0 }
}

function changeValue(element: HTMLSelectElement | HTMLTextAreaElement, value: string) {
  const prototype =
    element instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLTextAreaElement.prototype
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value)
  element.dispatchEvent(new Event("input", { bubbles: true }))
  element.dispatchEvent(new Event("change", { bubbles: true }))
}

async function waitFor(ready: () => boolean) {
  for (let attempt = 0; attempt < 80 && !ready(); attempt++) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
  }
  expect(ready()).toBe(true)
}

const items: MountPlanItem[] = [1, 2, 3].map((number) => ({
  device_id: "device-" + number,
  asset_code: "DEV-" + number,
  serial_number: "SN-" + number,
  model_name: "2U 服务器",
  source_location: "待上架库房",
  height_u: 2,
  rack_id: number === 1 ? "rack-a" : "rack-b",
  rack_path: number === 1 ? "机房 / A01" : "机房 / B01",
  start_unit: number * 2 - 1,
  addresses: [],
}))

it("在手机上按柜和结果筛选，逐台登记只提交点选设备", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.stubGlobal("innerWidth", 390)
  const at = "2026-11-21T10:00:00Z"
  const installed: MountFact = {
    id: "fact-2",
    device_id: "device-2",
    action_id: "event",
    order_version: 7,
    outcome: "installed",
    effective_at: at,
    recorded_at: at,
    evidence: "机位已核对",
    network_verified: false,
  }
  let order: MountDetail = {
    id: "order",
    version: 7,
    number: "MNT-01",
    title: "现场模拟上架",
    notes: "",
    state: "executing",
    item_count: items.length,
    applicant_id: "applicant",
    applicant_name: "申请人",
    reservation_expires_at: null,
    started_at: at,
    completed_at: null,
    created_at: at,
    updated_at: at,
    items,
    latest_facts: [installed],
  }
  vi.spyOn(mountsService, "detail").mockImplementation(async () => ok(order))
  const record = vi.spyOn(mountsService, "act").mockImplementation(async (_id, _action, input) => {
    const facts = new Map(order.latest_facts.map((fact) => [fact.device_id, fact]))
    const version = order.version + 1
    for (const fact of input.facts ?? []) {
      facts.set(fact.device_id, {
        ...fact,
        id: "fact-" + version,
        action_id: "event",
        order_version: version,
        recorded_at: at,
      })
    }
    order = { ...order, version, latest_facts: [...facts.values()] }
    return ok(order)
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  const control = (label: string) =>
    host.querySelector<HTMLElement>('[aria-label="' + label + '"]')!
  const button = (label: string, scope: ParentNode = host) =>
    [...scope.querySelectorAll("button")].find((element) => element.textContent?.trim() === label)
  const dialog = () => document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!

  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ConfirmProvider>
            <MemoryRouter initialEntries={["/work-orders/order"]}>
              <Routes>
                <Route path="/work-orders/:id" element={<MountOrderDetailPage />} />
              </Routes>
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>,
      ),
    )
    await waitFor(() => Boolean(host.querySelector('section[aria-label="设备清单"]')))
    expect(host.querySelector("table")).toBeNull()
    await act(async () => {
      button("全选当前结果")!.click()
      changeValue(control("按目标机柜筛选") as HTMLSelectElement, "rack-b")
      changeValue(control("按现场结果筛选") as HTMLSelectElement, "pending")
    })
    expect(host.textContent).toContain("其中 2 台超出当前筛选范围")
    expect(control("登记 DEV-1 的现场结果")).toBeNull()
    expect(control("登记 DEV-2 的现场结果")).toBeNull()
    await act(async () => control("登记 DEV-3 的现场结果").click())
    await waitFor(() => !!dialog())
    expect(dialog().textContent).toContain("本次设备 · 1 台")
    expect(dialog().textContent).toContain("DEV-3")
    expect(dialog().textContent).not.toContain("DEV-1")
    await act(async () => {
      changeValue(dialog().querySelector("select")!, "failed")
      changeValue(dialog().querySelector("textarea")!, "导轨规格待确认")
    })
    await act(async () => button("保存现场结果", dialog())!.click())
    await waitFor(() => !dialog() && record.mock.calls.length === 1)
    expect(record.mock.calls[0].slice(0, 3)).toEqual([
      "order",
      "execution",
      {
        expected_version: 7,
        facts: [
          {
            device_id: "device-3",
            outcome: "failed",
            effective_at: expect.any(String),
            evidence: "导轨规格待确认",
            network_verified: false,
          },
        ],
      },
    ])
    expect(host.textContent).toContain("没有符合筛选条件的设备")
    await act(async () => changeValue(control("按现场结果筛选") as HTMLSelectElement, "failed"))
    expect(host.textContent).toContain("导轨规格待确认")
  } finally {
    await act(async () => root.unmount())
    host.remove()
    client.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
