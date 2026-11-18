// @vitest-environment happy-dom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { act } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { CompanyPicker, ManufacturerPicker, SupplierPicker } from "./company-picker"
import { companiesService, type CompanyDTO } from "@/services/vendor-management"

vi.mock("@/services/vendor-management", () => ({
  companiesService: {
    list: vi.fn(),
    get: vi.fn(),
  },
}))

vi.mock("@/hooks/use-debounced-value", () => ({
  useDebouncedValue: <T,>(value: T) => value,
}))

function makeCompany(id: string, name: string, type: 1 | 2 | 3 = 1, status = 1): CompanyDTO {
  return {
    id,
    name,
    type,
    status,
    version: 1,
    created_at: "2026-11-18T00:00:00Z",
    updated_at: "2026-11-18T00:00:00Z",
  }
}

function setInputValue(el: HTMLInputElement, val: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
  setter?.call(el, val)
  el.dispatchEvent(new Event("input", { bubbles: true }))
  el.dispatchEvent(new Event("change", { bubbles: true }))
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe("CompanyPicker", () => {
  let queryClient: QueryClient
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeAll(() => {
    if (!globalThis.ResizeObserver) {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    }
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = () => {}
    }
  })

  beforeEach(() => {
    vi.clearAllMocks()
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

  it("filters by role type, searches by name, and loads more pages", async () => {
    const page1Items = [makeCompany("m-1", "戴尔科技", 1), makeCompany("m-2", "联想集团", 3)]
    const page2Items = [makeCompany("m-3", "浪潮信息", 1)]

    vi.mocked(companiesService.list).mockImplementation(async (params) => {
      if (params?.search === "浪潮") {
        return {
          code: 200000,
          message: "ok",
          request_id: "req-search",
          data: { items: page2Items, total: 1, page: 1, page_size: 20 },
        }
      }
      if (params?.page === 2) {
        return {
          code: 200000,
          message: "ok",
          request_id: "req-p2",
          data: { items: page2Items, total: 3, page: 2, page_size: 2 },
        }
      }
      return {
        code: 200000,
        message: "ok",
        request_id: "req-p1",
        data: { items: page1Items, total: 3, page: 1, page_size: 2 },
      }
    })

    const onChange = vi.fn()

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ManufacturerPicker value={null} status={1} pageSize={2} onChange={onChange} />
        </QueryClientProvider>,
      )
    })

    const trigger = host.querySelector("button") as HTMLButtonElement
    expect(trigger.textContent).toContain("请选择制造商")

    await act(async () => {
      trigger.click()
    })
    await flush()

    expect(companiesService.list).toHaveBeenCalledWith(
      { type: 1, status: 1, search: undefined, page: 1, page_size: 2 },
      expect.any(AbortSignal),
    )
    expect(document.body.textContent).toContain("戴尔科技")
    expect(document.body.textContent).toContain("联想集团")
    expect(document.body.textContent).toContain("已加载 2 / 3")

    const loadMoreBtn = Array.from(document.body.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("加载更多"),
    ) as HTMLButtonElement
    expect(loadMoreBtn).toBeDefined()

    await act(async () => {
      loadMoreBtn.click()
    })
    await flush()

    expect(companiesService.list).toHaveBeenCalledWith(
      { type: 1, status: 1, search: undefined, page: 2, page_size: 2 },
      expect.any(AbortSignal),
    )
    expect(document.body.textContent).toContain("浪潮信息")
    expect(document.body.textContent).toContain("已加载 3 / 3")

    const searchInput = document.body.querySelector('[data-slot="command-input"]') as HTMLInputElement
    await act(async () => {
      setInputValue(searchInput, "浪潮")
    })
    await flush()

    expect(companiesService.list).toHaveBeenLastCalledWith(
      { type: 1, status: 1, search: "浪潮", page: 1, page_size: 2 },
      expect.any(AbortSignal),
    )

    const option = Array.from(document.body.querySelectorAll('[data-slot="command-item"]')).find((el) =>
      el.textContent?.includes("浪潮信息"),
    ) as HTMLElement
    expect(option).toBeDefined()

    await act(async () => {
      option.click()
    })

    expect(onChange).toHaveBeenCalledWith("m-3", page2Items[0])
  })

  it("resolves label by id for pre-selected value and supports filter clear mode", async () => {
    const supplier = makeCompany("s-99", "神州数码（停用）", 2, 2)
    vi.mocked(companiesService.get).mockResolvedValue({
      code: 200000,
      message: "ok",
      request_id: "req-get",
      data: supplier,
    })
    vi.mocked(companiesService.list).mockResolvedValue({
      code: 200000,
      message: "ok",
      request_id: "req-list",
      data: { items: [], total: 0, page: 1, page_size: 20 },
    })

    const onChange = vi.fn()

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <SupplierPicker
            value="s-99"
            emptyOptionLabel="全部供应商"
            onChange={onChange}
          />
        </QueryClientProvider>,
      )
    })
    await flush()

    expect(companiesService.get).toHaveBeenCalledWith("s-99", expect.any(AbortSignal))
    expect(host.textContent).toContain("神州数码（停用）")

    const clearBtn = host.querySelector('button[aria-label="清除选择"]') as HTMLButtonElement
    expect(clearBtn).not.toBeNull()

    await act(async () => {
      clearBtn.click()
    })
    expect(onChange).toHaveBeenCalledWith(null)

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <SupplierPicker
            value={null}
            emptyOptionLabel="全部供应商"
            onChange={onChange}
          />
        </QueryClientProvider>,
      )
    })

    expect(host.textContent).toContain("全部供应商")
    expect(host.querySelector('button[aria-label="清除选择"]')).toBeNull()
  })

  it("shows permission error message on 403", async () => {
    vi.mocked(companiesService.list).mockRejectedValue({
      isAxiosError: true,
      response: { status: 403, data: { message: "forbidden" } },
    })

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <CompanyPicker role="supplier" value={null} onChange={vi.fn()} />
        </QueryClientProvider>,
      )
    })

    const trigger = host.querySelector("button") as HTMLButtonElement
    await act(async () => {
      trigger.click()
    })
    await flush()

    expect(document.body.textContent).toContain("当前角色无权读取企业列表")
  })

  it("keeps a single DOM child in parent container when popover opens", async () => {
    vi.mocked(companiesService.list).mockResolvedValue({
      code: 200000,
      message: "ok",
      request_id: "req-single-child",
      data: { items: [], total: 0, page: 1, page_size: 20 },
    })

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <div className="space-y-1.5" data-testid="field">
            <label htmlFor="mfr-field">制造商</label>
            <ManufacturerPicker id="mfr-field" value={null} onChange={vi.fn()} />
          </div>
        </QueryClientProvider>,
      )
    })

    const field = host.querySelector('[data-testid="field"]') as HTMLDivElement
    expect(field.children).toHaveLength(2)
    const pickerRoot = field.lastElementChild

    const trigger = host.querySelector("button") as HTMLButtonElement
    await act(async () => {
      trigger.click()
    })
    await flush()

    expect(field.children).toHaveLength(2)
    expect(field.lastElementChild).toBe(pickerRoot)
  })
})
