// @vitest-environment happy-dom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { act, useState } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import {
  ComponentRevisionPicker,
  type ComponentRevisionPickerOption,
} from "./component-revision-picker"
import { receivingMetadataService } from "@/services/receiving-metadata"
import { componentModelsService, type CatalogModelDTO } from "@/services/receiving-models"

vi.mock("@/services/receiving-models", async () => {
  const actual = await vi.importActual<typeof import("@/services/receiving-models")>(
    "@/services/receiving-models",
  )
  return {
    ...actual,
    componentModelsService: {
      ...actual.componentModelsService,
      list: vi.fn(),
    },
  }
})

vi.mock("@/services/receiving-metadata", async () => {
  const actual = await vi.importActual<typeof import("@/services/receiving-metadata")>(
    "@/services/receiving-metadata",
  )
  return {
    ...actual,
    receivingMetadataService: {
      ...actual.receivingMetadataService,
      get: vi.fn(),
    },
  }
})

vi.mock("@/hooks/use-debounced-value", () => ({
  useDebouncedValue: <T,>(value: T) => value,
}))

function makeComponentModel(
  id: string,
  revId: string,
  name: string,
  partNo: string,
  kind: string,
  revisionNo = 1,
): CatalogModelDTO {
  return {
    id,
    version: 1,
    created_at: "2026-11-18T00:00:00Z",
    updated_at: "2026-11-18T00:00:00Z",
    manufacturer_id: "mfr-1",
    name,
    part_no: partNo,
    kind,
    status: 1,
    description: "",
    latest_published_revision: {
      id: revId,
      version: 1,
      created_at: "2026-11-18T00:00:00Z",
      updated_at: "2026-11-18T00:00:00Z",
      model_id: id,
      revision_no: revisionNo,
      state: "published",
      spec: { schema_version: 1 },
      published_at: "2026-11-18T00:00:00Z",
      published_by: "user-1",
    },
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

describe("ComponentRevisionPicker", () => {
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
    vi.mocked(receivingMetadataService.get).mockResolvedValue({
      code: 200000,
      message: "ok",
      request_id: "req-meta",
      data: {
        component_kinds: ["cpu", "memory", "disk"],
        device_categories: ["server"],
        spec_schemas: { device: { schema_version: 1, fields: [] } },
        limits: { max_component_expand: 512, max_receipt_components: 4096 },
        capabilities: {},
        accepted_image_types: ["image/png"],
        states: {},
      },
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    document.body.innerHTML = ""
  })

  it("filters by category and search, paginates, disables existing items, and selects candidate", async () => {
    const cpu = makeComponentModel("cm-1", "cr-1", "Intel Xeon Gold 6430", "CPU-6430", "cpu")
    const mem1 = makeComponentModel("cm-2", "cr-2", "三星 64GB DDR5", "M321R8GA0BB0", "memory")
    const mem2 = makeComponentModel("cm-3", "cr-3", "海力士 128GB DDR5", "HMCG94AGBRA", "memory", 2)

    vi.mocked(componentModelsService.list).mockImplementation(async (params) => {
      if (params?.kind === "memory" && params?.search === "海力士") {
        return {
          code: 200000,
          message: "ok",
          request_id: "req-mem-search",
          data: { items: [mem2], total: 1, page: 1, page_size: 2 },
        }
      }
      if (params?.kind === "memory") {
        return {
          code: 200000,
          message: "ok",
          request_id: "req-mem",
          data: { items: [mem1, mem2], total: 2, page: 1, page_size: 2 },
        }
      }
      if (params?.page === 2) {
        return {
          code: 200000,
          message: "ok",
          request_id: "req-p2",
          data: { items: [mem2], total: 3, page: 2, page_size: 2 },
        }
      }
      return {
        code: 200000,
        message: "ok",
        request_id: "req-p1",
        data: { items: [cpu, mem1], total: 3, page: 1, page_size: 2 },
      }
    })

    const onChange = vi.fn()

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ComponentRevisionPicker
            value={null}
            pageSize={2}
            disabledRevisionIds={new Set(["cr-2"])}
            onChange={onChange}
          />
        </QueryClientProvider>,
      )
    })

    const trigger = host.querySelector("button") as HTMLButtonElement
    expect(trigger.textContent).toContain("选择已发布的组件版本")

    await act(async () => {
      trigger.click()
    })
    await flush()

    expect(componentModelsService.list).toHaveBeenCalledWith(
      { selectable: true, kind: undefined, search: undefined, page: 1, page_size: 2 },
      expect.any(AbortSignal),
    )
    expect(document.body.textContent).toContain("Intel Xeon Gold 6430")
    expect(document.body.textContent).toContain("已兼容")
    expect(document.body.textContent).toContain("已加载 2 / 3")

    // Filter by category: 内存 (Memory)
    const memBtn = Array.from(document.body.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("内存"),
    ) as HTMLButtonElement
    expect(memBtn).toBeDefined()

    await act(async () => {
      memBtn.click()
    })
    await flush()

    expect(componentModelsService.list).toHaveBeenLastCalledWith(
      { selectable: true, kind: "memory", search: undefined, page: 1, page_size: 2 },
      expect.any(AbortSignal),
    )

    // Clicking disabled already-compatible item should not trigger onChange
    const disabledItem = Array.from(document.body.querySelectorAll('[data-slot="command-item"]')).find((el) =>
      el.textContent?.includes("三星 64GB DDR5"),
    ) as HTMLElement
    expect(disabledItem).toBeDefined()
    await act(async () => {
      disabledItem.click()
    })
    expect(onChange).not.toHaveBeenCalled()

    // Search within selected category
    const searchInput = document.body.querySelector('[data-slot="command-input"]') as HTMLInputElement
    await act(async () => {
      setInputValue(searchInput, "海力士")
    })
    await flush()

    expect(componentModelsService.list).toHaveBeenLastCalledWith(
      { selectable: true, kind: "memory", search: "海力士", page: 1, page_size: 2 },
      expect.any(AbortSignal),
    )

    const option = Array.from(document.body.querySelectorAll('[data-slot="command-item"]')).find((el) =>
      el.textContent?.includes("海力士 128GB DDR5"),
    ) as HTMLElement
    expect(option).toBeDefined()

    await act(async () => {
      option.click()
    })

    expect(onChange).toHaveBeenCalledWith(
      "cr-3",
      expect.objectContaining({
        revisionId: "cr-3",
        partNo: "HMCG94AGBRA",
        kind: "memory",
        revisionNo: 2,
      }),
    )
  })

  it("supports local options mode and keeps a single DOM child in space-y parent", async () => {
    const localOptions: ComponentRevisionPickerOption[] = [
      {
        revisionId: "cr-cpu",
        modelId: "cm-cpu",
        name: "AMD EPYC 9654",
        partNo: "EPYC-9654",
        kind: "cpu",
        revisionNo: 1,
        label: "AMD EPYC 9654 (EPYC-9654) · v1",
      },
      {
        revisionId: "cr-disk",
        modelId: "cm-disk",
        name: "Intel P5520 3.84TB",
        partNo: "SSDPF2KX038T1",
        kind: "disk",
        revisionNo: 1,
        label: "Intel P5520 3.84TB (SSDPF2KX038T1) · v1",
      },
    ]

    const onChange = vi.fn()

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <div className="space-y-1.5" data-testid="field">
            <label htmlFor="part-picker">组件版本</label>
            <ComponentRevisionPicker
              id="part-picker"
              value={null}
              options={localOptions}
              onChange={onChange}
            />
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
    expect(componentModelsService.list).not.toHaveBeenCalled()

    const diskBtn = Array.from(document.body.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("硬盘"),
    ) as HTMLButtonElement
    await act(async () => {
      diskBtn.click()
    })

    expect(document.body.textContent).not.toContain("AMD EPYC 9654")
    expect(document.body.textContent).toContain("Intel P5520 3.84TB")

    const diskItem = Array.from(document.body.querySelectorAll('[data-slot="command-item"]')).find((el) =>
      el.textContent?.includes("Intel P5520 3.84TB"),
    ) as HTMLElement
    await act(async () => {
      diskItem.click()
    })

    expect(onChange).toHaveBeenCalledWith("cr-disk", localOptions[1])
  })

  it("shows permission error message on 403", async () => {
    vi.mocked(componentModelsService.list).mockRejectedValue({
      isAxiosError: true,
      response: { status: 403, data: { message: "forbidden" } },
    })

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ComponentRevisionPicker value={null} onChange={vi.fn()} />
        </QueryClientProvider>,
      )
    })

    const trigger = host.querySelector("button") as HTMLButtonElement
    await act(async () => {
      trigger.click()
    })
    await flush()

    expect(document.body.textContent).toContain("当前角色无权读取组件列表")
  })

  it("supports multi-selection across categories without closing popover until done", async () => {
    const cpu = makeComponentModel("cm-1", "cr-1", "Intel Xeon 6430", "CPU-6430", "cpu")
    const mem = makeComponentModel("cm-2", "cr-2", "三星 64GB DDR5", "M321R8GA0BB0", "memory")

    vi.mocked(componentModelsService.list).mockImplementation(async (params) => {
      if (params?.kind === "memory") {
        return {
          code: 200000,
          message: "ok",
          request_id: "req-mem",
          data: { items: [mem], total: 1, page: 1, page_size: 20 },
        }
      }
      return {
        code: 200000,
        message: "ok",
        request_id: "req-all",
        data: { items: [cpu, mem], total: 2, page: 1, page_size: 20 },
      }
    })

    const onChangeSpy = vi.fn()

    function MultiHarness() {
      const [ids, setIds] = useState<string[]>([])
      return (
        <ComponentRevisionPicker
          multiple
          value={ids}
          onChange={(nextIds, nextOpts) => {
            setIds(nextIds)
            onChangeSpy(nextIds, nextOpts)
          }}
        />
      )
    }

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MultiHarness />
        </QueryClientProvider>,
      )
    })

    const trigger = host.querySelector("button") as HTMLButtonElement
    expect(trigger.textContent).toContain("选择已发布的组件版本（可多选）")

    await act(async () => {
      trigger.click()
    })
    await flush()

    const cpuItem = Array.from(document.body.querySelectorAll('[data-slot="command-item"]')).find((el) =>
      el.textContent?.includes("Intel Xeon 6430"),
    ) as HTMLElement
    await act(async () => {
      cpuItem.click()
    })

    expect(onChangeSpy).toHaveBeenLastCalledWith(["cr-1"], [expect.objectContaining({ revisionId: "cr-1" })])
    expect(document.body.textContent).toContain("已选 1 项")

    const memBtn = Array.from(document.body.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("内存"),
    ) as HTMLButtonElement
    await act(async () => {
      memBtn.click()
    })
    await flush()

    const memItem = Array.from(document.body.querySelectorAll('[data-slot="command-item"]')).find((el) =>
      el.textContent?.includes("三星 64GB DDR5"),
    ) as HTMLElement
    await act(async () => {
      memItem.click()
    })

    expect(onChangeSpy).toHaveBeenLastCalledWith(
      ["cr-1", "cr-2"],
      [
        expect.objectContaining({ revisionId: "cr-1" }),
        expect.objectContaining({ revisionId: "cr-2" }),
      ],
    )
    expect(trigger.textContent).toContain("已选择 2 个组件版本")
    expect(document.body.textContent).toContain("已选 2 项")

    // Toggle off cr-2
    await act(async () => {
      memItem.click()
    })
    expect(onChangeSpy).toHaveBeenLastCalledWith(["cr-1"], [expect.objectContaining({ revisionId: "cr-1" })])

    // Click 完成 to close
    const doneBtn = Array.from(document.body.querySelectorAll("button")).find((btn) =>
      btn.textContent?.trim() === "完成",
    ) as HTMLButtonElement
    await act(async () => {
      doneBtn.click()
    })
    await flush()

    expect(document.body.querySelector('[data-slot="command-input"]')).toBeNull()

    // Clear all via trigger clear button
    const clearBtn = host.querySelector('button[aria-label="清除选择"]') as HTMLButtonElement
    await act(async () => {
      clearBtn.click()
    })
    expect(onChangeSpy).toHaveBeenLastCalledWith([], [])
  })
})
