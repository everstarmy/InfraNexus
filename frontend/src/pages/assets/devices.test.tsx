// @vitest-environment happy-dom
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { act } from "react"
import { createRoot } from "react-dom/client"
import { Link, MemoryRouter, useLocation } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { addDays, format } from "date-fns"
import { TooltipProvider } from "@/components/ui/tooltip"
import { assetsService, type AssetDeviceDTO } from "@/services/assets"
import { procurement } from "@/services/procurement"
import { warehousesService } from "@/services/locations"
import { companiesService } from "@/services/vendor-management"
import DeviceAssetsPage from "./devices"
import { countSecondaryServerFilters, validServerFilters } from "./server-ledger-filters"

const bulkTrigger = '[data-slot="data-table-header"] button[aria-label$="发起工单"]'
const bulkActionsRegion = '[role="region"][aria-label="发起工单"]'

vi.mock("@/services/assets", () => ({
  assetsService: {
    listDevices: vi.fn(),
    getDeviceHistory: vi.fn(),
    deviceFilterOptions: vi.fn(),
  },
}))

vi.mock("@/services/locations", () => ({
  warehousesService: {
    list: vi.fn(),
  },
}))

vi.mock("@/services/receiving-models", () => ({
  deviceModelsService: {
    list: vi.fn(),
    get: vi.fn(),
  },
}))

vi.mock("@/services/vendor-management", () => ({
  companiesService: {
    list: vi.fn(),
    get: vi.fn(),
  },
}))

vi.mock("@/services/collection", () => ({ collection: { query: async () => ({ data: [] }) } }))

const canMock = vi.fn((_code: string) => true)

vi.mock("@/stores/auth-context", () => ({
  useAuth: () => ({
    user: { id: "u-1", is_admin: true, roles: [{ code: "admin", status: 1 }] },
    can: (code: string) => canMock(code),
  }),
}))

vi.mock("@/hooks/use-debounced-value", () => ({
  useDebouncedValue: <T,>(value: T) => value,
}))

vi.mock("@/lib/notify", () => ({
  notify: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}))

describe("DeviceAssetsPage", () => {
  let queryClient: QueryClient
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  const sampleDevice: AssetDeviceDTO = {
    id: "dev-1",
    version: 1,
    created_at: "2026-05-01T10:00:00Z",
    updated_at: "2026-05-01T10:00:00Z",
    sn_rule_version: 1,
    asset_code: "DEV-2026-001",
    device_model_revision_id: "rev-1",
    manufacturer_id: "mfr-1",
    manufacturer_name: "新华三",
    model_name: "R4900 G6",
    configuration_name: "标准双路",
    serial_number: "SN2026001",
    supplier_id: "sup-1",
    supplier_name: "神州数码",
    source_receipt_item_id: "ri-1",
    receipt_id: "rcpt-1",
    receipt_number: "RC-2026-001",
    order_number: "PO-2026-001",
    contract_number: "HT-2026-001",
    accepted_at: "2026-05-01T10:00:00Z",
    lifecycle_state: "in_stock",
    current_custody_location_id: "loc-1",
    location_path: "北京一库 / A01 / 01",
    configuration_version: 2,
    hardware: [
      {
        revision_id: "cpu-1",
        kind: "cpu",
        name: "Xeon Gold 6430",
        quantity: 2,
        spec: { schema_version: 1, cores: 32 },
      },
    ],
    warranty: {
      start_date: "2026-05-01",
      end_date: "2020-01-01",
      provider: "原厂维保",
    },
  }

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    // Work-order-only selection must exclude both contract and collection actions.
    canMock.mockImplementation((code) => !code.startsWith("collection:") && code !== "assets:devices:link-contract")
    vi.mocked(assetsService.listDevices).mockResolvedValue({
      code: 200000,
      message: "ok",
      request_id: "req-1",
      data: {
        items: [sampleDevice],
        total: 1,
        page: 1,
        page_size: 20,
      },
    })
    vi.mocked(assetsService.deviceFilterOptions).mockResolvedValue({
      code: 200000,
      message: "ok",
      request_id: "filters",
      data: { items: [], total: 0, page: 1, page_size: 20 },
    })
    vi.mocked(warehousesService.list).mockResolvedValue({
      code: 200000,
      message: "ok",
      request_id: "req-2",
      data: {
        items: [
          {
            id: "wh-1",
            name: "北京一库",
            datacenter_id: "dc-1",
            status: 1,
            version: 1,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          },
        ],
        total: 1,
        page: 1,
        page_size: 100,
      },
    })
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
      },
    })
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    document.body.innerHTML = ""
  })

  it("restores URL filters, toggles secondary filters, resets all filters, and exposes hardware/warranty columns", async () => {
    await act(async () => {
      root.render(
        <MemoryRouter
          initialEntries={["/assets/devices?lifecycle_state=in_stock&receipt_number=RC-2026"]}
        >
          <QueryClientProvider client={queryClient}>
            <TooltipProvider>
              <DeviceAssetsPage />
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      )
    })

    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })

    expect(assetsService.listDevices).toHaveBeenCalledWith(
      expect.objectContaining({
        lifecycle_state: "in_stock",
        receipt_number: "RC-2026",
        page: 1,
        page_size: 20,
      }),
      expect.any(AbortSignal),
    )

    expect(document.body.textContent).toContain("DEV-2026-001")
    expect(document.body.textContent).toContain("已到期")

    // Secondary filter bar is collapsed by default when only primary filters are set
    expect(document.querySelector('[data-slot="device-secondary-filters"]')).toBeNull()

    const moreFiltersButton = Array.from(document.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("更多筛选"),
    )!
    await act(async () => {
      moreFiltersButton.click()
    })
    expect(document.querySelector('[data-slot="device-secondary-filters"]')).not.toBeNull()

    // Unified reset clears both primary filters and search
    const resetButton = Array.from(document.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("重置筛选"),
    )!
    await act(async () => {
      resetButton.click()
    })

    expect(assetsService.listDevices).toHaveBeenLastCalledWith(
      expect.objectContaining({
        lifecycle_state: undefined,
        receipt_number: undefined,
        page: 1,
      }),
      expect.any(AbortSignal),
    )

    // View options include hardware and warranty columns with Chinese labels
    const settingsBtn = document.querySelector<HTMLButtonElement>('button[aria-label="表格设置"]')!
    await act(async () => {
      settingsBtn.click()
    })
    expect(document.body.textContent).toContain("当前装机配置")
    expect(document.body.textContent).toContain("维保状态")
  })

  it.each([
    ["/assets/servers", "server", "服务器资产台账"],
    ["/assets/storage", "storage", "存储设备资产台账"],
    ["/assets/fc-switches", "fc_switch", "光纤交换机资产台账"],
  ] as const)("requests a category page for %s", async (path, category, title) => {
    vi.mocked(assetsService.listDevices).mockResolvedValueOnce({
      code: 200000,
      message: "ok",
      request_id: "category",
      data: {
        items: [
          {
            ...sampleDevice,
            category,
            physical_spec: {
              mounting_type: "rack",
              height_u: 2,
              rated_power_w: 800,
              spec: { schema_version: 1 },
            },
            hardware: [
              ...sampleDevice.hardware,
              {
                revision_id: "mem-1",
                kind: "memory",
                name: "DDR5 RDIMM",
                quantity: 4,
                spec: {
                  schema_version: 1,
                  capacity_bytes: 32 * 2 ** 30,
                  memory_generation: "DDR5",
                },
              },
            ],
          },
        ],
        total: 21,
        page: 2,
        page_size: 20,
      },
    })
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[path + "?page=2&lifecycle_state=in_stock"]}>
          <QueryClientProvider client={queryClient}>
            <TooltipProvider>
              <DeviceAssetsPage />
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      )
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

    expect(host.querySelector("h1")?.textContent).toBe(title)
    expect(assetsService.listDevices).toHaveBeenCalledWith(
      expect.objectContaining({ category, page: 2, page_size: 20, lifecycle_state: "in_stock" }),
      expect.any(AbortSignal),
    )
    const headers = [...host.querySelectorAll("th")].map((cell) => cell.textContent?.trim())
    if (category === "server") {
      expect(headers).toEqual(
        expect.arrayContaining([
          "CPU",
          "内存",
          "硬盘",
          "网卡",
          "管理 IP",
          "状态 / 当前位置",
          "维保状态",
        ]),
      )
      expect(headers).not.toContain("HBA 卡")
      expect(headers).not.toContain("RAID 卡")
      expect(headers).not.toContain("来源验收单 / 入库日期")
      expect(host.textContent).toContain("4 × DDR5 RDIMM")
      expect(host.textContent).toContain("2 × Xeon Gold 6430")
      expect(host.textContent).not.toContain("合计 128 GB")
      expect(host.textContent).not.toContain("32C")
    } else {
      expect(headers).toContain("当前装机配置")
      expect(headers).not.toContain("CPU")
    }
    expect(host.textContent).toContain("勾选设备后可批量发起工单")
    expect(host.textContent).not.toContain(sampleDevice.configuration_name)
  })

  it("shows combined batch hint on category views when user can both plan work orders and link contracts", async () => {
    canMock.mockImplementation(() => true)
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/assets/servers"]}>
          <QueryClientProvider client={queryClient}>
            <TooltipProvider>
              <DeviceAssetsPage />
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      )
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(host.textContent).toContain("勾选设备后可批量发起工单或关联合同")
  })

  it("从设备台账批量关联已有采购合同，无需工单规划权限", async () => {
    canMock.mockImplementation((code) => ["assets:devices:read", "assets:devices:link-contract"].includes(code))
    const items = [sampleDevice, {...sampleDevice, id:"dev-2", lifecycle_state:"pre_mount"}]
    vi.mocked(assetsService.listDevices).mockResolvedValue({code:200000,message:"ok",request_id:"devices",data:{items,page:1,page_size:20,total:2}})
    const contract = {id:"purchase",category:"purchase" as const,number:"CT-42",source_number:"PO-42",warranty:{months:24}}
    const choices=vi.spyOn(procurement,"contractChoices").mockResolvedValue({code:200000,message:"ok",request_id:"contracts",data:{items:[contract],page:1,page_size:10,total:1}})
    const link=vi.spyOn(procurement,"linkDevices").mockResolvedValue({code:200000,message:"ok",request_id:"linked",data:{linked:1,existing:1}})
    try{
      await act(async()=>root.render(<MemoryRouter initialEntries={["/assets/devices"]}><QueryClientProvider client={queryClient}><TooltipProvider><DeviceAssetsPage/></TooltipProvider></QueryClientProvider></MemoryRouter>))
      const rows=()=>host.querySelectorAll<HTMLElement>('[aria-label="勾选该行；按住 Shift 可连续选择"]')
      await vi.waitFor(()=>expect(rows()).toHaveLength(2))
      for(const i of [0,1])await act(async()=>rows()[i].click())
      await act(async()=>host.querySelector<HTMLButtonElement>('button[aria-label$="批量操作"]')!.click())
      const button=(label:string)=>[...document.querySelectorAll("button")].find(b=>b.textContent?.trim()===label)!
      await act(async()=>button("关联已有合同").click())
      await vi.waitFor(()=>expect(document.querySelector('input[name="device-contract"]')).not.toBeNull())
      await act(async()=>document.querySelector<HTMLInputElement>('input[name="device-contract"]')!.click())
      await act(async()=>button("确认关联 2 台").click())
      expect(link).toHaveBeenCalledWith(contract,["dev-1","dev-2"],expect.any(String))
    }finally{choices.mockRestore();link.mockRestore()}
  })

  it("applies server filters and carries selected devices into a bulk work order", async () => {
    const initialPath =
      "/assets/servers?cpu_model_id=model-a&purchase_batch_id=batch-a&room_id=room-a&management_ip=10.41.0.20&warranty_months=36&warranty_end_to=2029-11-23"
    function Fixture() {
      const { pathname, search, state } = useLocation()
      if (pathname !== "/work-orders/new") return <DeviceAssetsPage />
      return <output>{JSON.stringify({ search, state })}</output>
    }
    const otherDevice = {
      ...sampleDevice,
      id: "dev-2",
      asset_code: "DEV-2026-002",
      serial_number: "SN2026002",
    }
    vi.mocked(assetsService.listDevices).mockResolvedValue({
      code: 200000,
      message: "ok",
      request_id: "selected",
      data: { items: [sampleDevice, otherDevice], total: 2, page: 1, page_size: 20 },
    })
    vi.mocked(assetsService.deviceFilterOptions).mockImplementation(async ({ kind }) => {
      const items = kind === "cpu" ? [{ id: "model-a", label: "Xeon Gold 6430" }] : []
      return {
        code: 200000,
        message: "ok",
        request_id: "filter-label",
        data: { items, total: items.length, page: 1, page_size: 20 },
      }
    })
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[initialPath]}>
          <QueryClientProvider client={queryClient}>
            <TooltipProvider>
              <Fixture />
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      )
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))
    expect(assetsService.listDevices).toHaveBeenCalledWith(
      expect.objectContaining({
        category: "server",
        cpu_model_id: "model-a",
        purchase_batch_id: "batch-a",
        room_id: "room-a",
        management_ip: "10.41.0.20",
        warranty_months: "36",
        warranty_end_to: "2029-11-23",
      }),
      expect.any(AbortSignal),
    )
    const more = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.startsWith("更多筛选"),
    )!
    const expiry = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.startsWith("维保到期区间"),
    )!
    await act(async () => expiry.click())
    const future = [...document.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "未来 90 天",
    )!
    const today = new Date()
    await act(async () => future.click())
    expect(assetsService.listDevices).toHaveBeenLastCalledWith(
      expect.objectContaining({
        warranty_end_from: format(today, "yyyy-MM-dd"),
        warranty_end_to: format(addDays(today, 90), "yyyy-MM-dd"),
      }),
      expect.any(AbortSignal),
    )
    await act(async () => more.click())
    const chips = host.querySelector('[aria-label="已应用的筛选条件"]')!
    expect(chips.textContent).toContain("Xeon Gold 6430")
    expect(chips.textContent).toContain("36 个月")
    await act(async () =>
      chips.querySelector<HTMLButtonElement>('[aria-label="清除管理 IP筛选"]')!.click(),
    )
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(vi.mocked(assetsService.listDevices).mock.lastCall?.[0]).not.toHaveProperty(
      "management_ip",
    )
    expect(chips.querySelector('[aria-label="清除维保到期区间筛选"]')).not.toBeNull()

    const selectRows = host.querySelectorAll<HTMLElement>(
      '[aria-label="勾选该行；按住 Shift 可连续选择"]',
    )
    expect(selectRows).toHaveLength(2)
    for (let index = 0; index < selectRows.length; index++) {
      await act(async () =>
        host
          .querySelectorAll<HTMLElement>('[aria-label="勾选该行；按住 Shift 可连续选择"]')
          [index].click(),
      )
    }
    const trigger = host.querySelector<HTMLButtonElement>(bulkTrigger)!
    expect(trigger.textContent).toContain("已选 2 台")
    expect(
      host.querySelector(
        '[data-slot="data-table-pagination"] [data-slot="data-table-selection-controls"]',
      ),
    ).toBeNull()
    await act(async () => trigger.click())
    const actions = [...document.querySelectorAll<HTMLButtonElement>(bulkActionsRegion + " button")]
    expect(actions).toHaveLength(6)
    await act(async () => actions.find((button) => button.textContent?.includes("维保"))!.click())
    const { search, state } = JSON.parse(host.querySelector("output")!.textContent!)
    expect(search).toBe("?task_type=device.warranty")
    expect(
      state.initialTasks[0].payload.items.map((item: { device_id: string }) => item.device_id),
    ).toEqual(["dev-1", "dev-2"])
    expect(state.returnTo).toContain("/assets/servers?")
  })

  it("exposes all server property columns in view options and keeps secondary filters collapsed for primary URL params", async () => {
    vi.mocked(assetsService.listDevices).mockResolvedValue({
      code: 200000,
      message: "ok",
      request_id: "server-props",
      data: {
        items: [
          {
            ...sampleDevice,
            category: "server",
            management_ips: [
              { address: "10.41.0.20", role: "primary_management" },
              { address: "10.41.0.21", role: "backup_management" },
            ],
          },
        ],
        total: 1,
        page: 1,
        page_size: 20,
      },
    })

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/assets/servers?room_id=room-a&purchase_batch_id=batch-a"]}>
          <QueryClientProvider client={queryClient}>
            <TooltipProvider>
              <DeviceAssetsPage />
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      )
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))

    expect(assetsService.listDevices).toHaveBeenCalledWith(
      expect.objectContaining({
        category: "server",
        room_id: "room-a",
        purchase_batch_id: "batch-a",
      }),
      expect.any(AbortSignal),
    )

    // Primary URL filters must not auto-open secondary filters or add a secondary badge count.
    expect(document.querySelector('[data-slot="device-secondary-filters"]')).toBeNull()
    const moreBtn = Array.from(host.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("更多筛选"),
    )!
    expect(moreBtn.textContent?.trim()).toBe("更多筛选")

    // Management IPs show role indicators.
    expect(host.textContent).toContain("10.41.0.20")
    expect(host.textContent).toContain("主")
    expect(host.textContent).toContain("10.41.0.21")
    expect(host.textContent).toContain("备")

    // View options include all 7 server-specific columns and can toggle them.
    const settingsBtn = host.querySelector<HTMLButtonElement>('button[aria-label="表格设置"]')!
    await act(async () => {
      settingsBtn.click()
    })
    for (const label of ["CPU", "内存", "硬盘", "网卡", "HBA 卡", "RAID 卡", "管理 IP"]) {
      expect(document.querySelector(`[aria-label="显示${label}"]`)).not.toBeNull()
    }
    const toggleCpu = document.querySelector<HTMLElement>('[aria-label="显示CPU"]')!
    await act(async () => {
      toggleCpu.click()
    })
    expect([...host.querySelectorAll("th")].map((cell) => cell.textContent?.trim())).not.toContain(
      "CPU",
    )
  })

  it("cascades rack options by room and follows current-location rules when state changes", async () => {
    vi.mocked(assetsService.deviceFilterOptions).mockImplementation(
      async ({ kind, room_id, option_id }) => {
        const choices: Record<string, { id: string; label: string }[]> = {
          room: [
            { id: "room-a", label: "机房甲" },
            { id: "room-b", label: "机房乙" },
          ],
          rack:
            room_id === "room-a"
              ? [{ id: "rack-a", label: "机房甲 / A01" }]
              : [{ id: "rack-b", label: "机房乙 / B01" }],
          warehouse: [{ id: "wh-1", label: "测试库房" }],
        }
        const items = (choices[kind] ?? []).filter(({ id }) => !option_id || option_id === id)
        return {
          code: 200000,
          message: "ok",
          request_id: "location-options",
          data: { items, total: items.length, page: 1, page_size: 20 },
        }
      },
    )
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/assets/servers?room_id=room-a"]}>
          <QueryClientProvider client={queryClient}>
            <TooltipProvider>
              <DeviceAssetsPage />
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      )
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    const button = (label: string) =>
      [...host.querySelectorAll("button")].find((element) => element.textContent?.trim() === label)!
    const option = (label: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (element) => element.textContent?.trim() === label,
      )!

    await act(async () => button("全部机柜").click())
    expect(assetsService.deviceFilterOptions).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "rack", room_id: "room-a", page: 1 }),
      expect.any(AbortSignal),
    )
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(option("机房乙 / B01")).toBeUndefined()
    await act(async () => option("机房甲 / A01").click())
    expect(vi.mocked(assetsService.listDevices).mock.lastCall?.[0]).toMatchObject({
      room_id: "room-a",
      rack_id: "rack-a",
    })
    await act(async () => button("机房：机房甲").click())
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    await act(async () => option("机房乙").click())
    expect(vi.mocked(assetsService.listDevices).mock.lastCall?.[0]?.room_id).toBe("room-b")
    expect(vi.mocked(assetsService.listDevices).mock.lastCall?.[0]).not.toHaveProperty("rack_id")

    await act(async () => button("预上架").click())
    expect(button("全部机房").disabled).toBe(true)
    expect(button("全部机柜").disabled).toBe(true)
    expect(button("全部库房").disabled).toBe(false)
    await act(async () => button("全部库房").click())
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    await act(async () => option("测试库房").click())
    expect(vi.mocked(assetsService.listDevices).mock.lastCall?.[0]).toMatchObject({
      lifecycle_state: "pre_mount",
      warehouse_id: "wh-1",
    })
    await act(async () => button("服役中").click())
    expect(vi.mocked(assetsService.listDevices).mock.lastCall?.[0]).toMatchObject({
      lifecycle_state: "in_service",
      warehouse_id: undefined,
    })
    expect(button("全部库房").disabled).toBe(true)
    const whReasonId = button("全部库房").getAttribute("aria-describedby")!
    expect(whReasonId).toBeTruthy()
    expect(document.getElementById(whReasonId)?.textContent).toBe("服役中设备可按机房或机柜筛选")
    expect(button("全部机柜").disabled).toBe(false)
  })

  it("sanitizes invalid server filter URL params before querying", async () => {
    await act(async () => {
      root.render(
        <MemoryRouter
          initialEntries={[
            "/assets/servers?warranty_state=bad&warranty_months=999&warranty_end_from=2029-05-01&warranty_end_to=2028-01-01",
          ]}
        >
          <QueryClientProvider client={queryClient}>
            <TooltipProvider>
              <DeviceAssetsPage />
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      )
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))

    expect(assetsService.listDevices).toHaveBeenCalledWith(
      expect.objectContaining({
        category: "server",
        warranty_end_from: "2029-05-01",
      }),
      expect.any(AbortSignal),
    )
    const sentParams = vi.mocked(assetsService.listDevices).mock.calls[0]?.[0]
    expect(sentParams).not.toHaveProperty("warranty_state")
    expect(sentParams).not.toHaveProperty("warranty_months")
    expect(sentParams).not.toHaveProperty("warranty_end_to")
    expect(document.querySelector('[data-slot="device-secondary-filters"]')).not.toBeNull()
  })

  it("resets filters on same-route navigation, handles unified empty-state reset, and enforces work-order selection constraints", async () => {
    function Shell() {
      return (
        <>
          <Link to="/assets/servers">重置回服务器首页</Link>
          <DeviceAssetsPage />
        </>
      )
    }

    vi.mocked(assetsService.listDevices).mockResolvedValue({
      code: 200000,
      message: "ok",
      request_id: "empty-or-mixed",
      data: {
        items: [
          {
            ...sampleDevice,
            id: "pre-1",
            asset_code: "SRV-PRE-1",
            lifecycle_state: "pre_mount",
          },
          {
            ...sampleDevice,
            id: "blade-1",
            asset_code: "SRV-BLADE-1",
            lifecycle_state: "in_stock",
            physical_spec: {
              mounting_type: "blade",
              height_u: null,
              rated_power_w: 800,
              spec: { schema_version: 1 },
            },
          },
        ],
        total: 2,
        page: 1,
        page_size: 20,
      },
    })

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/assets/servers?lifecycle_state=in_stock&search=missing"]}>
          <QueryClientProvider client={queryClient}>
            <TooltipProvider>
              <Shell />
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      )
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))

    // Pre-mount row checkbox is disabled; blade in_stock row checkbox is enabled.
    const checkboxes = host.querySelectorAll<HTMLElement>(
      '[aria-label="勾选该行；按住 Shift 可连续选择"]',
    )
    expect(checkboxes).toHaveLength(2)
    expect(checkboxes[0].getAttribute("aria-disabled")).toBe("true")
    expect(checkboxes[1].getAttribute("aria-disabled")).not.toBe("true")

    // Blade server cannot launch mount work order.
    await act(async () => {
      checkboxes[1].click()
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>(bulkTrigger)!.click()
    })
    const mountButton = Array.from(
      document.querySelectorAll<HTMLButtonElement>(bulkActionsRegion + " button"),
    ).find((button) => button.textContent?.includes("设备上架"))!
    expect(mountButton.disabled).toBe(true)

    // Clicking same-route sidebar link clears query params and resets state instead of overwriting URL.
    await act(async () => {
      host.querySelector<HTMLAnchorElement>('a[href="/assets/servers"]')!.click()
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))
    expect(assetsService.listDevices).toHaveBeenLastCalledWith(
      expect.objectContaining({
        category: "server",
        lifecycle_state: undefined,
        search: undefined,
        page: 1,
      }),
      expect.any(AbortSignal),
    )

    // When both search and lifecycle filter yield 0 rows, DataTableEmpty resets ALL filters.
    vi.mocked(assetsService.listDevices).mockResolvedValue({
      code: 200000,
      message: "ok",
      request_id: "zero",
      data: { items: [], total: 0, page: 1, page_size: 20 },
    })
    await act(async () => {
      const inStockBtn = Array.from(host.querySelectorAll("button")).find(
        (btn) => btn.textContent?.trim() === "在库",
      )!
      inStockBtn.click()
    })
    const searchInput = host.querySelector<HTMLInputElement>(
      'input[placeholder="搜索资产编码或序列号"]',
    )!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setter.call(searchInput, "nope")
      searchInput.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))

    const emptyResetBtn = Array.from(host.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("重置所有筛选"),
    )!
    expect(emptyResetBtn).toBeDefined()
    await act(async () => {
      emptyResetBtn.click()
    })
    expect(assetsService.listDevices).toHaveBeenLastCalledWith(
      expect.objectContaining({
        category: "server",
        lifecycle_state: undefined,
        search: undefined,
        page: 1,
      }),
      expect.any(AbortSignal),
    )
  })

  it("validates server filter helpers cleanly", () => {
    expect(
      validServerFilters({
        management_ip: "10.41.0.20",
        warranty_state: "active",
        warranty_months: "0",
        warranty_end_from: "2026-01-01",
        warranty_end_to: "2026-12-31",
      }),
    ).toEqual({
      management_ip: "10.41.0.20",
      warranty_state: "active",
      warranty_months: "0",
      warranty_end_from: "2026-01-01",
      warranty_end_to: "2026-12-31",
    })
    expect(
      validServerFilters({
        management_ip: "10.41",
        warranty_state: "unknown",
        warranty_months: "601",
        warranty_end_from: "2028-01-01",
        warranty_end_to: "2027-01-01",
      }),
    ).toEqual({
      warranty_end_from: "2028-01-01",
    })
    expect(
      countSecondaryServerFilters({
        room_id: "r-1",
        rack_id: "k-1",
        purchase_batch_id: "p-1",
        cpu_model_id: "c-1",
        warranty_months: "0",
      }),
    ).toBe(2)
  })

  it("reconciles stale selected servers on refresh", async () => {
    vi.mocked(assetsService.listDevices).mockResolvedValueOnce({
      code: 200000,
      message: "ok",
      request_id: "initial",
      data: {
        items: [{ ...sampleDevice, id: "srv-1", category: "server", lifecycle_state: "in_stock" }],
        total: 1,
        page: 1,
        page_size: 20,
      },
    })

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/assets/servers"]}>
          <QueryClientProvider client={queryClient}>
            <TooltipProvider>
              <DeviceAssetsPage />
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      )
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))

    const checkbox = host.querySelector<HTMLElement>(
      '[aria-label="勾选该行；按住 Shift 可连续选择"]',
    )!
    await act(async () => {
      checkbox.click()
    })
    expect(host.querySelector(bulkTrigger)).not.toBeNull()

    vi.mocked(assetsService.listDevices).mockResolvedValueOnce({
      code: 200000,
      message: "ok",
      request_id: "refreshed",
      data: {
        items: [{ ...sampleDevice, id: "srv-1", category: "server", lifecycle_state: "pre_mount" }],
        total: 1,
        page: 1,
        page_size: 20,
      },
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="刷新"]')!.click()
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))

    expect(host.querySelector(bulkTrigger)).toBeNull()
  })

  it("guards vendor-management company lookups when companies:read permission is missing and clamps proportional keyboard resizing", async () => {
    canMock.mockImplementation((code) => code !== "vendor-management:companies:read")
    await act(async () => {
      root.render(
        <MemoryRouter
          initialEntries={["/assets/servers?manufacturer_id=mfr-1&supplier_id=sup-1"]}
        >
          <QueryClientProvider client={queryClient}>
            <TooltipProvider>
              <DeviceAssetsPage />
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      )
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))

    expect(companiesService.get).not.toHaveBeenCalled()
    expect(host.querySelector('[aria-label="按制造商筛选"]')).toBeNull()
    expect(host.querySelector('[aria-label="按供应商筛选"]')).toBeNull()

    const more = [...host.querySelectorAll("button")].find((btn) =>
      btn.textContent?.startsWith("更多筛选"),
    )!
    await act(async () => {
      more.click()
    })
    const chips = host.querySelector('[aria-label="已应用的筛选条件"]')!
    expect(chips.textContent).toContain("制造商 · 已选")
    expect(chips.textContent).toContain("供应商 · 已选")
    await act(async () => {
      chips.querySelector<HTMLButtonElement>('[aria-label="清除制造商筛选"]')!.click()
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(
      vi.mocked(assetsService.listDevices).mock.lastCall?.[0]?.manufacturer_id,
    ).toBeUndefined()

    // Keyboard End key clears any prior pointer resizeStart and sets maxSize cleanly.
    const cpuHandle = host.querySelector<HTMLElement>('[data-column-resize-handle="server_cpu"]')!
    const modelHandle = host.querySelector<HTMLElement>('[data-column-resize-handle="model_name"]')!
    await act(async () => {
      modelHandle.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      cpuHandle.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }))
    })
    expect(Number(cpuHandle.getAttribute("aria-valuenow"))).toBe(520)
    expect(Number(modelHandle.getAttribute("aria-valuenow"))).toBe(155)
  })

  it("navigates to category instance detail from category lists and device detail from /assets/devices on row double-click", async () => {
    function RouteProbe() {
      const { pathname, search, state } = useLocation()
      if (/^\/assets\/(servers|devices)\/[^/]+$/.test(pathname)) {
        return <output>{JSON.stringify({ pathname, search, state })}</output>
      }
      return <DeviceAssetsPage />
    }

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/assets/servers?lifecycle_state=in_stock"]}>
          <QueryClientProvider client={queryClient}>
            <TooltipProvider>
              <RouteProbe />
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      )
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))

    const row = host.querySelector<HTMLTableRowElement>('tbody tr[data-row-id="dev-1"]')!
    const modelCell = row.querySelectorAll("td")[2]!

    // Single-clicking a row cell must not navigate away.
    await act(async () => {
      modelCell.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    expect(host.querySelector("output")).toBeNull()

    // Double-clicking an interactive checkbox inside the row must not navigate either.
    const checkbox = row.querySelector<HTMLElement>(
      '[aria-label="勾选该行；按住 Shift 可连续选择"]',
    )!
    await act(async () => {
      checkbox.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
    })
    expect(host.querySelector("output")).toBeNull()

    // Double-clicking a regular row cell on /assets/servers navigates to /assets/servers/:id preserving filters.
    await act(async () => {
      modelCell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
    })
    const serverResult = JSON.parse(host.querySelector("output")!.textContent!)
    expect(serverResult.pathname).toBe("/assets/servers/dev-1")
    expect(serverResult.search).toBe("?lifecycle_state=in_stock")

    // On /assets/devices, double-clicking navigates to /assets/devices/:id with deviceAssetList state.
    await act(async () => {
      root.render(
        <MemoryRouter key="devices-list" initialEntries={["/assets/devices?lifecycle_state=in_stock"]}>
          <QueryClientProvider client={queryClient}>
            <TooltipProvider>
              <RouteProbe />
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      )
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))
    const devicesRow = host.querySelector<HTMLTableRowElement>('tbody tr[data-row-id="dev-1"]')!
    await act(async () => {
      devicesRow.querySelectorAll("td")[2]!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))
    })
    const devicesResult = JSON.parse(host.querySelector("output")!.textContent!)
    expect(devicesResult.pathname).toBe("/assets/devices/dev-1")
    expect(devicesResult.state?.deviceAssetList).toBe("/assets/devices?lifecycle_state=in_stock")
  })

  it("provides onboarding entry buttons and navigable SN links in device ledgers", async () => {
    function RouteProbe() {
      const { pathname } = useLocation()
      if (/^\/(arrival-orders|receipts|assets\/servers\/.+)$/.test(pathname)) {
        return <output>{pathname}</output>
      }
      return <DeviceAssetsPage />
    }

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/assets/servers"]}>
          <QueryClientProvider client={queryClient}>
            <TooltipProvider>
              <RouteProbe />
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      )
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))

    const orderBtn = Array.from(host.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "采购入库",
    )
    const receiptBtn = Array.from(host.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "到货验收",
    )
    expect(orderBtn).toBeDefined()
    expect(receiptBtn).toBeDefined()

    const snLink = Array.from(host.querySelectorAll("a")).find(
      (a) => a.textContent?.trim() === sampleDevice.serial_number,
    )
    expect(snLink).toBeDefined()
    await act(async () => {
      snLink!.click()
    })
    expect(host.querySelector("output")?.textContent).toBe("/assets/servers/dev-1")

    // Empty category view also shows onboarding actions inside the empty state.
    vi.mocked(assetsService.listDevices).mockResolvedValueOnce({
      code: 200000,
      message: "ok",
      request_id: "empty-storage",
      data: { items: [], total: 0, page: 1, page_size: 20 },
    })
    await act(async () => {
      root.render(
        <MemoryRouter key="empty-storage" initialEntries={["/assets/storage"]}>
          <QueryClientProvider client={queryClient}>
            <TooltipProvider>
              <RouteProbe />
            </TooltipProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      )
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))

    const allOrderBtns = Array.from(host.querySelectorAll("button")).filter(
      (btn) => btn.textContent?.trim() === "采购入库",
    )
    expect(allOrderBtns.length).toBeGreaterThanOrEqual(2)
  })
})
