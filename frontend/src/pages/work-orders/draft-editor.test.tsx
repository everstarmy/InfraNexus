// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { ConfirmProvider } from "@/components/common/confirm-dialog"
import { notify } from "@/lib/notify"
import type { Envelope, PageData } from "@/services/types"
import {
  mountsService,
  type MountDeviceOption,
  type MountOrder,
  type MountRackOption,
  type WorkOrderCommand,
  type WorkflowTemplate,
} from "@/services/work-orders"
import { MountDraftEditor } from "./draft-editor"

vi.mock("@/lib/notify", () => ({
  notify: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}))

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

function buttonByText(label: string, scope: ParentNode = document) {
  return [...scope.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  )
}

function buttonContaining(snippet: string, scope: ParentNode = document) {
  return [...scope.querySelectorAll("button")].find((element) =>
    element.textContent?.includes(snippet),
  )
}

function setValue(
  element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  value: string,
) {
  const prototype =
    element instanceof HTMLInputElement
      ? HTMLInputElement.prototype
      : element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLTextAreaElement.prototype
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value)
  element.dispatchEvent(new Event("input", { bubbles: true }))
  element.dispatchEvent(new Event("change", { bubbles: true }))
}

async function click(element: HTMLElement | undefined | null) {
  expect(element).toBeTruthy()
  await act(async () => {
    element!.click()
  })
}

async function waitFor(ready: () => boolean) {
  for (let attempt = 0; attempt < 100 && !ready(); attempt++) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
  }
  expect(ready()).toBe(true)
}

const defaultWorkflow: WorkflowTemplate = {
  id: "wf-default",
  code: "default-standard",
  name: "标准单级审批流程",
  description: "内置标准工单流程",
  task_types: [
    "device.mount",
    "device.relocate",
    "device.management_ip",
    "device.configuration",
    "device.warranty",
    "device.offboard",
    "generic.manual",
  ],
  approval_mode: "single",
  approval_steps: [
    { step_order: 1, step_name: "工单资源审批", mode: "single", approver_roles: [] },
  ],
  auto_execute: false,
  auto_accept: false,
  is_builtin: true,
  is_enabled: true,
  created_at: "2026-11-24T00:00:00Z",
  updated_at: "2026-11-24T00:00:00Z",
}

const stockDevices: MountDeviceOption[] = Array.from({ length: 48 }, (_, i) => ({
  id: "device-" + i,
  asset_code: "DEV-" + i,
  serial_number: "SN-" + i,
  model_name: "8 盘服务器",
  custody_path: "待上架库房",
  rack_id: "rack-a",
  rack_path: "中心 / 机房 / A01",
  start_unit: (i % 10) + 1,
  height_u: 2,
  lifecycle_state: i < 2 ? "mounted" : "in_stock",
  version: 1,
}))

const racks: MountRackOption[] = ["A01", "B01", "C01", "D01"].map((name) => ({
  id: "rack-" + name[0].toLowerCase(),
  name,
  path: "中心 / 机房 / " + name,
  height_u: 42,
  free_units: 40,
  security_zone_id: "zone-prod",
  active: true,
}))

let container: HTMLDivElement | null = null
let root: ReturnType<typeof createRoot> | null = null

beforeEach(() => {
  vi.restoreAllMocks()
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.spyOn(mountsService, "workflows").mockResolvedValue(ok([defaultWorkflow]))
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

function renderEditor() {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const onSaved = vi.fn()
  act(() => {
    root!.render(
      <QueryClientProvider client={client}>
        <ConfirmProvider>
          <MemoryRouter>
            <MountDraftEditor canSubmit canChange onSaved={onSaved} />
          </MemoryRouter>
        </ConfirmProvider>
      </QueryClientProvider>,
    )
  })
  return { onSaved }
}

it("单工单自由编排调整主机位置、修改管理地址、人工检查并支持跨任务复用设备", async () => {
  vi.spyOn(mountsService, "devices").mockImplementation(async ({ page = 1, page_size = 25 } = {}) =>
    fromPage(stockDevices.slice(0, 4), page, page_size),
  )

  let captured: WorkOrderCommand | undefined
  vi.spyOn(mountsService, "create").mockImplementation(async (body) => {
    captured = body
    return ok({
      id: "order-multi-1",
      number: "WO-2026-001",
      order_kind: "multi_task",
      title: body.title ?? "",
      notes: body.notes ?? "",
      workflow_template_id: body.workflow_template_id ?? defaultWorkflow.id,
      state: "draft",
      created_by: "user-1",
      version: 1,
      created_at: "2026-11-24T00:00:00Z",
      updated_at: "2026-11-24T00:00:00Z",
      tasks: (body.tasks ?? []).map((t, i) => ({
        id: t.id ?? `task-${i + 1}`,
        order_id: "order-multi-1",
        task_type: t.task_type,
        stage_order: t.stage_order,
        sequence: t.sequence,
        title: t.title,
        payload: t.payload,
        state: "pending",
        created_at: "2026-11-24T00:00:00Z",
        updated_at: "2026-11-24T00:00:00Z",
      })),
    } satisfies MountOrder)
  })

  const { onSaved } = renderEditor()

  await waitFor(() => {
    const select = container?.querySelector("#mount-workflow") as HTMLSelectElement | null
    return Boolean(select && select.options.length > 0 && select.value === "wf-default")
  })

  const titleInput = container!.querySelector("#mount-title") as HTMLInputElement
  act(() => {
    setValue(titleInput, "核心机柜迁改与IP调整")
  })

  await click(buttonContaining("调整主机位置"))
  await click(buttonContaining("修改管理地址"))
  await click(buttonContaining("通用人工检查"))

  // Open device picker for Wave 1 (device.relocate)
  const addDeviceButtons = [...container!.querySelectorAll("button")].filter(
    (b) => b.textContent?.trim() === "添加设备",
  )
  expect(addDeviceButtons).toHaveLength(2)
  await click(addDeviceButtons[0])

  await waitFor(() => document.querySelectorAll('[role="dialog"] tbody [role="checkbox"]').length >= 2)
  const rowChecks = [
    ...document.querySelectorAll<HTMLElement>('[role="dialog"] tbody [role="checkbox"]'),
  ]
  await click(rowChecks[0])
  await click(rowChecks[1])
  await click(buttonByText("添加所选设备（2）"))

  await waitFor(() => Boolean(buttonContaining("复用本单设备（2）", container!)))
  await click(buttonContaining("复用本单设备（2）", container!))

  await click(buttonByText("保存草稿", container!))
  await waitFor(() => Boolean(captured))

  expect(captured?.workflow_template_id).toBe("wf-default")
  expect(captured?.tasks).toHaveLength(3)
  expect(captured?.tasks?.[0]).toMatchObject({
    task_type: "device.relocate",
    stage_order: 1,
    sequence: 1,
  })
  expect(captured?.tasks?.[1]).toMatchObject({
    task_type: "device.management_ip",
    stage_order: 2,
    sequence: 2,
  })
  expect(
    (captured?.tasks?.[1].payload as { items: Array<{ device_id: string }> }).items.map(
      (i) => i.device_id,
    ),
  ).toEqual(["device-0", "device-1"])
  expect(captured?.tasks?.[2]).toMatchObject({
    task_type: "generic.manual",
    stage_order: 3,
    sequence: 3,
  })
  expect(notify.success).toHaveBeenCalledWith("工单草稿已保存")
  expect(onSaved).toHaveBeenCalledTimes(1)
})

it("上架任务跨页添加 48 台设备，跨三台机柜排 U 位并重试拉取子网保存地址计划", async () => {
  vi.spyOn(mountsService, "devices").mockImplementation(async ({ page = 1, page_size = 25 } = {}) =>
    fromPage(stockDevices, page, page_size),
  )
  vi.spyOn(mountsService, "racks").mockImplementation(async ({ search } = {}) =>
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
            id: "subnet-1",
            name: "生产管理网",
            cidr: "10.20.0.0/24",
            gateway: "10.20.0.1",
            network_scope_id: "scope-1",
            security_zone_id: "zone-prod",
            usage_type: "bmc",
            is_allocatable: true,
            status: 1,
            description: "",
            version: 1,
            created_at: "2026-11-24T00:00:00Z",
            updated_at: "2026-11-24T00:00:00Z",
          },
        ],
        1,
        100,
      ),
    )

  let captured: WorkOrderCommand | undefined
  vi.spyOn(mountsService, "create").mockImplementation(async (body) => {
    captured = body
    return ok({
      id: "order-bulk-48",
      number: "WO-2026-048",
      order_kind: "multi_task",
      title: body.title ?? "",
      notes: body.notes ?? "",
      workflow_template_id: body.workflow_template_id ?? defaultWorkflow.id,
      state: "draft",
      created_by: "user-1",
      version: 1,
      created_at: "2026-11-24T00:00:00Z",
      updated_at: "2026-11-24T00:00:00Z",
      tasks: [],
    } satisfies MountOrder)
  })

  renderEditor()

  await waitFor(() => {
    const select = container?.querySelector("#mount-workflow") as HTMLSelectElement | null
    return Boolean(select && select.value === "wf-default")
  })

  const titleInput = container!.querySelector("#mount-title") as HTMLInputElement
  act(() => {
    setValue(titleInput, "48 台批量上架工单")
  })

  await click(buttonContaining("设备上架"))
  await click(buttonByText("添加设备", container!))

  await waitFor(() => document.querySelectorAll('[role="dialog"] tbody [role="checkbox"]').length === 25)
  const selectAllPage1 = document.querySelector<HTMLElement>(
    '[role="dialog"] thead [role="checkbox"]',
  )
  await click(selectAllPage1)

  const pickerDialog = document.querySelector('[role="dialog"]')!
  await click(pickerDialog.querySelector<HTMLElement>('button[title="下一页"]'))
  await waitFor(() => document.querySelectorAll('[role="dialog"] tbody [role="checkbox"]').length === 23)
  const selectAllPage2 = document.querySelector<HTMLElement>(
    '[role="dialog"] thead [role="checkbox"]',
  )
  await click(selectAllPage2)
  await click(buttonByText("添加所选设备（48）"))

  await waitFor(() => container!.textContent?.includes("设备清单 · 48 台") ?? false)

  // Select all 48 devices in task card
  const itemChecks = [
    ...container!.querySelectorAll<HTMLElement>('[aria-label^="选择设备 "]'),
  ]
  expect(itemChecks).toHaveLength(48)
  for (const chk of itemChecks) {
    await click(chk)
  }

  // Open RackPlanDialog and place across rack-a (3..34 = 16 devices), rack-b (start 11 = 16 devices), rack-c (start 1 = 16 devices)
  await click(buttonContaining("排 U 位", container!))
  await waitFor(() => {
    const select = document.querySelector('[role="dialog"] select') as HTMLSelectElement | null
    return Boolean(select && select.options.length > 1)
  })

  const rackDialog = document.querySelector('[role="dialog"]')!
  act(() => {
    setValue(rackDialog.querySelectorAll("select")[0], "rack-a")
  })
  await waitFor(() => {
    const addBtn = buttonContaining("添加", rackDialog)
    return Boolean(addBtn && !addBtn.hasAttribute("disabled"))
  })
  await click(buttonContaining("添加", rackDialog))

  await waitFor(() => rackDialog.querySelectorAll("select").length >= 2)
  act(() => {
    setValue(rackDialog.querySelectorAll("select")[1], "rack-b")
  })
  await waitFor(() => {
    const addBtn = buttonContaining("添加", rackDialog)
    return Boolean(addBtn && !addBtn.hasAttribute("disabled"))
  })
  await click(buttonContaining("添加", rackDialog))

  await waitFor(() => rackDialog.querySelectorAll("select").length === 3)
  const selects = [...rackDialog.querySelectorAll("select")]
  const unitInputs = [...rackDialog.querySelectorAll<HTMLInputElement>('input[type="number"]')]
  expect(selects).toHaveLength(3)

  act(() => {
    setValue(unitInputs[0], "3")
    setValue(unitInputs[1], "11")
    setValue(selects[2], "rack-c")
    setValue(unitInputs[2], "1")
  })

  await waitFor(() => {
    const submitBtn = rackDialog.querySelector<HTMLButtonElement>('button[type="submit"]')
    return Boolean(submitBtn && !submitBtn.disabled)
  })
  await click(rackDialog.querySelector<HTMLButtonElement>('button[type="submit"]'))
  await waitFor(() => !document.querySelector('[role="dialog"]'))

  // Open AddressPlanDialog, trigger retry on 500 error, then assign IPs starting at 10.20.0.10
  await click(buttonContaining("分配 IP", container!))
  await waitFor(() => Boolean(document.querySelector('[role="dialog"]')))
  const dialogEl = document.querySelector('[role="dialog"]')!
  await waitFor(
    () =>
      Boolean(dialogEl.querySelector('[role="alert"]')) ||
      [...dialogEl.querySelectorAll("select")].some((s) =>
        [...s.options].some((o) => o.value === "subnet-1"),
      ),
  )
  const retryBtn = [...dialogEl.querySelectorAll("button")].find((b) =>
    /重试|刷新|重新/.test(b.textContent ?? ""),
  )
  if (retryBtn) {
    await click(retryBtn)
  } else if (dialogEl.querySelector('[role="alert"]')) {
    await click(buttonByText("取消", dialogEl))
    await waitFor(() => !document.querySelector('[role="dialog"]'))
    await click(buttonContaining("分配 IP", container!))
    await waitFor(() => Boolean(document.querySelector('[role="dialog"]')))
  }

  await waitFor(() => {
    const ipDialog = document.querySelector('[role="dialog"]')!
    const subnetSelect = [...ipDialog.querySelectorAll("select")].find((s) =>
      [...s.options].some((o) => o.value === "subnet-1"),
    )
    return Boolean(subnetSelect)
  })

  const ipDialog = document.querySelector('[role="dialog"]')!
  const subnetSelect = [...ipDialog.querySelectorAll("select")].find((s) =>
    [...s.options].some((o) => o.value === "subnet-1"),
  )!
  const startLabel = [...ipDialog.querySelectorAll("label")].find((l) =>
    l.textContent?.includes("起始"),
  )
  const startIpInput = (
    startLabel?.htmlFor
      ? ipDialog.querySelector<HTMLInputElement>(`[id="${startLabel.htmlFor}"]`)
      : [...ipDialog.querySelectorAll<HTMLInputElement>("input")].filter(
          (input) => (input.type === "text" || !input.type) && !input.placeholder.includes("搜索"),
        )[0]
  )!
  act(() => {
    setValue(subnetSelect, "subnet-1")
    setValue(startIpInput, "10.20.0.10")
  })
  await waitFor(() => {
    const btn = buttonByText("应用 IP 计划", ipDialog)
    return Boolean(btn && !btn.disabled)
  })
  await click(buttonByText("应用 IP 计划", ipDialog))

  await click(buttonByText("保存草稿", container!))
  await waitFor(() => Boolean(captured))

  const items = (
    captured?.tasks?.[0].payload as {
      items: Array<{
        device_id: string
        rack_id: string
        start_unit: number
        addresses: Array<{ address: string }>
      }>
    }
  ).items

  expect(items).toHaveLength(48)
  expect(items[0]).toMatchObject({
    device_id: "device-0",
    rack_id: "rack-a",
    start_unit: 3,
  })
  expect(items[0].addresses[0].address).toBe("10.20.0.10")
  expect(items[16]).toMatchObject({ rack_id: "rack-b", start_unit: 11 })
  expect(items[32]).toMatchObject({ rack_id: "rack-c", start_unit: 1 })
  expect(items[47].addresses[0].address).toBe("10.20.0.57")
})
