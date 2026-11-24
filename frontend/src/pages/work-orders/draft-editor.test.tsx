// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { expect, it, vi } from "vitest"
import { ConfirmProvider } from "@/components/common/confirm-dialog"
import type { Envelope, PageData } from "@/services/types"
import {
  mountsService,
  type MountDeviceOption,
  type MountOrder,
  type MountPlanItem,
} from "@/services/work-orders"
import { MountDraftEditor } from "./draft-editor"

vi.mock("@/lib/notify", () => ({ notify: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))

function ok<T>(data: T): Envelope<T> {
  return { data, code: 200000, message: "ok", request_id: "test", timestamp: 0 }
}

function fromPage<T>(items: T[], page: number, size: number): Envelope<PageData<T>> {
  return ok({
    items: items.slice((page - 1) * size, page * size),
    page,
    page_size: size,
    total: items.length,
  })
}

function button(label: string, scope: ParentNode = document) {
  return [...scope.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  )
}

function setValue(element: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype =
    element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLSelectElement.prototype
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value)
  element.dispatchEvent(new Event("input", { bubbles: true }))
  element.dispatchEvent(new Event("change", { bubbles: true }))
}

async function waitFor(ready: () => boolean) {
  for (let attempt = 0; attempt < 80 && !ready(); attempt++) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
  }
  expect(ready()).toBe(true)
}

const devices: MountDeviceOption[] = Array.from({ length: 48 }, (_, i) => ({
  device_id: "device-" + i,
  asset_code: "DEV-" + i,
  serial_number: "SN-" + i,
  model_name: "8 盘服务器",
  location_path: "待上架库房",
  height_u: 2,
}))

it("跨页添加 48 台设备，预览三个机柜的机位并保存地址计划", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.spyOn(mountsService, "devices").mockImplementation(async ({ page = 1, page_size = 25 }) =>
    fromPage(devices, page, page_size),
  )
  const racks = ["A01", "B01", "C01", "D01"].map((name) => ({
    id: "rack-" + name[0].toLowerCase(),
    path: "中心 / 机房 / " + name,
    height_u: 42,
    security_zone_id: "zone",
  }))
  vi.spyOn(mountsService, "racks").mockImplementation(async ({ search }) =>
    fromPage(
      racks.filter(({ path }) => !search || path.includes(search)),
      1,
      100,
    ),
  )
  vi.spyOn(mountsService, "units").mockImplementation(async (id) =>
    ok({
      rack_id: id,
      units: Array.from({ length: 42 }, (_, i) => {
        const state =
          id === "rack-a" && i < 2 ? "in_use" : id === "rack-a" && i >= 34 ? "reserved" : "free"
        return { unit: i + 1, state, available: state === "free" }
      }),
    }),
  )
  vi.spyOn(mountsService, "subnets")
    .mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 500, data: { message: "系统内部繁忙，请稍后重试" } },
    })
    .mockResolvedValue(
      fromPage(
        [
          {
            id: "subnet",
            name: "生产管理网",
            version: 1,
            status: 1,
            created_at: "",
            updated_at: "",
            network_scope_id: "scope",
            security_zone_id: "zone",
            cidr: "10.41.0.0/24",
            gateway: "10.41.0.1",
            usage_type: "bmc",
            is_allocatable: true,
          },
        ],
        1,
        100,
      ),
    )
  const create = vi
    .spyOn(mountsService, "create")
    .mockImplementation(async ({ title = "", items = [] }) => {
      const result: MountOrder = {
        id: "order",
        version: 1,
        number: "MNT-01",
        title,
        notes: "",
        state: "draft",
        item_count: items.length,
        applicant_id: "actor",
        applicant_name: "申请人",
        reservation_expires_at: null,
        started_at: null,
        completed_at: null,
        created_at: "",
        updated_at: "",
        items: items.map((item, index): MountPlanItem => ({
          ...item,
          asset_code: devices[index].asset_code,
          serial_number: devices[index].serial_number,
          model_name: devices[index].model_name,
          source_location: devices[index].location_path,
          height_u: 2,
          rack_path: racks.find((rack) => rack.id === item.rack_id)?.path ?? "",
        })),
      }
      return ok(result)
    })
  const saved = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)

  try {
    await act(async () =>
      root.render(
        <MemoryRouter>
          <QueryClientProvider client={client}>
            <ConfirmProvider>
              <MountDraftEditor canSubmit={false} onSaved={saved} />
            </ConfirmProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      ),
    )
    await act(async () => {
      setValue(host.querySelector<HTMLInputElement>("#mount-title")!, "批量上架 48 台")
      button("添加设备")!.click()
    })
    const dialog = () => document.querySelector<HTMLElement>('[data-slot="dialog-content"]')!
    const selectAll = (where: ParentNode) =>
      where.querySelector<HTMLElement>('[aria-label="全选当页数据"]')
    await waitFor(() => !!dialog() && !!selectAll(dialog()))
    await act(async () => selectAll(dialog())!.click())
    await waitFor(() => !!button("添加所选设备（25）", dialog()))
    await act(async () =>
      dialog().querySelector<HTMLButtonElement>('button[title="下一页"]')!.click(),
    )
    await waitFor(() => dialog()?.textContent?.includes("SN-47") === true)
    await act(async () => selectAll(dialog())!.click())
    await waitFor(() => !!button("添加所选设备（48）", dialog()))
    await act(async () => button("添加所选设备（48）", dialog())!.click())
    await waitFor(() => host.textContent?.includes("设备清单 · 48 台") === true)
    await act(async () => button("全选当前结果", host)!.click())
    await act(async () => button("排 U 位")!.click())
    await waitFor(() => !!dialog()?.querySelector('option[value="rack-a"]'))
    await act(async () => setValue(dialog().querySelector("select")!, "rack-a"))
    await waitFor(() => dialog()?.textContent?.includes("已安排 16/48 台") === true)
    expect(button("应用机位", dialog())?.disabled).toBe(true)
    expect(host.textContent).not.toContain("U3–U4")
    await act(async () => button("添加机柜", dialog())!.click())
    const targetRacks = () => dialog().querySelectorAll("select")
    expect(targetRacks()[1].querySelector('option[value="rack-a"]')).toBeNull()
    await act(async () => setValue(targetRacks()[1], "rack-b"))
    await act(async () =>
      setValue(dialog().querySelectorAll<HTMLInputElement>('input[type="number"]')[1], "11"),
    )
    await waitFor(() => dialog()?.textContent?.includes("已安排 32/48 台") === true)
    expect(button("应用机位", dialog())?.disabled).toBe(true)
    await act(async () => {
      button("添加机柜", dialog())!.click()
      setValue(dialog().querySelector<HTMLInputElement>('input[aria-label="搜索机柜"]')!, "C01")
    })
    await waitFor(
      () =>
        targetRacks()[0].querySelector('option[value="rack-d"]') === null &&
        !!targetRacks()[2].querySelector('option[value="rack-c"]'),
    )
    expect(targetRacks()[0].value).toBe("rack-a")
    expect(targetRacks()[1].value).toBe("rack-b")
    await act(async () => setValue(targetRacks()[2], "rack-c"))
    await waitFor(() => button("应用机位", dialog())?.disabled === false)
    expect(dialog().textContent).toContain("已安排 48/48 台")
    await act(async () => button("应用机位", dialog())!.click())
    await waitFor(() => host.textContent?.includes("U31–U32") === true)
    await act(async () => button("分配 IP")!.click())
    await waitFor(() => !!dialog() && !!button("重新加载子网", dialog()))
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("子网加载失败")
    await act(async () => button("重新加载子网", dialog())!.click())
    await waitFor(() => !!dialog()?.querySelector('option[value="subnet"]'))
    expect(dialog().querySelector('[role="alert"]')).toBeNull()
    await act(async () => {
      const pool = dialog().querySelector('option[value="subnet"]')!.closest("select")!
      setValue(pool, "subnet")
      setValue(
        dialog().querySelector<HTMLInputElement>('input[placeholder="10.20.30.20"]')!,
        "10.41.0.10",
      )
    })
    await act(async () => button("应用 IP 计划", dialog())!.click())
    await waitFor(() => host.textContent?.includes("10.41.0.57") === true)
    await act(async () => button("保存草稿")!.click())
    await waitFor(() => saved.mock.calls.length === 1)
    const request = create.mock.calls[0][0]
    expect(request.items).toHaveLength(48)
    expect(request.items?.[0]).toMatchObject({
      rack_id: "rack-a",
      start_unit: 3,
      addresses: [{ address: "10.41.0.10" }],
    })
    expect(request.items?.[16]).toMatchObject({ rack_id: "rack-b", start_unit: 11 })
    expect(request.items?.[32]).toMatchObject({ rack_id: "rack-c", start_unit: 1 })
    expect(request.items?.[47]).toMatchObject({
      rack_id: "rack-c",
      start_unit: 31,
      addresses: [{ address: "10.41.0.57" }],
    })
  } finally {
    await act(async () => root.unmount())
    host.remove()
    client.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
