// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  binsService,
  shelvesService,
  warehousesService,
  type RackUnit,
} from "@/services/locations"
import type { Envelope, PageData } from "@/services/types"
import { mountsService, type MountRackOption } from "@/services/work-orders"
import {
  buildRackElevationBlocks,
  checkPlacementFit,
  findFirstAvailableStartUnit,
  RackElevation,
  RackLocationCascader,
  StorageLocationCascader,
} from "./index"

function ok<T>(data: T): Envelope<T> {
  return { data, code: 200000, message: "ok", request_id: "test", timestamp: 0 }
}

function page<T>(items: T[]): Envelope<PageData<T>> {
  return ok({ items, page: 1, page_size: 30, total: items.length })
}

function makeUnits(
  heightU: number,
  overrides: Partial<Record<number, Partial<RackUnit>>> = {},
): RackUnit[] {
  return Array.from({ length: heightU }, (_, i) => {
    const unit = i + 1
    return {
      unit,
      available: true,
      state: "available",
      ...overrides[unit],
    }
  })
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

async function selectComboboxOption(trigger: HTMLElement | null | undefined, labelSnippet: string) {
  await click(trigger)
  const findItem = () =>
    [...document.querySelectorAll<HTMLElement>('[data-slot="command-item"]')].find((el) =>
      el.textContent?.includes(labelSnippet),
    )
  await waitFor(() => Boolean(findItem()))
  await click(findItem())
}

describe("rack elevation helpers", () => {
  it("merges consecutive multi-U devices & reservations top-to-bottom and overlays planned previews", () => {
    const units = makeUnits(10, {
      1: {
        available: false,
        state: "in_use",
        subject_id: "dev-a",
        device_label: "Dell PowerEdge R750 · SN:SN-R750-01",
      },
      2: {
        available: false,
        state: "in_use",
        subject_id: "dev-a",
        device_label: "Dell PowerEdge R750 · SN:SN-R750-01",
      },
      5: {
        available: false,
        state: "reserved",
        subject_id: "dev-b",
        device_label: "Inspur NF5280M6 · SN:SN-NF-02",
        order_number: "WO-2026-0008",
      },
      6: {
        available: false,
        state: "reserved",
        subject_id: "dev-b",
        device_label: "Inspur NF5280M6 · SN:SN-NF-02",
        order_number: "WO-2026-0008",
      },
    })

    const blocks = buildRackElevationBlocks(10, units, [
      { startUnit: 8, heightU: 2, label: "Huawei RH2288H", sublabel: "SN:HW-09", active: true },
    ])

    expect(blocks.map((b) => `${b.kind}:${b.startUnit}-${b.endUnit}`)).toEqual([
      "free:10-10",
      "planned:8-9",
      "free:7-7",
      "reserved:5-6",
      "free:4-4",
      "free:3-3",
      "in_use:1-2",
    ])
    expect(blocks[1]).toMatchObject({ label: "Huawei RH2288H", active: true, heightU: 2 })
    expect(blocks[3]).toMatchObject({
      label: "Inspur NF5280M6 · SN:SN-NF-02",
      sublabel: "单号 WO-2026-0008",
      heightU: 2,
    })
    expect(blocks[6]).toMatchObject({
      label: "Dell PowerEdge R750 · SN:SN-R750-01",
      heightU: 2,
    })
  })

  it("checks placement fit across collisions, height bounds, blockedUnits, and self-relocate overlap", () => {
    const units = makeUnits(8, {
      1: { available: false, state: "in_use", subject_id: "dev-self", device_label: "Self Server" },
      2: { available: false, state: "in_use", subject_id: "dev-self", device_label: "Self Server" },
      4: { available: false, state: "in_use", subject_id: "dev-other", device_label: "Other Server" },
    })

    expect(checkPlacementFit({ startUnit: 7, requiredHeightU: 3, heightU: 8, units }).ok).toBe(false)
    expect(checkPlacementFit({ startUnit: 3, requiredHeightU: 2, heightU: 8, units }).ok).toBe(false)
    expect(checkPlacementFit({ startUnit: 1, requiredHeightU: 2, heightU: 8, units }).ok).toBe(false)

    expect(
      checkPlacementFit({
        startUnit: 1,
        requiredHeightU: 2,
        heightU: 8,
        units,
        allowSelfSubjectIds: new Set(["dev-self"]),
      }),
    ).toMatchObject({ ok: true, rangeLabel: "U01–U02" })

    expect(
      findFirstAvailableStartUnit({
        heightU: 8,
        requiredHeightU: 2,
        units,
        blockedUnits: new Set([5]),
      }),
    ).toBe(6)
  })
})

describe("lazy cascading location dropdowns & rack elevation", () => {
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

  function renderWithProviders(ui: React.ReactNode) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    act(() => {
      root!.render(
        <QueryClientProvider client={client}>
          <TooltipProvider>{ui}</TooltipProvider>
        </QueryClientProvider>,
      )
    })
  }

  it("lazily cascades 数据中心 -> 楼栋 -> 机房 -> 机柜 without preloading all racks", async () => {
    const rackB: MountRackOption = {
      id: "rack-b",
      name: "B01",
      path: "张江中心 / 2号楼 / 灾备机房 / B01",
      type: "rack",
      datacenter_id: "dc-2",
      datacenter_name: "张江中心",
      building_id: "bldg-2",
      building_name: "2号楼",
      room_id: "room-2",
      room_name: "灾备机房",
      height_u: 42,
      free_units: 38,
      security_zone_name: "灾备安全域",
      active: true,
    }

    const racksSpy = vi.spyOn(mountsService, "racks").mockImplementation(async (params) => {
      if (params?.level === "datacenter") {
        return page([
          { id: "dc-2", name: "张江中心", path: "张江中心", type: "datacenter", height_u: 0, free_units: 0, active: true },
        ])
      }
      if (params?.level === "building" && params.parent_id === "dc-2") {
        return page([
          { id: "bldg-2", name: "2号楼", path: "2号楼", type: "building", height_u: 0, free_units: 0, active: true },
        ])
      }
      if (params?.level === "room" && params.parent_id === "bldg-2") {
        return page([
          { id: "room-2", name: "灾备机房", path: "灾备机房", type: "room", height_u: 0, free_units: 0, active: true },
        ])
      }
      if (params?.room_id === "room-2") {
        return page([rackB])
      }
      return page([])
    })

    const onChange = vi.fn()
    renderWithProviders(<RackLocationCascader onChange={onChange} />)

    // Initially zero queries fired until user opens a dropdown
    expect(racksSpy).not.toHaveBeenCalled()

    await selectComboboxOption(container!.querySelector<HTMLElement>('[aria-label="数据中心"]'), "张江中心")
    await selectComboboxOption(container!.querySelector<HTMLElement>('[aria-label="楼栋"]'), "2号楼")
    await selectComboboxOption(container!.querySelector<HTMLElement>('[aria-label="机房"]'), "灾备机房")
    await selectComboboxOption(container!.querySelector<HTMLElement>('[aria-label="机柜"]'), "B01")

    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ id: "rack-b", name: "B01" }))
    expect(racksSpy).toHaveBeenCalledWith(expect.objectContaining({ level: "datacenter" }), expect.anything())
    expect(racksSpy).toHaveBeenCalledWith(expect.objectContaining({ level: "building", parent_id: "dc-2" }), expect.anything())
    expect(racksSpy).toHaveBeenCalledWith(expect.objectContaining({ level: "room", parent_id: "bldg-2" }), expect.anything())
    expect(racksSpy).toHaveBeenCalledWith(expect.objectContaining({ room_id: "room-2" }), expect.anything())
  })

  it("renders interactive RackElevation with real device labels and picks recommended or clicked U-slots", async () => {
    const onSelectStartUnit = vi.fn()
    renderWithProviders(
      <RackElevation
        rackName="B01"
        heightU={8}
        units={makeUnits(8, {
          1: {
            available: false,
            state: "in_use",
            subject_id: "dev-1",
            device_label: "Dell PowerEdge R750 · SN:SN-DELL-77",
          },
          2: {
            available: false,
            state: "in_use",
            subject_id: "dev-1",
            device_label: "Dell PowerEdge R750 · SN:SN-DELL-77",
          },
        })}
        interactive
        requiredHeightU={2}
        onSelectStartUnit={onSelectStartUnit}
      />,
    )

    expect(container!.textContent).toContain("Dell PowerEdge R750 · SN:SN-DELL-77")

    const recommendBtn = [...container!.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("推荐 U03–U04"),
    )
    await click(recommendBtn)
    expect(onSelectStartUnit).toHaveBeenCalledWith(3)

    const u6Btn = container!.querySelector<HTMLElement>('button[aria-label="U6 空闲槽位"]')
    await click(u6Btn)
    expect(onSelectStartUnit).toHaveBeenLastCalledWith(6)
  })

  it("lazily cascades 库房 -> 货架 -> 库位 in inline StorageLocationCascader", async () => {
    vi.spyOn(warehousesService, "list").mockResolvedValue(
      page([
        {
          id: "wh-1",
          datacenter_id: "dc-1",
          name: "华北中心库房",
          contact_person: "王工",
          status: 1,
          version: 1,
          created_at: "",
          updated_at: "",
        },
      ]),
    )
    vi.spyOn(shelvesService, "list").mockResolvedValue(
      page([
        {
          id: "sh-1",
          warehouse_id: "wh-1",
          name: "重型货架 A1",
          layer_count: 4,
          capacity: 20,
          status: 1,
          version: 1,
          created_at: "",
          updated_at: "",
        },
      ]),
    )
    const bin = {
      id: "bin-1",
      shelf_id: "sh-1",
      name: "A1-02",
      layer: 2,
      capacity: 10,
      status: 1,
      version: 1,
      created_at: "",
      updated_at: "",
    }
    vi.spyOn(binsService, "list").mockResolvedValue(page([bin]))
    const getBin = vi.spyOn(binsService, "get").mockResolvedValue(ok(bin))

    let current: { warehouse_id: string; bin_id: string | null } | null = null
    const onChange = vi.fn((next) => {
      current = next
      renderWithProviders(
        <StorageLocationCascader inline value={current} onChange={onChange} allowClear />,
      )
    })

    renderWithProviders(
      <StorageLocationCascader inline value={current} onChange={onChange} allowClear />,
    )

    await selectComboboxOption(container!.querySelector<HTMLElement>('[aria-label="库房"]'), "华北中心库房")
    expect(onChange).toHaveBeenLastCalledWith({ warehouse_id: "wh-1", bin_id: null })

    await selectComboboxOption(container!.querySelector<HTMLElement>('[aria-label="货架"]'), "重型货架 A1")
    await selectComboboxOption(container!.querySelector<HTMLElement>('[aria-label="库位"]'), "A1-02")
    expect(onChange).toHaveBeenLastCalledWith({ warehouse_id: "wh-1", bin_id: "bin-1" })

    expect(getBin).toHaveBeenCalledWith(bin.id, expect.any(AbortSignal))

    // Switching to another item with empty location must clear displayed labels and disable shelf.
    renderWithProviders(
      <StorageLocationCascader inline value={null} onChange={onChange} allowClear />,
    )
    expect(container!.querySelector<HTMLElement>('[aria-label="库房"]')?.textContent).toContain("请选择库房")
    expect(container!.querySelector<HTMLButtonElement>('[aria-label="货架"]')?.disabled).toBe(true)

    // Completed/disabled receipt mode must still hydrate the warehouse label.
    renderWithProviders(
      <StorageLocationCascader
        inline
        disabled
        value={{ warehouse_id: "wh-1", bin_id: null }}
        onChange={vi.fn()}
      />,
    )
    await waitFor(() =>
      Boolean(
        container!
          .querySelector<HTMLElement>('[aria-label="库房"]')
          ?.textContent?.includes("华北中心库房"),
      ),
    )
  })
})
