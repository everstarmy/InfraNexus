// @vitest-environment happy-dom
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "@/components/ui/tooltip"
import { assetsService, type AssetDeviceDTO } from "@/services/assets"
import { warehousesService } from "@/services/locations"
import DeviceAssetsPage from "./devices"

vi.mock("@/services/assets", () => ({
  assetsService: {
    listDevices: vi.fn(),
    getDeviceHistory: vi.fn(),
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

vi.mock("@/stores/auth-context", () => ({
  useAuth: () => ({
    user: { id: "u-1", is_admin: true, roles: [{ code: "admin", status: 1 }] },
    can: () => true,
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
        <MemoryRouter initialEntries={["/assets/devices?lifecycle_state=in_stock&receipt_number=RC-2026"]}>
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
})
