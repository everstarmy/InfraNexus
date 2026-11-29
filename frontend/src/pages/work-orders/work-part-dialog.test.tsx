// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { warehousesService } from "@/services/locations"
import type { Envelope, PageData } from "@/services/types"
import { mountsService, type WorkPartCatalog } from "@/services/work-orders"
import { WorkPartDialog } from "./work-part-dialog"

function ok<T>(data: T): Envelope<T> {
  return { data, code: 200000, message: "ok", request_id: "test", timestamp: 0 }
}

function page<T>(items: T[]): Envelope<PageData<T>> {
  return ok({ items, page: 1, page_size: 30, total: items.length })
}

async function click(element: HTMLElement | undefined | null) {
  expect(element).toBeTruthy()
  await act(async () => {
    element!.click()
  })
}

async function waitFor(ready: () => boolean) {
  for (let attempt = 0; attempt < 80 && !ready(); attempt++) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
  }
  expect(ready()).toBe(true)
}

describe("WorkPartDialog", () => {
  let container: HTMLDivElement | null = null
  let root: ReturnType<typeof createRoot> | null = null

  beforeEach(() => {
    vi.restoreAllMocks()
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
    }
    container?.remove()
    root = null
    container = null
  })

  function renderDialog(props: Partial<React.ComponentProps<typeof WorkPartDialog>> = {}) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const onApply = vi.fn()
    const onClose = vi.fn()
    act(() => {
      root!.render(
        <QueryClientProvider client={client}>
          <WorkPartDialog
            deviceId="dev-1"
            deviceLabel="Dell R750 · SN: SN-0001"
            initialParts={[]}
            otherParts={new Set()}
            onApply={onApply}
            onClose={onClose}
            {...props}
          />
        </QueryClientProvider>,
      )
    })
    return { onApply, onClose }
  }

  const catalog: WorkPartCatalog = {
      device_id: "dev-1",
      installed_parts: [
        {
          id: "part-mem-inst-1",
          internal_code: "P-MEM-01",
          serial_number: "SN-MEM-01",
          part_model_revision_id: "rev-mem-64",
          model_name: "DDR5 64GB",
          manufacturer_name: "Samsung",
          kind: "memory",
          spec: { schema_version: 1, capacity_bytes: 64 * 1024 ** 3 },
          placement: "installed",
          device_id: "dev-1",
          slot_key: "DIMM-A1",
        },
        {
          id: "part-legacy-1",
          internal_code: "P-LEG-01",
          serial_number: "SN-LEG-01",
          part_model_revision_id: "rev-legacy-nic",
          model_name: "Legacy 1G NIC",
          manufacturer_name: "OldVendor",
          kind: "nic",
          spec: { schema_version: 1 },
          placement: "installed",
          device_id: "dev-1",
        },
      ],
      compatible_models: [
        {
          part_model_revision_id: "rev-mem-64",
          model_name: "DDR5 64GB",
          manufacturer_name: "Samsung",
          kind: "memory",
          spec: { schema_version: 1, capacity_bytes: 64 * 1024 ** 3 },
          available_stock: 1,
          stock_parts: [
            {
              id: "part-mem-stk-1",
              internal_code: "P-MEM-STK-1",
              serial_number: "SN-MEM-STK-1",
              part_model_revision_id: "rev-mem-64",
              model_name: "DDR5 64GB",
              manufacturer_name: "Samsung",
              kind: "memory",
              spec: { schema_version: 1, capacity_bytes: 64 * 1024 ** 3 },
              placement: "stored",
              custody_path: "主备件库 / A1 / L1",
            },
          ],
        },
        {
          part_model_revision_id: "rev-ssd-zero",
          model_name: "NVMe 3.84TB",
          manufacturer_name: "Intel",
          kind: "disk",
          spec: { schema_version: 1 },
          available_stock: 0,
          stock_parts: [],
        },
      ],
    }

  it.each(["stock", "vendor"] as const)("preserves %s supply and failed-part custody on editing a repair", async (source) => {
    vi.spyOn(mountsService, "partCatalog").mockResolvedValue(ok(catalog))
    const failed = catalog.installed_parts[0]
    const stock = catalog.compatible_models[0].stock_parts[0]
    const repair = { source, vendor:"现场维保", fault:"故障", disposition:"vendor" as const,
      ...(source === "stock" ? {stock_part_id:stock.id} : {serial:"VENDOR-NEW"}) }
    const initialParts: React.ComponentProps<typeof WorkPartDialog>["initialParts"] = [
      {operation:"remove", part_id:failed.id,repair},
    ]
    if(source==="stock") initialParts.push({operation:"install",part_id:stock.id})
    const {onApply}=renderDialog({initialParts})
    const applyButton=()=>[...document.querySelectorAll("button")].find(b=>b.textContent==="应用维修换件")
    await waitFor(()=>!!applyButton() && !applyButton()!.disabled)
    await click(applyButton())
    expect(onApply).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({part_id:failed.id,repair})]),undefined)
    expect(onApply.mock.calls[0][0]).toHaveLength(source==="stock"?2:1)
  })

  it("groups parts by component type, blocks + when out of stock or incompatible, and requires return warehouse on -", async () => {
    vi.spyOn(mountsService, "partCatalog").mockResolvedValue(ok(catalog))
    vi.spyOn(warehousesService, "list").mockResolvedValue(
      page([
        {
          id: "wh-return",
          datacenter_id: "dc-1",
          name: "中心备件库",
          status: 1,
          version: 1,
          created_at: "",
          updated_at: "",
        },
      ]),
    )

    const { onApply } = renderDialog()

    await waitFor(() => Boolean(document.body.textContent?.includes("Samsung DDR5 64GB")))

    // Type sections present
    expect(document.body.textContent).toContain("内存 (Memory)")
    expect(document.body.textContent).toContain("硬盘 (Disk)")
    expect(document.body.textContent).toContain("网卡 (NIC)")

    // 1. Out-of-stock compatible SSD must disable "+"
    const ssdPlus = document.querySelector<HTMLButtonElement>('button[aria-label="增加 Intel NVMe 3.84TB"]')
    expect(ssdPlus?.disabled).toBe(true)

    // 2. Non-compatible installed NIC must disable "+" but allow "-"
    const nicPlus = document.querySelector<HTMLButtonElement>('button[aria-label="增加 OldVendor Legacy 1G NIC"]')
    const nicMinus = document.querySelector<HTMLButtonElement>('button[aria-label="减少 OldVendor Legacy 1G NIC"]')
    expect(nicPlus?.disabled).toBe(true)
    expect(nicMinus?.disabled).toBe(false)

    // 3. Increment compatible in-stock memory once (+1), then "+" becomes disabled (stock exhausted 1 -> 0)
    const memPlus = document.querySelector<HTMLButtonElement>('button[aria-label="增加 Samsung DDR5 64GB"]')
    expect(memPlus?.disabled).toBe(false)
    await click(memPlus)
    expect(document.querySelector('[aria-label="Samsung DDR5 64GB 目标数量"]')?.textContent).toBe("2")
    expect(memPlus?.disabled).toBe(true)
    expect(document.body.textContent).toContain("SN: SN-MEM-STK-1")

    // 4. Decrement legacy NIC (-1) -> shows projected return stock & requires return warehouse
    await click(nicMinus)
    expect(document.body.textContent).toContain("拆下配件回库位置")
    const applyBtn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("应用配件变更"),
    ) as HTMLButtonElement
    expect(applyBtn.disabled).toBe(true)

    // Pick return warehouse inside dialog
    await click(document.querySelector<HTMLElement>('[aria-label="库房"]'))
    await waitFor(() =>
      Boolean(
        [...document.querySelectorAll<HTMLElement>('[data-slot="command-item"]')].find((el) =>
          el.textContent?.includes("中心备件库"),
        ),
      ),
    )
    await click(
      [...document.querySelectorAll<HTMLElement>('[data-slot="command-item"]')].find((el) =>
        el.textContent?.includes("中心备件库"),
      ),
    )

    expect(applyBtn.disabled).toBe(false)
    await click(applyBtn)

    expect(onApply).toHaveBeenCalledWith(
      [
        expect.objectContaining({ part_id: "part-mem-stk-1", operation: "install" }),
        expect.objectContaining({ part_id: "part-legacy-1", operation: "remove" }),
      ],
      { warehouse_id: "wh-return", bin_id: null },
    )
  })
})
