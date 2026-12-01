// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { ConfirmProvider } from "@/components/common/confirm-dialog"
import { notify } from "@/lib/notify"
import { warehousesService } from "@/services/locations"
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

function setValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype =
    element instanceof HTMLInputElement
      ? HTMLInputElement.prototype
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

async function selectOption(trigger: HTMLElement | null | undefined, labelSnippet: string) {
  expect(trigger).toBeTruthy()
  await click(trigger)
  const findOpt = () => {
    const openPopup =
      document.querySelector<HTMLElement>('[data-slot="select-content"][data-open]') ??
      document.querySelector<HTMLElement>('[data-slot="select-content"]:not([hidden])') ??
      document
    return [...openPopup.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
      el.textContent?.includes(labelSnippet),
    )
  }
  await waitFor(() => Boolean(findOpt()))
  await click(findOpt())
}

async function selectComboboxOption(trigger: HTMLElement | null | undefined, labelSnippet: string) {
  expect(trigger).toBeTruthy()
  await click(trigger)
  const findItem = () =>
    [...document.querySelectorAll<HTMLElement>('[data-slot="command-item"]')].find((el) =>
      el.textContent?.includes(labelSnippet),
    )
  await waitFor(() => Boolean(findItem()))
  await click(findItem())
}

async function selectCascadingRack(scope: ParentNode, rackName: string) {
  await selectComboboxOption(scope.querySelector<HTMLElement>('[aria-label="数据中心"]'), "中心")
  await selectComboboxOption(scope.querySelector<HTMLElement>('[aria-label="楼栋"]'), "1号楼")
  await selectComboboxOption(scope.querySelector<HTMLElement>('[aria-label="机房"]'), "机房")
  await selectComboboxOption(scope.querySelector<HTMLElement>('[aria-label="机柜"]'), rackName)
}

function mockCascadingRacks(rackList: MountRackOption[]) {
  return vi.spyOn(mountsService, "racks").mockImplementation(async (params = {}) => {
    if (params.level === "datacenter") {
      return fromPage(
        [
          {
            id: "dc-1",
            name: "中心",
            path: "中心",
            type: "datacenter",
            height_u: 0,
            free_units: 0,
            active: true,
          },
        ],
        1,
        30,
      )
    }
    if (params.level === "building") {
      return fromPage(
        [
          {
            id: "bldg-1",
            name: "1号楼",
            path: "1号楼",
            type: "building",
            height_u: 0,
            free_units: 0,
            active: true,
          },
        ],
        1,
        30,
      )
    }
    if (params.level === "room") {
      return fromPage(
        [
          {
            id: "room-1",
            name: "机房",
            path: "机房",
            type: "room",
            height_u: 0,
            free_units: 0,
            active: true,
          },
        ],
        1,
        30,
      )
    }
    const filtered = rackList.filter((r) => {
      if (params.rack_id && r.id !== params.rack_id) return false
      if (params.room_id && r.room_id !== params.room_id) return false
      if (params.search && !r.path.includes(params.search) && !r.name.includes(params.search)) {
        return false
      }
      return true
    })
    return fromPage(filtered, params.page ?? 1, params.page_size ?? 100)
  })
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
  path: "中心 / 1号楼 / 机房 / " + name,
  type: "rack",
  datacenter_id: "dc-1",
  datacenter_name: "中心",
  building_id: "bldg-1",
  building_name: "1号楼",
  room_id: "room-1",
  room_name: "机房",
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
  vi.spyOn(mountsService, "executors").mockResolvedValue(fromPage([], 1, 200))
  vi.spyOn(mountsService, "racks").mockResolvedValue(fromPage([], 1, 200))
  vi.spyOn(warehousesService, "list").mockResolvedValue(fromPage([], 1, 200))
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

function renderEditor(initialTasks?: WorkOrderCommand["tasks"]) {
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
            <MountDraftEditor canSubmit canChange initialTasks={initialTasks} onSaved={onSaved} />
          </MemoryRouter>
        </ConfirmProvider>
      </QueryClientProvider>,
    )
  })
  return { onSaved }
}

it("TanStack Form + Zod 拦截空工单名称与空任务列表，不发请求并显示字段级错误", async () => {
  const createSpy = vi.spyOn(mountsService, "create")
  renderEditor()

  await waitFor(
    () => container?.querySelector("#mount-workflow")?.textContent?.includes("标准单级审批流程") ?? false,
  )

  await click(buttonByText("保存草稿", container!))
  await waitFor(() => Boolean(container?.querySelector("#mount-title-error")))
  expect(container?.querySelector("#mount-title-error")?.textContent).toContain("请填写工单名称")
  expect(container?.textContent).toContain("请至少添加一个工单子任务")
  expect(createSpy).not.toHaveBeenCalled()
})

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

  await waitFor(
    () => container?.querySelector("#mount-workflow")?.textContent?.includes("标准单级审批流程") ?? false,
  )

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
  mockCascadingRacks(racks)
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

  await waitFor(
    () => container?.querySelector("#mount-workflow")?.textContent?.includes("标准单级审批流程") ?? false,
  )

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
  await waitFor(() => Boolean(document.querySelector('[role="dialog"] [aria-label="数据中心"]')))

  const rackDialog = document.querySelector('[role="dialog"]')!
  await selectCascadingRack(rackDialog, "A01")
  act(() => {
    setValue(rackDialog.querySelector<HTMLInputElement>('input[type="number"]')!, "3")
  })
  await waitFor(() => {
    const addBtn = buttonContaining("添加机柜", rackDialog)
    return Boolean(addBtn && !addBtn.hasAttribute("disabled"))
  })
  await click(buttonContaining("添加机柜", rackDialog))

  await waitFor(() => Boolean(rackDialog.querySelector('[aria-label="目标机柜 2"]')))
  await selectCascadingRack(rackDialog, "B01")
  act(() => {
    setValue(rackDialog.querySelector<HTMLInputElement>('input[type="number"]')!, "11")
  })
  await waitFor(() => {
    const addBtn = buttonContaining("添加机柜", rackDialog)
    return Boolean(addBtn && !addBtn.hasAttribute("disabled"))
  })
  await click(buttonContaining("添加机柜", rackDialog))

  await waitFor(() => Boolean(rackDialog.querySelector('[aria-label="目标机柜 3"]')))
  await selectCascadingRack(rackDialog, "C01")
  act(() => {
    setValue(rackDialog.querySelector<HTMLInputElement>('input[type="number"]')!, "1")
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
  await waitFor(() => Boolean(dialogEl.querySelector('[role="alert"]')))
  const retryBtn = [...dialogEl.querySelectorAll("button")].find((b) =>
    /重试|刷新|重新/.test(b.textContent ?? ""),
  )
  await click(retryBtn)

  await selectOption(dialogEl.querySelector<HTMLElement>('[aria-label="目标子网"]'), "生产管理网")

  const startLabel = [...dialogEl.querySelectorAll("label")].find((l) =>
    l.textContent?.includes("起始"),
  )
  const startIpInput = dialogEl.querySelector<HTMLInputElement>(`[id="${startLabel!.htmlFor}"]`)!
  act(() => {
    setValue(startIpInput, "10.20.0.10")
  })
  await click(buttonByText("应用 IP 计划", dialogEl))
  await waitFor(() => !document.querySelector('[role="dialog"]'))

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
}, 15000)

it("按审批流程模板过滤可用任务插件，并自动套用及确认替换预设任务蓝图", async () => {
  const tplA: WorkflowTemplate = {
    id: "wf-a",
    code: "mount-and-manual",
    name: "上架+复核模板",
    description: "",
    task_types: ["device.mount", "generic.manual"],
    approval_mode: "single",
    approval_steps: [{ step_order: 1, step_name: "初审", mode: "single", approver_roles: [] }],
    default_tasks: [
      { task_type: "device.mount", stage_order: 1, title: "Wave 1 预置上架" },
      {
        task_type: "generic.manual",
        stage_order: 2,
        title: "Wave 2 预置通电检查",
        instructions: "核验电源线缆",
        items: [{ item_key: "pwr", label: "双路冗余在线", required: true }],
      },
    ],
    auto_execute: false,
    auto_accept: false,
    is_builtin: false,
    is_enabled: true,
    created_at: "2026-11-25T10:00:00Z",
    updated_at: "2026-11-25T10:00:00Z",
  }
  const tplB: WorkflowTemplate = {
    ...tplA,
    id: "wf-b",
    code: "relocate-only",
    name: "仅迁柜免审批模板",
    task_types: ["device.relocate"],
    approval_mode: "none",
    approval_steps: [],
    default_tasks: [
      { task_type: "device.relocate", stage_order: 1, title: "Wave 1 预置主机迁柜" },
    ],
  }

  vi.spyOn(mountsService, "workflows").mockResolvedValue(ok([tplA, tplB]))
  renderEditor()

  const hasInputValue = (val: string) =>
    [...container!.querySelectorAll("input")].some((i) => i.value === val)
  await waitFor(() => hasInputValue("Wave 2 预置通电检查"))
  expect(hasInputValue("Wave 1 预置上架")).toBe(true)
  expect(container!.textContent).toContain("+ 设备上架")
  expect(container!.textContent).toContain("+ 通用人工检查")
  expect(container!.textContent).not.toContain("+ 调整主机位置")

  // Switching to tplB prompts via ConfirmDialog before replacing existing tasks.
  await selectOption(container!.querySelector<HTMLElement>("#mount-workflow"), "仅迁柜免审批模板")
  await waitFor(() => Boolean(buttonByText("套用蓝图")))
  await click(buttonByText("套用蓝图"))

  await waitFor(() => hasInputValue("Wave 1 预置主机迁柜"))
  expect(hasInputValue("Wave 2 预置通电检查")).toBe(false)
  expect(container!.textContent).toContain("+ 调整主机位置")
  expect(container!.textContent).not.toContain("+ 设备上架")
  expect(container!.textContent).toContain("免审批（提交即通过）")
})

it("支持在草稿中按蓝图执行角色过滤候选执行人并完成一键批量派单与提交", async () => {
  const wfDispatch: WorkflowTemplate = {
    ...defaultWorkflow,
    id: "wf-dispatch",
    code: "dispatch-preset",
    name: "双人分工蓝图",
    task_types: ["generic.manual"],
    default_tasks: [
      {
        task_type: "generic.manual",
        stage_order: 1,
        title: "Wave 1 机房巡检",
        executor_roles: ["dc-ops"],
        items: [{ item_key: "pwr", label: "电源复核", required: true }],
      },
      {
        task_type: "generic.manual",
        stage_order: 2,
        title: "Wave 2 通用确认",
        executor_roles: [],
        items: [{ item_key: "doc", label: "变更归档", required: true }],
      },
    ],
  }
  vi.spyOn(mountsService, "workflows").mockResolvedValue(ok([wfDispatch]))
  vi.spyOn(mountsService, "executors").mockResolvedValue(
    fromPage(
      [
        { id: "u-ops", username: "zhangsan", nickname: "张三", email: "z@ex.com", roles: ["dc-ops"] },
        { id: "u-net", username: "lisi", nickname: "李四", email: "l@ex.com", roles: ["net-ops"] },
      ],
      1,
      200,
    ),
  )

  let captured: WorkOrderCommand | undefined
  vi.spyOn(mountsService, "create").mockImplementation(async (body) => {
    captured = body
    return ok({ id: "o-new" } as MountOrder)
  })

  renderEditor()

  await waitFor(() => Boolean(container!.querySelector('[aria-label="任务 1 执行人"]')))
  const task1Trigger = container!.querySelector<HTMLElement>('[aria-label="任务 1 执行人"]')!

  // Task 1 restricted to dc-ops -> excludes 李四 (net-ops)
  await click(task1Trigger)
  await waitFor(() => document.querySelectorAll('[role="option"]').length === 2)
  const task1OptionLabels = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(
    (o) => o.textContent?.trim(),
  )
  expect(task1OptionLabels).toEqual(["待认领池（不指定）", "张三 (zhangsan)"])
  await click(document.querySelectorAll<HTMLElement>('[role="option"]')[0])

  // Batch assign 李四 (net-ops) -> skips Task 1, assigns Task 2!
  await selectOption(container!.querySelector<HTMLElement>("#batch-assignee"), "李四 (lisi)")
  expect(notify.info).toHaveBeenCalledWith(expect.stringContaining("已排除 1 个"))
  expect(
    container!.querySelector<HTMLElement>('[aria-label="任务 2 执行人"]')?.textContent,
  ).toContain("李四 (lisi)")

  // Manually assign 张三 to Task 1
  await selectOption(task1Trigger, "张三 (zhangsan)")
  act(() => {
    setValue(container!.querySelector<HTMLInputElement>("#mount-title")!, "分工测试工单")
  })
  await click(buttonByText("保存草稿", container!))
  await waitFor(() => Boolean(captured))

  expect(captured?.tasks?.[0]).toMatchObject({
    executor_roles: ["dc-ops"],
    assignee_id: "u-ops",
  })
  expect(captured?.tasks?.[1]).toMatchObject({
    executor_roles: [],
    assignee_id: "u-net",
  })
})

it("快速选设备弹窗支持按所在机柜与安全域筛选，并以型号与SN替代DEV编码展示", async () => {
  const devicesSpy = vi
    .spyOn(mountsService, "devices")
    .mockImplementation(async ({ page = 1, page_size = 25 } = {}) =>
      fromPage(
        [
          {
            ...stockDevices[0],
            asset_code: "DEV-INTERNAL-000",
            manufacturer_name: "Inspur",
            model_name: "NF5280M6",
            serial_number: "SN-INSPUR-01",
          },
        ],
        page,
        page_size,
      ),
    )
  mockCascadingRacks(racks.map((r) => ({ ...r, security_zone_name: "核心生产安全域" })))

  renderEditor()
  await waitFor(() => Boolean(container?.querySelector("#mount-workflow")))
  await click(buttonContaining("调整主机位置"))
  await click(buttonByText("添加设备", container!))

  await waitFor(() =>
    Boolean(
      document.querySelector('[aria-label="按机柜筛选"]') &&
        document.querySelector('[role="dialog"]')?.textContent?.includes("Inspur NF5280M6"),
    ),
  )
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain("Inspur NF5280M6")
  expect(dialog.textContent).toContain("SN: SN-INSPUR-01")
  expect(dialog.textContent).not.toContain("DEV-INTERNAL-000")

  await click(dialog.querySelector<HTMLElement>('[aria-label="按机柜筛选"]'))
  await waitFor(() => Boolean(document.querySelector('[aria-label="数据中心"]')))
  await selectCascadingRack(document, "B01")
  await selectOption(dialog.querySelector<HTMLElement>('[aria-label="按安全域筛选"]'), "核心生产安全域")

  await waitFor(() =>
    devicesSpy.mock.calls.some(
      ([params]) =>
        params?.rack_id === "rack-b" &&
        params?.security_zone_id === "zone-prod" &&
        params?.task_type === "device.relocate",
    ),
  )
})

it("续保撞单后可保留合同条款并仅重试剩余设备", async () => {
  const [a,b]=stockDevices
  const warranty={months:24,provider:"原厂维保"}
  const create=vi.spyOn(mountsService,"create").mockRejectedValueOnce({
    isAxiosError:true,response:{status:409,data:{message:"已有续保工单",data:[{code:"RENEWAL_IN_PROGRESS",device_id:a.id,message:"设备已在办理"}]}},
  }).mockResolvedValueOnce(ok({id:"renewal",version:1} as MountOrder))
  renderEditor([{id:crypto.randomUUID(),task_type:"device.warranty",title:"批量续保",stage_order:1,sequence:1,payload:{warranty,items:[{device_id:a.id},{device_id:b.id}]}}])
  await waitFor(()=>Boolean(container?.querySelector("#mount-workflow")?.textContent?.includes("标准单级审批流程")))
  act(()=>setValue(container!.querySelector("#mount-title")!, "续保工单"))
  await click(buttonByText("保存草稿",container!))
  await waitFor(()=>Boolean(buttonByText("移除已在办理的设备",container!)))
  await click(buttonByText("移除已在办理的设备",container!))
  await click(buttonByText("保存草稿",container!))
  await waitFor(()=>create.mock.calls.length===2)
  expect(create.mock.calls[1][0].tasks?.[0].payload).toMatchObject({warranty,items:[{device_id:b.id}]})
})
