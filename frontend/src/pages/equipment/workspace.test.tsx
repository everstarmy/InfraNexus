// @vitest-environment happy-dom
import { act, Suspense } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter, Routes, Route } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { beforeAll, expect, it, vi } from "vitest"
import { assetsService, type AssetDeviceDTO } from "@/services/assets"
import { TooltipProvider } from "@/components/ui/tooltip"
import { queryKeys } from "@/lib/query-keys"
import { routePages, detailRoutePages } from "@/routing/pages"

let grantedPermissions: string[] = []
vi.mock("@/stores/auth-context", () => ({
  useAuth: () => ({ user: null, can: (perm: string) => grantedPermissions.includes(perm) }),
}))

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
    value: "32 Gbps",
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

// Load the shared ledger and lazy detail modules before timing user interactions.
beforeAll(async () => {
  await Promise.all([
    routePages["/assets/devices"].preload(),
    ...examples.map(({ path }) =>
      detailRoutePages.find((route) => "/" + route.path === path + "/:id")!.preload(),
    ),
  ])
})

it.each(examples)("$title 使用独立列表和详情，按类别查询并保留返回条件", async (example) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  grantedPermissions = ["assets:devices:read"]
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
  vi.spyOn(assetsService, "deviceFilterOptions").mockResolvedValue({
    ...envelope,
    data: { items: [], total: 0, page: 1, page_size: 20 },
  })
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
    expect(host.querySelector("h1")?.textContent).toBe(example.title + "资产台账")
    expect(list).toHaveBeenCalledWith(
      expect.objectContaining({ category: example.category, lifecycle_state: "in_service" }),
      expect.any(AbortSignal),
    )
    await act(async () => host.querySelector<HTMLAnchorElement>(detailLink)!.click())
    await wait(() => expect(host.textContent).toContain(example.section))
    expect(host.textContent).toContain(example.value)
    expect(host.textContent).toContain("活动告警：—（待采集）")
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
    await wait(() => expect(host.querySelector("h1")?.textContent).toBe(example.title + "资产台账"))
    expect(host.querySelector('button[aria-pressed="true"]')?.textContent).toBe("服役中")
  } finally {
    grantedPermissions = []
    await act(async () => root.unmount())
    client.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

function makeDevice(overrides: Partial<AssetDeviceDTO> = {}): AssetDeviceDTO {
  return {
    manufacturer_name: "测试厂家",
    supplier_name: "测试供应商",
    configuration_name: "标准配置",
    location_path: "机房 A / 机柜 01 / U10–U11",
    receipt_id: "receipt",
    receipt_number: "R1",
    order_number: "P1",
    purchase_batch_id: "order-1",
    contract_number: "C1",
    accepted_at: "2026-12-01T00:00:00Z",
    version: 2,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    sn_rule_version: 1,
    device_model_revision_id: "revision",
    manufacturer_id: "manufacturer",
    supplier_id: "supplier",
    source_receipt_item_id: "item",
    current_custody_location_id: null,
    id: "unit-1",
    category: "server",
    asset_code: "A001",
    model_name: "PowerEdge R760",
    serial_number: "SN-01",
    lifecycle_state: "in_service",
    configuration_version: 2,
    equipment: {
      facts: [{ key: "cpu_cores", label: "物理核心", value: 32, unit: "核" }],
      breakdown_title: "内存条按代际分布",
      breakdown: [{ label: "DDR5", quantity: 8 }],
    },
    hardware: [
      {
        revision_id: "r-mem",
        kind: "memory",
        name: "32GB DDR5 RDIMM",
        quantity: 8,
        spec: { schema_version: 1, capacity_bytes: 32 * 1024 ** 3 },
      },
    ],
    ...overrides,
  }
}

it("硬件变动标签页展示基线对照、品类增量、槽位变更及审计记录", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  grantedPermissions = ["assets:devices:history", "assets:components:read"]
  const d = makeDevice({ category: "server" })
  const envelope = { code: 200000, message: "ok", request_id: "1", timestamp: 0 }

  vi.spyOn(assetsService, "getDevice").mockResolvedValue({ ...envelope, data: d })
  vi.spyOn(assetsService, "listCurrentConfigurationItems").mockResolvedValue({
    ...envelope,
    data: {
      items: [
        {
          id: "alloc-1",
          version: 1,
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-01T00:00:00Z",
          part_item_id: "part-1",
          device_id: "unit-1",
          slot_key: "DIMM_B2",
          installed_at: "2026-12-02T00:00:00Z",
          recorded_at: "2026-12-02T00:00:00Z",
          removed_at: null,
          ended_recorded_at: null,
          start_action_id: "act-1",
          end_action_id: null,
          part: {
            id: "part-1",
            version: 1,
            created_at: "2026-12-01T00:00:00Z",
            updated_at: "2026-12-01T00:00:00Z",
            sn_rule_version: 1,
            internal_code: "PART-001",
            part_model_revision_id: "r-mem",
            manufacturer_id: "manufacturer",
            serial_number: "MEM-SN-1",
            source_receipt_component_id: null,
            quality_state: "healthy",
          },
        },
      ],
      total: 1,
      page: 1,
      page_size: 10,
    },
  })
  vi.spyOn(assetsService, "getOriginalConfiguration").mockResolvedValue({
    ...envelope,
    data: {
      id: "base-1",
      version: 1,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
      device_id: "unit-1",
      receipt_item_id: "ri-1",
      device_model_revision_id: "revision",
      snapshot: {
        schema_version: 1,
        name: "PowerEdge R760",
        manufacturer_name: "测试厂家",
        model_revision_id: "revision",
        serial_number: "SN-01",
        spec: { schema_version: 1 },
      },
      accepted_at: "2026-12-01T00:00:00Z",
      accepted_by: "user-1",
      action_id: "act-0",
      component_count: 4,
      photos: [],
      hardware: [
        {
          revision_id: "r-mem",
          kind: "memory",
          name: "32GB DDR5 RDIMM",
          quantity: 4,
          spec: { schema_version: 1, capacity_bytes: 32 * 1024 ** 3 },
        },
      ],
    },
  })
  vi.spyOn(assetsService, "listOriginalConfigurationItems").mockResolvedValue({
    ...envelope,
    data: { items: [], total: 0, page: 1, page_size: 100 },
  })
  vi.spyOn(assetsService, "getConfigurationDiff").mockResolvedValue({
    ...envelope,
    data: {
      baseline_id: "base-1",
      configuration_version: 2,
      items: [
        {
          part_item_id: "part-1",
          change: "moved",
          original_slot_key: "DIMM_A1",
          current_slot_key: "DIMM_B2",
        },
      ],
      total: 1,
      page: 1,
      page_size: 100,
    },
  })
  vi.spyOn(assetsService, "repairs").mockResolvedValue({
    ...envelope,
    data: { items: [], total: 0, page: 1, page_size: 20 },
  })
  vi.spyOn(assetsService, "getDeviceHistory").mockResolvedValue({
    ...envelope,
    data: {
      items: [
        {
          id: "hist-1",
          version: 1,
          kind: "device_configuration_change",
          resource_id: "unit-1",
          actor_user_id: "u1",
          request_id: "req-xyz",
          created_at: "2026-12-02T01:00:00Z",
          updated_at: "2026-12-02T01:00:00Z",
          before: {},
          after: {},
        },
      ],
      total: 1,
      page: 1,
      page_size: 20,
    },
  })

  const detailRoute = detailRoutePages.find((r) => r.path === "assets/servers/:id")!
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
    await detailRoute.preload()
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={["/assets/servers/unit-1#changes"]}>
          <QueryClientProvider client={client}>
            <TooltipProvider>
              <Suspense fallback={null}>
                <Routes>
                  <Route path="/assets/servers/:id" element={<Detail />} />
                </Routes>
              </Suspense>
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      ),
    )

    await wait(() => expect(host.textContent).toContain("验收 4 件 → 当前 8 件"))
    expect(host.textContent).toContain("PART-001")
    expect(host.textContent).toContain("DIMM_A1")
    expect(host.textContent).toContain("DIMM_B2")
    await wait(() => expect(host.textContent).toContain("硬件配置变更"))
  } finally {
    grantedPermissions = []
    await act(async () => root.unmount())
    client.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

it("存储和光纤交换机展示可视化逻辑配置，服务器隐藏该分区", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const envelope = { code: 200000, message: "ok", request_id: "1", timestamp: 0 }
  vi.spyOn(assetsService, "listCurrentConfigurationItems").mockResolvedValue({
    ...envelope,
    data: { items: [], total: 0, page: 1, page_size: 10 },
  })

  const storageDevice = makeDevice({
    category: "storage",
    model_name: "OceanStor 5500",
    observation: {
      source: "阵列采集器",
      observed_at: "2026-12-02T06:00:00Z",
      health: "healthy",
      alerts: [],
      logical_config: [
        { kind: "pool", name: "Pool_NVMe_01", context: "Controller A", members: ["DiskGroup_0"] },
        { kind: "volume", name: "LUN_ERP_DB", context: "Pool_NVMe_01", members: ["2 TB"] },
        { kind: "mapping", name: "Host_App01", context: "业务组", members: ["LUN_ERP_DB"] },
      ],
    },
  })

  vi.spyOn(assetsService, "getDevice").mockResolvedValue({ ...envelope, data: storageDevice })
  const storageRoute = detailRoutePages.find((r) => r.path === "assets/storage/:id")!
  const StorageDetail = storageRoute.Page
  const host = document.createElement("div")
  const root = createRoot(host)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wait = async (fn: () => void) =>
    vi.waitFor(async () => {
      await act(() => new Promise((r) => setTimeout(r, 5)))
      fn()
    })

  try {
    await storageRoute.preload()
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={["/assets/storage/unit-1#logical"]}>
          <QueryClientProvider client={client}>
            <TooltipProvider>
              <Suspense fallback={null}>
                <Routes>
                  <Route path="/assets/storage/:id" element={<StorageDetail />} />
                </Routes>
              </Suspense>
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      ),
    )
    await wait(() => expect(host.textContent).toContain("逻辑资源分配链路视图"))
    expect(host.textContent).toContain("Pool_NVMe_01")
    expect(host.textContent).toContain("LUN_ERP_DB")
    expect(host.textContent).toContain("Host_App01")

    const fcDevice = makeDevice({
      category: "fc_switch",
      model_name: "Brocade G620",
      observation: {
        source: "SAN 采集器",
        observed_at: "2026-12-02T06:00:00Z",
        health: "healthy",
        alerts: [],
        logical_config: [
          {
            kind: "port",
            name: "FC1/0",
            context: "Fabric_A",
            members: [],
            attributes: { 状态: "Online", 速率: "32 Gbps" },
          },
          {
            kind: "zone",
            name: "zone_db_01",
            context: "Fabric_A",
            members: ["app01_hba0", "array01_p0"],
          },
        ],
      },
    })
    vi.spyOn(assetsService, "getDevice").mockResolvedValue({ ...envelope, data: fcDevice })
    const fcRoute = detailRoutePages.find((r) => r.path === "assets/fc-switches/:id")!
    const FCDetail = fcRoute.Page
    await fcRoute.preload()
    client.clear()
    await act(async () =>
      root.render(
        <MemoryRouter key="fc" initialEntries={["/assets/fc-switches/unit-1#logical"]}>
          <QueryClientProvider client={client}>
            <TooltipProvider>
              <Suspense fallback={null}>
                <Routes>
                  <Route path="/assets/fc-switches/:id" element={<FCDetail />} />
                </Routes>
              </Suspense>
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      ),
    )
    await wait(() => expect(host.textContent).toContain("Brocade 逻辑配置"))
    expect(host.textContent).toContain("FC1/0")
    expect(host.textContent).toContain("zone_db_01")
    expect(host.textContent).toContain("app01_hba0")
    const ports = () => Array.from(host.querySelectorAll("button")).find(b => b.textContent?.startsWith("交换机端口"))
    expect(ports()?.textContent).toBe("交换机端口1")
    for (const logical_config of [[], undefined]) {
      client.setQueryData(queryKeys.assetDevice("unit-1"), {
        ...envelope, data: { ...fcDevice, observation: { ...fcDevice.observation, logical_config } },
      })
      await wait(() => expect(ports()?.textContent).toBe(logical_config ? "交换机端口0" : "交换机端口—"))
    }

  } finally {
    await act(async () => root.unmount())
    client.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

it("告警处理标签页支持查看、快速确认、历史记录展示及已接入监控读数", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  grantedPermissions = ["assets:devices:handle-alerts"]
  const envelope = { code: 200000, message: "ok", request_id: "1", timestamp: 0 }
  vi.spyOn(assetsService, "listCurrentConfigurationItems").mockResolvedValue({
    ...envelope,
    data: { items: [], total: 0, page: 1, page_size: 10 },
  })
  const d = makeDevice({
    category: "server",
    observation: {
      source: "Redfish",
      observed_at: "2026-12-02T07:00:00Z",
      health: "degraded",
      firmware: "iDRAC 7.10",
      alerts: [
        {
          fingerprint: "fp-psu-1",
          code: "PSU_WARN",
          level: "critical",
          subject: "PSU 1",
          message: "输入电压偏低",
        },
      ],
    },
    alert_history: [
      {
        id: "h-1",
        device_id: "unit-1",
        fingerprint: "fp-old",
        level: "warning",
        subject: "风扇 2",
        message: "曾经转速偏低",
        status: "resolved",
        note: "已更换风扇模组",
        handled_by: "u1",
        handled_by_name: "张工",
        handled_at: "2026-12-01T10:00:00Z",
        updated_at: "2026-12-01T10:00:00Z",
        history: [],
      },
    ],
    monitoring: {
      status: "connected",
      planned_source: "Redfish",
      metrics: [
        {
          key: "inlet_temperature",
          label: "进风温度",
          unit: "°C",
          scope: "sensor",
          readings: [
            {
              subject: "Front Ambient",
              value: 25.4,
              observed_at: "2026-12-02T07:00:00Z",
              source: "Redfish",
            },
          ],
        },
      ],
    },
  })

  vi.spyOn(assetsService, "getDevice").mockResolvedValue({ ...envelope, data: d })
  const handleSpy = vi.spyOn(assetsService, "handleDeviceAlert").mockResolvedValue({
    ...envelope,
    data: {
      id: "h-2",
      device_id: "unit-1",
      fingerprint: "fp-psu-1",
      level: "critical",
      subject: "PSU 1",
      message: "输入电压偏低",
      status: "acknowledged",
      note: "值班人员已确认告警",
      handled_by: "u1",
      handled_by_name: "值班员",
      handled_at: "2026-12-02T07:05:00Z",
      updated_at: "2026-12-02T07:05:00Z",
      history: [],
    },
  })

  const serverRoute = detailRoutePages.find((r) => r.path === "assets/servers/:id")!
  const ServerDetail = serverRoute.Page
  const host = document.createElement("div")
  const root = createRoot(host)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wait = async (fn: () => void) =>
    vi.waitFor(async () => {
      await act(() => new Promise((r) => setTimeout(r, 5)))
      fn()
    })

  try {
    await serverRoute.preload()
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={["/assets/servers/unit-1#alerts"]}>
          <QueryClientProvider client={client}>
            <TooltipProvider>
              <Suspense fallback={null}>
                <Routes>
                  <Route path="/assets/servers/:id" element={<ServerDetail />} />
                </Routes>
              </Suspense>
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      ),
    )

    await wait(() => expect(host.textContent).toContain("当前实例告警处置台"))
    expect(host.textContent).toContain("PSU 1")
    expect(host.textContent).toContain("输入电压偏低")
    expect(host.textContent).toContain("已恢复及手工告警处置档案")
    expect(host.textContent).toContain("已更换风扇模组")

    const ackButton = Array.from(host.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "确认告警",
    )
    expect(ackButton).toBeTruthy()
    await act(async () => ackButton!.click())
    await wait(() => expect(handleSpy).toHaveBeenCalledTimes(1))
    expect(handleSpy).toHaveBeenCalledWith(
      "unit-1",
      expect.objectContaining({ fingerprint: "fp-psu-1", status: "acknowledged" }),
      expect.stringMatching(/^alert-ack-/),
    )

    const monitoringTab = Array.from(host.querySelectorAll<HTMLElement>('[role="tab"]')).find(
      (tab) => tab.textContent === "运行监控",
    )
    await act(async () => monitoringTab!.click())
    await wait(() => expect(host.textContent).toContain("已接入"))
    expect(host.textContent).toContain("Front Ambient")
    expect(host.textContent).toContain("25.4 °C")
  } finally {
    grantedPermissions = []
    await act(async () => root.unmount())
    client.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

it("硬件概览首屏配置卡片直接展示具体型号、数量与规格详情", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const envelope = { code: 200000, message: "ok", request_id: "1", timestamp: 0 }
  vi.spyOn(assetsService, "listCurrentConfigurationItems").mockResolvedValue({
    ...envelope,
    data: { items: [], total: 0, page: 1, page_size: 10 },
  })
  const d = makeDevice({
    category: "server",
    equipment: {
      facts: [
        { key: "cpu_cores", label: "物理核心", value: 128, unit: "核" },
        { key: "cpu_threads", label: "硬件线程", value: 256, unit: "线程" },
      ],
      breakdown_title: "内存条按代际分布",
      breakdown: [{ label: "DDR5", quantity: 16 }],
    },
    hardware: [
      {
        revision_id: "r-cpu",
        kind: "cpu",
        name: "Xeon 8592+",
        quantity: 2,
        spec: { schema_version: 1, cores: 64, threads: 128, base_frequency_mhz: 1900 },
      },
      {
        revision_id: "r-mem",
        kind: "memory",
        name: "Samsung 128GB DDR5",
        quantity: 16,
        spec: {
          schema_version: 1,
          capacity_bytes: 128 * 1024 ** 3,
          memory_generation: "DDR5",
          speed_mt_s: 5600,
          ecc: true,
        },
      },
    ],
  })
  vi.spyOn(assetsService, "getDevice").mockResolvedValue({ ...envelope, data: d })

  const serverRoute = detailRoutePages.find((r) => r.path === "assets/servers/:id")!
  const ServerDetail = serverRoute.Page
  const host = document.createElement("div")
  const root = createRoot(host)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wait = async (fn: () => void) =>
    vi.waitFor(async () => {
      await act(() => new Promise((r) => setTimeout(r, 5)))
      fn()
    })

  try {
    await serverRoute.preload()
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={["/assets/servers/unit-1"]}>
          <QueryClientProvider client={client}>
            <TooltipProvider>
              <Suspense fallback={null}>
                <Routes>
                  <Route path="/assets/servers/:id" element={<ServerDetail />} />
                </Routes>
              </Suspense>
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      ),
    )

    await wait(() => expect(host.textContent).toContain("2 颗 · 128 核 / 256 线程"))
    const summarySection = host.querySelector('[aria-label="硬件装机配置摘要"]')!
    expect(summarySection.textContent).toContain("Xeon 8592+")
    expect(summarySection.textContent).toContain("× 2")
    expect(summarySection.textContent).toContain("2 TB · 16 根")
    expect(summarySection.textContent).toContain("Samsung 128GB DDR5")
    expect(summarySection.textContent).toContain("× 16")
    expect(summarySection.textContent).toContain("5600 MT/s")
  } finally {
    await act(async () => root.unmount())
    client.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

it("多型号子系统启用横向轮播，所有卡片直接按 12 列网格对齐并纳入服务器光模块", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const envelope = { code: 200000, message: "ok", request_id: "1", timestamp: 0 }
  vi.spyOn(assetsService, "listCurrentConfigurationItems").mockResolvedValue({
    ...envelope,
    data: { items: [], total: 0, page: 1, page_size: 10 },
  })
  const d = makeDevice({
    category: "server",
    hardware: [
      {
        revision_id: "r-cpu",
        kind: "cpu",
        name: "Xeon 8592+",
        quantity: 2,
        spec: { schema_version: 1, cores: 64, threads: 128 },
      },
      {
        revision_id: "r-disk-1",
        kind: "disk",
        name: "NVMe SSD 3.84TB",
        quantity: 12,
        spec: { schema_version: 1, capacity_bytes: 3.84 * 1000 ** 4, media_type: "SSD" },
      },
      {
        revision_id: "r-disk-2",
        kind: "disk",
        name: "SATA SSD 960GB",
        quantity: 4,
        spec: { schema_version: 1, capacity_bytes: 960 * 1000 ** 3, media_type: "SSD" },
      },
      {
        revision_id: "r-ctrl-1",
        kind: "controller",
        name: "RAID控制器 4GB缓存",
        quantity: 1,
        spec: { schema_version: 1, cache_gb: 4 },
      },
      {
        revision_id: "r-psu-1",
        kind: "power_supply",
        name: "电源 2000W AC",
        quantity: 2,
        spec: { schema_version: 1, wattage: 2000 },
      },
      {
        revision_id: "r-optic-1",
        kind: "optical_module",
        name: "25G SFP28 光模块",
        quantity: 4,
        spec: { schema_version: 1, speed_mbps: 25000, protocol: "25GE" },
      },
    ],
  })
  vi.spyOn(assetsService, "getDevice").mockResolvedValue({ ...envelope, data: d })

  const serverRoute = detailRoutePages.find((r) => r.path === "assets/servers/:id")!
  const ServerDetail = serverRoute.Page
  const host = document.createElement("div")
  const root = createRoot(host)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wait = async (fn: () => void) =>
    vi.waitFor(async () => {
      await act(() => new Promise((r) => setTimeout(r, 5)))
      fn()
    })

  try {
    await serverRoute.preload()
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={["/assets/servers/unit-1"]}>
          <QueryClientProvider client={client}>
            <TooltipProvider>
              <Suspense fallback={null}>
                <Routes>
                  <Route path="/assets/servers/:id" element={<ServerDetail />} />
                </Routes>
              </Suspense>
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      ),
    )

    await wait(() => expect(host.textContent).toContain("16 块"))
    const summarySection = host.querySelector('[aria-label="硬件装机配置摘要"]')!
    const directCards = Array.from(summarySection.children).filter(
      (el) => el.tagName.toLowerCase() === "article",
    )
    expect(directCards).toHaveLength(6)

    const diskCard = directCards.find((el) => el.textContent?.includes("本地磁盘与阵列卡"))!
    expect(diskCard.querySelector('[data-slot="carousel"]')).toBeTruthy()
    expect(diskCard.textContent).toContain("1 / 3")
    expect(diskCard.querySelector('button[aria-label="上一项本地磁盘与阵列卡"]')).toBeTruthy()
    expect(diskCard.querySelector('button[aria-label="下一项本地磁盘与阵列卡"]')).toBeTruthy()
    expect(diskCard.textContent).toContain("含控制器 / 阵列卡 ×1")

    const cpuCard = directCards.find((el) => el.textContent?.includes("处理器 (CPU)"))!
    expect(cpuCard.querySelector('[data-slot="carousel"]')).toBeNull()

    const powerCard = directCards.find((el) => el.textContent?.includes("电源与散热 / 其他"))!
    expect(powerCard.textContent).toContain("含光模块 ×4")
    expect(powerCard.textContent).toContain("25G SFP28 光模块")
    expect(powerCard.querySelector('[data-slot="carousel"]')).toBeTruthy()
    expect(powerCard.textContent).toContain("1 / 2")
  } finally {
    await act(async () => root.unmount())
    client.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
