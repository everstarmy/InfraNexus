// @vitest-environment happy-dom
import { act, Suspense } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter, Routes, Route } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { expect, it, vi } from "vitest"
import { assetsService, type AssetDeviceDTO } from "@/services/assets"
import { TooltipProvider } from "@/components/ui/tooltip"
import { queryKeys } from "@/lib/query-keys"
import { routePages, detailRoutePages } from "@/routing/pages"

vi.mock("@/stores/auth-context", () => ({ useAuth: () => ({ user: null, can: () => false }) }))

const examples = [
  {
    path: "/assets/servers",
    category: "server",
    title: "服务器",
    section: "计算与内存配置",
    kind: "memory",
    spec: { capacity_bytes: 16 * 1024 ** 3 },
    value: "32 GB",
  },
  {
    path: "/assets/fc-switches",
    category: "fc_switch",
    title: "光纤交换机",
    section: "光模块规格与数量",
    kind: "optical_module",
    spec: { speed_mbps: 32000 },
    value: "32000 Mbps",
  },
  {
    path: "/assets/storage",
    category: "storage",
    title: "存储设备",
    section: "磁盘型号与介质",
    kind: "disk",
    spec: { capacity_bytes: 1024 ** 4 },
    value: "2 TB",
  },
] as const

it.each(examples)("$title 使用独立列表和详情，按类别查询并保留返回条件", async (example) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const d: AssetDeviceDTO = {
    manufacturer_name: "测试厂家",
    supplier_name: "测试供应商",
    configuration_name: "标准配置",
    location_path: "库房 A",
    receipt_id: "receipt",
    receipt_number: "R1",
    order_number: "P1",
    purchase_batch_id: "order-1",
    contract_number: "C1",
    accepted_at: null,
    version: 1,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    sn_rule_version: 1,
    device_model_revision_id: "revision",
    manufacturer_id: "manufacturer",
    supplier_id: "supplier",
    source_receipt_item_id: "item",
    current_custody_location_id: null,
    id: "unit-1",
    category: example.category,
    asset_code: "A001",
    model_name: "型号 A",
    serial_number: "SN-01",
    lifecycle_state: "in_service",
    configuration_version: 1,
    equipment: {
      facts: [{ key: "test", label: "测试配置", value: null, unit: "个" }],
      breakdown_title: "在位分布",
      breakdown: [{ label: "规格未登记", quantity: 2 }],
    },
    monitoring: {
      status: "not_connected",
      planned_source: "测试只读接口",
      metrics: [{ key: "sample", label: "样本指标", scope: "device", unit: "W", readings: [] }],
    },
    hardware: [
      {
        revision_id: "r1",
        kind: example.kind,
        name: "组件样本",
        quantity: 2,
        spec: { schema_version: 1, ...example.spec },
      },
    ],
  }
  const envelope = { code: 200000, message: "ok", request_id: "1", timestamp: 0 }
  vi.spyOn(assetsService, "listCurrentConfigurationItems").mockResolvedValue({
    ...envelope,
    data: { items: [], total: 0, page: 1, page_size: 10 },
  })
  const list = vi
    .spyOn(assetsService, "listDevices")
    .mockResolvedValue({ ...envelope, data: { items: [d], page: 1, total: 1, page_size: 20 } })
  vi.spyOn(assetsService, "getDevice").mockResolvedValue({ ...envelope, data: d })
  const detailRoute = detailRoutePages.find((route) => "/" + route.path === example.path + "/:id")!
  expect(detailRoute.permission).toBe("assets:devices:read")
  const List = routePages[example.path].Page
  const Detail = detailRoute.Page
  const host = document.createElement("div")
  const root = createRoot(host)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wait = async (fn: () => void) =>
    vi.waitFor(async () => {
      await act(() => new Promise((r) => setTimeout(r, 5)))
      fn()
    })
  try {
    await Promise.all([routePages[example.path].preload(), detailRoute.preload()])
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={[example.path + "?lifecycle_state=in_service"]}>
          <QueryClientProvider client={client}>
            <TooltipProvider>
              <Suspense fallback={null}>
                <Routes>
                  <Route path={example.path} element={<List />} />
                  <Route path={example.path + "/:id"} element={<Detail />} />
                </Routes>
              </Suspense>
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      ),
    )
    const detailLink = 'a[href="' + example.path + '/unit-1?lifecycle_state=in_service"]'
    await wait(() => expect(host.querySelector(detailLink)).toBeTruthy())
    expect(host.querySelector("h1")?.textContent).toBe(example.title)
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ category: example.category, lifecycle_state: "in_service" }),
      expect.any(AbortSignal),
    )
    await act(async () => host.querySelector<HTMLAnchorElement>(detailLink)!.click())
    await wait(() => expect(host.textContent).toContain(example.section))
    expect(host.textContent).toContain(example.value)
    expect(host.textContent).toContain("在位分布")
    const procurementTab = Array.from(host.querySelectorAll<HTMLElement>('[role="tab"]')).find(
      (tab) => tab.textContent === "采购与验收",
    )
    await act(async () => procurementTab!.click())
    await wait(() => expect(host.textContent).toContain("采购来源"))
    expect(host.textContent).toContain("P1")
    expect(host.textContent).toContain("R1")
    expect(host.querySelector('a[href="/arrival-orders/order-1"]')).toBeNull()
    expect(host.querySelector('a[href="/receipts/receipt"]')).toBeNull()
    const monitoringTab = Array.from(host.querySelectorAll<HTMLElement>('[role="tab"]')).find(
      (tab) => tab.textContent === "运行监控",
    )
    expect(monitoringTab).toBeTruthy()
    await act(async () => monitoringTab!.click())
    await wait(() => expect(host.textContent).toContain("暂无采样"))
    expect(host.textContent).toContain("待接入采集")
    expect(host.textContent).toContain("测试只读接口")
    expect(host.querySelector("h1")?.textContent).toBe("型号 A")
    expect(host.textContent).toContain("A001")
    expect(
      host.querySelector('a[href="' + example.path + '?lifecycle_state=in_service"]'),
    ).toBeTruthy()
    await act(async () => {
      client.setQueryData(queryKeys.assetDevice("unit-1"), {
        ...envelope,
        data: { ...d, category: "other" },
      })
    })
    await wait(() => expect(host.textContent).toContain("该设备不属于"))
    expect(host.textContent).not.toContain(example.section)
    await act(async () =>
      host
        .querySelector<HTMLAnchorElement>(
          'a[href="' + example.path + '?lifecycle_state=in_service"]',
        )!
        .click(),
    )
    await wait(() => expect(host.querySelector("h1")?.textContent).toBe(example.title))
    expect(host.querySelector('button[aria-pressed="true"]')?.textContent).toBe("在役")
  } finally {
    await act(async () => root.unmount())
    client.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
