// @vitest-environment happy-dom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { SupplyModelsPanel } from "./supply-models-panel"
import { notify } from "@/lib/notify"
import { deviceModelsService, type CatalogModelDTO } from "@/services/receiving-models"
import { supplyModelsService, type SupplyView } from "@/services/supply-models"
import { companiesService, type CompanyDTO } from "@/services/vendor-management"

vi.mock("@/hooks/use-debounced-value", () => ({
  useDebouncedValue: <T,>(value: T) => value,
}))

vi.mock("@/lib/notify", () => ({
  notify: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}))

vi.mock("@/services/supply-models", async () => {
  const actual = await vi.importActual<typeof import("@/services/supply-models")>(
    "@/services/supply-models",
  )
  return {
    ...actual,
    supplyModelsService: {
      list: vi.fn(),
      add: vi.fn(),
      update: vi.fn(),
    },
  }
})

vi.mock("@/services/vendor-management", async () => {
  const actual = await vi.importActual<typeof import("@/services/vendor-management")>(
    "@/services/vendor-management",
  )
  return {
    ...actual,
    companiesService: {
      ...actual.companiesService,
      list: vi.fn(),
    },
  }
})

vi.mock("@/services/receiving-models", async () => {
  const actual = await vi.importActual<typeof import("@/services/receiving-models")>(
    "@/services/receiving-models",
  )
  return {
    ...actual,
    deviceModelsService: {
      ...actual.deviceModelsService,
      list: vi.fn(),
    },
  }
})

function makeSupplyView(overrides: Partial<SupplyView> = {}): SupplyView {
  return {
    id: "rel-1",
    supplier_id: "sup-1",
    device_model_id: "mod-1",
    status: 1,
    version: 3,
    note: "",
    supplier_name: "华东直供科技有限公司",
    supplier_type: 2,
    supplier_status: 1,
    device_model_name: "Sar1000",
    device_model_number: "SAR-1000",
    device_model_status: 1,
    ...overrides,
  }
}

function makeCompany(overrides: Partial<CompanyDTO> = {}): CompanyDTO {
  return {
    id: "sup-1",
    name: "华东直供科技有限公司",
    short_name: "华东直供",
    type: 2,
    status: 1,
    version: 1,
    created_at: "2026-11-19T00:00:00Z",
    updated_at: "2026-11-19T00:00:00Z",
    ...overrides,
  }
}

function makeDeviceModel(overrides: Partial<CatalogModelDTO> = {}): CatalogModelDTO {
  return {
    id: "mod-1",
    name: "Sar1000",
    model_name: "SAR-1000",
    part_no: "PN-SAR-1000",
    manufacturer_id: "mfr-1",
    category: "server",
    status: 1,
    version: 1,
    description: "",
    created_at: "2026-11-19T00:00:00Z",
    updated_at: "2026-11-19T00:00:00Z",
    ...overrides,
  }
}

async function flush() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

function findButton(root: ParentNode, text: string) {
  return Array.from(root.querySelectorAll("button")).find((el) =>
    el.textContent?.replace(/\s+/g, " ").includes(text),
  )
}

function findExactButton(root: ParentNode, text: string) {
  return Array.from(root.querySelectorAll("button")).find(
    (el) => el.textContent?.replace(/\s+/g, " ").trim() === text,
  )
}

function renderPanel(ui: React.ReactNode) {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const root = createRoot(container)
  act(() => {
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>
      </MemoryRouter>,
    )
  })
  return {
    container,
    unmount: () => {
      act(() => {
        root.unmount()
      })
      container.remove()
      queryClient.clear()
    },
  }
}

describe("SupplyModelsPanel", () => {
  let cleanups: Array<() => void> = []

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    for (const cleanup of cleanups) cleanup()
    cleanups = []
    document.body.innerHTML = ""
  })

  it("renders empty states and supports status filtering + reset filters", async () => {
    vi.mocked(supplyModelsService.list).mockResolvedValue({
      code: 200000,
      message: "ok",
      data: { items: [], total: 0, page: 1, page_size: 20 },
    } as never)

    const { container, unmount } = renderPanel(
      <SupplyModelsPanel side="model" id="mod-1" canWrite canAdd />,
    )
    cleanups.push(unmount)
    await flush()

    expect(container.textContent).toContain("暂未关联可供货供应商")

    const enabledFilter = findButton(container, "启用中")!
    await act(async () => {
      enabledFilter.click()
    })
    await flush()

    expect(vi.mocked(supplyModelsService.list)).toHaveBeenLastCalledWith(
      "model",
      "mod-1",
      { page: 1, page_size: 20, search: "", status: 1 },
      expect.any(AbortSignal),
    )
    expect(container.textContent).toContain("未找到符合条件的供货关系")

    const resetBtn = findButton(container, "重置筛选条件")!
    await act(async () => {
      resetBtn.click()
    })
    await flush()

    expect(vi.mocked(supplyModelsService.list)).toHaveBeenLastCalledWith(
      "model",
      "mod-1",
      { page: 1, page_size: 20, search: "", status: undefined },
      expect.any(AbortSignal),
    )
    expect(container.textContent).toContain("暂未关联可供货供应商")
  })

  it("renders status badges, unavailable warnings, and supplier-side model links", async () => {
    vi.mocked(supplyModelsService.list).mockResolvedValue({
      code: 200000,
      message: "ok",
      data: {
        items: [
          makeSupplyView({
            id: "rel-active",
            status: 1,
            note: "月结30天",
          }),
          makeSupplyView({
            id: "rel-disabled",
            status: 2,
            supplier_status: 2,
            device_model_status: 2,
            note: "",
          }),
        ],
        total: 2,
        page: 1,
        page_size: 20,
      },
    } as never)

    const modelHost = renderPanel(<SupplyModelsPanel side="model" id="mod-1" canWrite canAdd />)
    cleanups.push(modelHost.unmount)
    await flush()

    expect(modelHost.container.textContent).toContain("华东直供科技有限公司")
    expect(modelHost.container.textContent).toContain("供货启用")
    expect(modelHost.container.textContent).toContain("月结30天")
    expect(modelHost.container.textContent).toContain("关系已停用")
    expect(modelHost.container.textContent).toContain("供应商已停用")

    const restoreBtns = Array.from(modelHost.container.querySelectorAll("button")).filter((b) =>
      b.textContent?.includes("恢复启用"),
    )
    expect(restoreBtns).toHaveLength(1)
    expect(restoreBtns[0].disabled).toBe(true)

    const supplierHost = renderPanel(
      <SupplyModelsPanel side="supplier" id="sup-1" canWrite={false} canAdd={false} />,
    )
    cleanups.push(supplierHost.unmount)
    await flush()

    const link = supplierHost.container.querySelector("a[href='/model-management/device-models/mod-1']")
    expect(link).not.toBeNull()
    expect(link?.textContent).toContain("Sar1000")
    expect(supplierHost.container.textContent).toContain("SAR-1000")
    expect(supplierHost.container.textContent).toContain("设备型号已停用")
  })

  it("supports multi-select add dialog with selected chips and direct one-click restore", async () => {
    const activeRel = makeSupplyView({ id: "rel-1", supplier_id: "sup-1", status: 1 })
    const disabledRel = makeSupplyView({
      id: "rel-2",
      supplier_id: "sup-2",
      supplier_name: "北方渠道公司",
      status: 2,
      version: 5,
    })

    vi.mocked(supplyModelsService.list).mockImplementation(async (_side, _id, params) => {
      if (params.counterpart_ids) {
        return {
          code: 200000,
          message: "ok",
          data: { items: [activeRel, disabledRel], total: 2, page: 1, page_size: 20 },
        } as never
      }
      return {
        code: 200000,
        message: "ok",
        data: { items: [activeRel, disabledRel], total: 2, page: 1, page_size: 20 },
      } as never
    })
    vi.mocked(companiesService.list).mockResolvedValue({
      code: 200000,
      message: "ok",
      data: {
        items: [
          makeCompany({ id: "sup-1", name: "华东直供科技有限公司", short_name: "华东直供", type: 2 }),
          makeCompany({ id: "sup-2", name: "北方渠道公司", short_name: "北方渠道", type: 3 }),
          makeCompany({ id: "sup-3", name: "新增核心分销商", short_name: "核心分销", type: 2 }),
        ],
        total: 3,
        page: 1,
        page_size: 20,
      },
    } as never)
    vi.mocked(supplyModelsService.update).mockResolvedValue({
      code: 200000,
      message: "ok",
      data: { ...disabledRel, status: 1, version: 6 },
    } as never)
    vi.mocked(supplyModelsService.add).mockResolvedValue({
      code: 200000,
      message: "ok",
      data: [],
    } as never)

    const { container, unmount } = renderPanel(
      <SupplyModelsPanel side="model" id="mod-1" canWrite canAdd />,
    )
    cleanups.push(unmount)
    await flush()

    const addTrigger = findButton(container, "添加供应商")!
    await act(async () => {
      addTrigger.click()
    })
    await flush()

    const dialog = document.body.querySelector("[role='dialog']")!
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain("已关联")
    expect(dialog.textContent).toContain("已停用")
    expect(dialog.textContent).toContain("简称：核心分销")

    // One-click restore disabled relation inside the add dialog
    const restoreInDialog = findButton(dialog, "恢复启用")!
    await act(async () => {
      restoreInDialog.click()
    })
    await flush()

    expect(vi.mocked(supplyModelsService.update)).toHaveBeenCalledWith(
      "model",
      "mod-1",
      disabledRel,
      { status: 1 },
    )
    expect(notify.success).toHaveBeenCalledWith("供货关系已恢复启用")

    // Select candidate sup-3 via checkbox
    const checkboxes = dialog.querySelectorAll("[role='checkbox']")
    expect(checkboxes.length).toBe(3)
    await act(async () => {
      ;(checkboxes[2] as HTMLElement).click()
    })
    await flush()

    expect(dialog.textContent).toContain("待添加 1/100")
    expect(dialog.textContent).toContain("新增核心分销商")

    const confirmBtn = findButton(dialog, "确认添加（1）")!
    await act(async () => {
      confirmBtn.click()
    })
    await flush()

    expect(vi.mocked(supplyModelsService.add)).toHaveBeenCalledWith(
      "model",
      "mod-1",
      ["sup-3"],
      expect.any(String),
    )
    expect(notify.success).toHaveBeenCalledWith("已添加 1 个可供货供应商")
  })

  it("edits note in popover and toggles status", async () => {
    const row = makeSupplyView({ id: "rel-1", status: 1, version: 4, note: "旧备注" })
    vi.mocked(supplyModelsService.list).mockResolvedValue({
      code: 200000,
      message: "ok",
      data: { items: [row], total: 1, page: 1, page_size: 20 },
    } as never)
    vi.mocked(supplyModelsService.update).mockResolvedValue({
      code: 200000,
      message: "ok",
      data: { ...row, note: "新账期说明", version: 5 },
    } as never)
    vi.mocked(deviceModelsService.list).mockResolvedValue({
      code: 200000,
      message: "ok",
      data: { items: [makeDeviceModel()], total: 1, page: 1, page_size: 20 },
    } as never)

    const { container, unmount } = renderPanel(
      <SupplyModelsPanel side="model" id="mod-1" canWrite canAdd={false} />,
    )
    cleanups.push(unmount)
    await flush()

    const noteBtn = findButton(container, "编辑备注")!
    await act(async () => {
      noteBtn.click()
    })
    await flush()

    const textarea = document.body.querySelector("textarea#supply-note-rel-1") as HTMLTextAreaElement
    expect(textarea).not.toBeNull()
    expect(textarea.value).toBe("旧备注")

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!
      setter.call(textarea, "新账期说明")
      textarea.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await flush()

    const saveBtn = findButton(document.body, "保存备注")!
    await act(async () => {
      saveBtn.click()
    })
    await flush()

    expect(vi.mocked(supplyModelsService.update)).toHaveBeenCalledWith(
      "model",
      "mod-1",
      row,
      { note: "新账期说明" },
    )

    const disableBtn = findExactButton(container, "停用")!
    await act(async () => {
      disableBtn.click()
    })
    await flush()

    expect(vi.mocked(supplyModelsService.update)).toHaveBeenCalledWith(
      "model",
      "mod-1",
      row,
      { status: 2 },
    )
  })
})
