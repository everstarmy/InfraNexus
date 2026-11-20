// @vitest-environment happy-dom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import {
  DeviceModelBomAccordion,
  DeviceModelBomOverview,
  buildBomSummary,
} from "./device-model-bom"
import { publishedOptionToPickerOption } from "@/components/receiving/component-revision-picker"
import type {
  CatalogModelDTO,
  ModelStandardComponentInput,
  PublishedRevisionOption,
} from "@/services/receiving-models"
import type { AssetSpec } from "@/services/receiving-metadata"

function makePublishedOption(
  revId: string,
  modelId: string,
  manufacturerId: string,
  name: string,
  partNo: string,
  kind: string,
  spec: AssetSpec,
  status = 1,
): PublishedRevisionOption {
  const model: CatalogModelDTO = {
    id: modelId,
    version: 1,
    created_at: "2026-11-19T00:00:00Z",
    updated_at: "2026-11-19T00:00:00Z",
    manufacturer_id: manufacturerId,
    name,
    part_no: partNo,
    kind,
    status,
    description: "",
  }
  return {
    model,
    revision: {
      id: revId,
      version: 1,
      created_at: "2026-11-19T00:00:00Z",
      updated_at: "2026-11-19T00:00:00Z",
      model_id: modelId,
      revision_no: 1,
      state: "published",
      spec,
      published_at: "2026-11-19T00:00:00Z",
      published_by: "user-1",
    },
    label: `${name} (${partNo}) · v1`,
  }
}

describe("DeviceModelBom", () => {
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
  })

  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it("summarizes component models, aggregate capacity, and renders read-only BOM spec sheet", async () => {
    const cpuOpt = makePublishedOption(
      "rev-cpu",
      "mod-cpu",
      "mfr-intel",
      "测试-CPU 64核",
      "TEST-CPU-64C",
      "cpu",
      { schema_version: 1, cores: 64, threads: 128 },
    )
    const memOpt = makePublishedOption(
      "rev-mem",
      "mod-mem",
      "mfr-samsung",
      "测试-内存 DDR5 128GB",
      "TEST-MEM-DDR5-128G",
      "memory",
      {
        schema_version: 1,
        memory_generation: "DDR5",
        capacity_bytes: 128 * 1024 ** 3,
        speed_mt_s: 4800,
      },
      2,
    )

    const optionMap = new Map([
      ["rev-cpu", cpuOpt],
      ["rev-mem", memOpt],
    ])
    const companyMap = new Map([
      ["mfr-intel", "Intel"],
      ["mfr-samsung", "Samsung"],
    ])
    const components: ModelStandardComponentInput[] = [
      { id: "s-1", part_model_revision_id: "rev-cpu", quantity: 2, required: true },
      { id: "s-2", part_model_revision_id: "rev-mem", quantity: 8, required: true },
    ]

    const summary = buildBomSummary(components, optionMap, companyMap)
    expect(summary.totalKinds).toBe(2)
    expect(summary.totalQty).toBe(10)
    expect(summary.totalCores).toBe(128)
    expect(summary.totalMemoryBytes).toBe(1024 * 1024 ** 3)

    const onFocusKind = vi.fn()
    const pickerOptions = [cpuOpt, memOpt].map(publishedOptionToPickerOption)
    const labelMap = new Map([
      ["rev-cpu", cpuOpt.label],
      ["rev-mem", memOpt.label],
    ])

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <DeviceModelBomOverview summary={summary} onFocusKind={onFocusKind} />
            <DeviceModelBomAccordion
              editable={false}
              groups={summary.groups}
              expandedKinds={["cpu", "memory"]}
              onExpandedKindsChange={vi.fn()}
              selectableComponentPickerOptions={pickerOptions}
              componentRevLabelMap={labelMap}
              onExpandKinds={vi.fn()}
              onChangeComponent={vi.fn()}
              onChangeQuantity={vi.fn()}
              onValidateQuantity={vi.fn()}
              onChangeRequired={vi.fn()}
              onRemove={vi.fn()}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      )
    })

    expect(host.textContent).toContain("总核数 128C")
    expect(host.textContent).toContain("总内存 1 TB")
    expect(host.textContent).toContain("测试-CPU 64核")
    expect(host.textContent).toContain("TEST-CPU-64C")
    expect(host.textContent).toContain("制造商：Intel")
    expect(host.textContent).toContain("64C · 128T")
    expect(host.textContent).toContain("DDR5 · 128 GB · 4800 MT/s")
    expect(host.textContent).toContain("组件已停用")
    expect(host.querySelectorAll("input")).toHaveLength(0)

    const link = host.querySelector('a[href="/model-management/component-models/mod-cpu"]')
    expect(link).not.toBeNull()

    const firstCard = host.querySelector("button") as HTMLButtonElement
    await act(async () => {
      firstCard.click()
    })
    expect(onFocusKind).toHaveBeenCalledWith("cpu")
  })

  it("renders editable controls and component metadata preview in draft mode", async () => {
    const cpuOpt = makePublishedOption(
      "rev-cpu",
      "mod-cpu",
      "mfr-intel",
      "测试-CPU 64核",
      "TEST-CPU-64C",
      "cpu",
      { schema_version: 1, cores: 64, threads: 128 },
    )
    const optionMap = new Map([["rev-cpu", cpuOpt]])
    const companyMap = new Map([["mfr-intel", "Intel"]])
    const summary = buildBomSummary(
      [{ part_model_revision_id: "rev-cpu", quantity: 2, required: true }],
      optionMap,
      companyMap,
    )

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <DeviceModelBomAccordion
              editable
              groups={summary.groups}
              expandedKinds={["cpu"]}
              onExpandedKindsChange={vi.fn()}
              selectableComponentPickerOptions={[publishedOptionToPickerOption(cpuOpt)]}
              componentRevLabelMap={new Map([["rev-cpu", cpuOpt.label]])}
              onExpandKinds={vi.fn()}
              onChangeComponent={vi.fn()}
              onChangeQuantity={vi.fn()}
              onValidateQuantity={vi.fn()}
              onChangeRequired={vi.fn()}
              onRemove={vi.fn()}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      )
    })

    expect(host.querySelector<HTMLInputElement>('#bom-quantity-0')?.value).toBe('2')
    expect(host.textContent).toContain("Intel")
    expect(host.textContent).toContain("TEST-CPU-64C")
    expect(host.textContent).toContain("规格：64C · 128T")
  })
})
