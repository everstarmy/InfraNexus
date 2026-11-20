// @vitest-environment happy-dom
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { act } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { DeviceModelSharedSettings as SharedSettings, useSharedSettingsDraft } from "./device-model-shared-settings"
import type {
  CatalogModelDTO,
  ModelCompatibilityDTO,
  PublishedRevisionOption,
} from "@/services/receiving-models"

vi.mock("@/lib/notify", () => ({
  notify: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}))

function DeviceModelSharedSettings(props: Omit<React.ComponentProps<typeof SharedSettings>, "draft">) {
  return <SharedSettings {...props} draft={useSharedSettingsDraft()} />
}

function setInputValue(el: HTMLInputElement, val: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
  setter?.call(el, val)
  el.dispatchEvent(new Event("input", { bubbles: true }))
  el.dispatchEvent(new Event("change", { bubbles: true }))
}

function makeDeviceModel(): CatalogModelDTO {
  return {
    id: "dev-1",
    version: 1,
    created_at: "2026-11-18T00:00:00Z",
    updated_at: "2026-11-18T00:00:00Z",
    manufacturer_id: "mfr-1",
    name: "Dell PowerEdge R760",
    model_name: "PowerEdge R760",
    category: "server",
    status: 1,
    description: "",
    physical_spec: {
      mounting_type: "rack",
      height_u: 2,
      rated_power_w: 1400,
      spec: { schema_version: 1 },
    },
  }
}

function makeOption(revId: string, name: string, partNo: string, kind: string): PublishedRevisionOption {
  const model: CatalogModelDTO = {
    id: `model-${revId}`,
    version: 1,
    created_at: "2026-11-18T00:00:00Z",
    updated_at: "2026-11-18T00:00:00Z",
    manufacturer_id: "mfr-1",
    name,
    part_no: partNo,
    kind,
    status: 1,
    description: "",
  }
  return {
    model,
    revision: {
      id: revId,
      version: 1,
      created_at: "2026-11-18T00:00:00Z",
      updated_at: "2026-11-18T00:00:00Z",
      model_id: model.id,
      revision_no: 1,
      state: "published",
      spec: { schema_version: 1 },
      published_at: "2026-11-18T00:00:00Z",
      published_by: "user-1",
    },
    label: `${name} (${partNo}) · v1`,
  }
}

describe("DeviceModelSharedSettings", () => {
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
    vi.clearAllMocks()
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it("groups compatible components by category Accordion and supports filtering and collapse all", async () => {
    const options = [
      makeOption("rev-cpu", "Intel Xeon 6430", "CPU-6430", "cpu"),
      makeOption("rev-mem", "三星 64GB DDR5", "M321R8GA0BB0", "memory"),
    ]
    const compatibilities: ModelCompatibilityDTO[] = [
      {
        id: "comp-1",
        version: 1,
        created_at: "2026-11-18T00:00:00Z",
        updated_at: "2026-11-18T00:00:00Z",
        device_model_id: "dev-1",
        part_model_revision_id: "rev-cpu",
        status: "confirmed",
        evidence_note: "官方 HCL v2.1",
      },
      {
        id: "comp-2",
        version: 1,
        created_at: "2026-11-18T00:00:00Z",
        updated_at: "2026-11-18T00:00:00Z",
        device_model_id: "dev-1",
        part_model_revision_id: "rev-mem",
        status: "confirmed",
        evidence_note: "实测通过",
      },
    ]

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <DeviceModelSharedSettings
            model={makeDeviceModel()}
            canEdit={false}
            options={options}
            compatibilities={compatibilities}
            compatibilityError={false}
          />
        </QueryClientProvider>,
      )
    })

    const triggers = host.querySelectorAll('[data-slot="accordion-trigger"]')
    expect(triggers).toHaveLength(2)
    expect(triggers[0].textContent).toContain("处理器 (CPU)")
    expect(triggers[1].textContent).toContain("内存 (Memory)")
    expect(host.textContent).toContain("Intel Xeon 6430")
    expect(host.textContent).toContain("三星 64GB DDR5")

    // Filter compatibility list
    const filterInput = host.querySelector('input[placeholder*="筛选已确认兼容"]') as HTMLInputElement
    await act(async () => {
      setInputValue(filterInput, "三星")
    })

    expect(host.querySelectorAll('[data-slot="accordion-trigger"]')).toHaveLength(1)
    expect(host.textContent).toContain("三星 64GB DDR5")
    expect(host.textContent).not.toContain("Intel Xeon 6430")

    // Clear filter and collapse all
    await act(async () => {
      setInputValue(filterInput, "")
    })
    const toggleAllBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("全部收起"),
    ) as HTMLButtonElement
    expect(toggleAllBtn).toBeDefined()

    await act(async () => {
      toggleAllBtn.click()
    })

    expect(
      Array.from(host.querySelectorAll('[data-slot="accordion-trigger"]')).every(
        (el) => el.getAttribute("aria-expanded") === "false",
      ),
    ).toBe(true)
  })
})
