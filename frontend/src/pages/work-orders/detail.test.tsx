// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { ConfirmProvider } from "@/components/common/confirm-dialog"
import { notify } from "@/lib/notify"
import type { Envelope, RoleRef } from "@/services/types"
import {
  mountsService,
  type MountFact,
  type MountOrderDetail,
} from "@/services/work-orders"
import MountOrderDetailPage from "./detail"

const grantedPermissions = new Set<string>()
let mockAuthUser: { id: string; roles?: RoleRef[]; is_admin?: boolean } = {
  id: "operator-1",
}

vi.mock("@/stores/auth-context", () => ({
  useAuth: () => ({
    can: (code: string) => grantedPermissions.has(code),
    user: mockAuthUser,
  }),
}))

vi.mock("@/lib/notify", () => ({
  notify: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}))

function ok<T>(data: T): Envelope<T> {
  return { data, code: 200000, message: "ok", request_id: "test", timestamp: 0 }
}

function setValue(
  element: HTMLSelectElement | HTMLTextAreaElement | HTMLInputElement,
  value: string,
) {
  const prototype =
    element instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value)
  element.dispatchEvent(new Event("input", { bubbles: true }))
  element.dispatchEvent(new Event("change", { bubbles: true }))
}

function buttonByText(label: string, scope: ParentNode = document) {
  return [...scope.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  )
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
  await waitFor(() =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].some((el) =>
      el.textContent?.includes(labelSnippet),
    ),
  )
  const opt = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
    el.textContent?.includes(labelSnippet),
  )
  await click(opt)
}

function makeOrderDetail(overrides?: Partial<MountOrderDetail>): MountOrderDetail {
  const at = "2026-11-24T10:00:00Z"
  return {
    id: "order-1",
    number: "WO-2026-101",
    order_kind: "multi_task",
    title: "跨区迁柜与改IP联合作业",
    notes: "",
    workflow_template_id: "wf-default",
    workflow_snapshot: {
      id: "wf-default",
      code: "default-standard",
      name: "标准单级审批流程",
      description: "",
      task_types: ["device.relocate", "device.management_ip"],
      approval_mode: "single",
      approval_steps: [
        { step_order: 1, step_name: "工单资源审批", mode: "single", approver_roles: [] },
      ],
      auto_execute: false,
      auto_accept: false,
      is_builtin: true,
      is_enabled: true,
      created_at: at,
      updated_at: at,
    },
    state: "executing",
    reservation_expires_at: "2026-11-25T10:00:00Z",
    created_by: "planner-1",
    started_at: at,
    created_at: at,
    updated_at: at,
    version: 7,
    tasks: [
      {
        id: "task-1",
        order_id: "order-1",
        task_type: "device.relocate",
        stage_order: 1,
        sequence: 1,
        title: "Wave 1 主机搬迁",
        state: "ready",
        payload: {
          items: [{ device_id: "dev-1", rack_id: "rack-b", start_unit: 5, height_u: 2 }],
        },
        created_at: at,
        updated_at: at,
      },
      {
        id: "task-2",
        order_id: "order-1",
        task_type: "device.management_ip",
        stage_order: 2,
        sequence: 2,
        title: "Wave 2 管理网段切换",
        state: "pending",
        payload: {
          items: [
            {
              device_id: "dev-1",
              addresses: [
                {
                  subnet_id: "sub-1",
                  subnet_name: "新管理网",
                  address: "10.20.0.88",
                  role: "primary_management",
                },
              ],
              release_address_ids: [],
            },
          ],
        },
        created_at: at,
        updated_at: at,
      },
    ],
    approval_steps: [
      {
        id: "step-1",
        order_id: "order-1",
        step_order: 1,
        step_name: "工单资源审批",
        mode: "single",
        approver_roles: [],
        state: "approved",
        acted_by: "approver-1",
        acted_at: at,
        comment: "同意预占",
        created_at: at,
      },
    ],
    actions: [],
    latest_facts: [],
    preview: {
      ready: true,
      issues: [],
      tasks: [
        {
          task_id: "task-1",
          task_type: "device.relocate",
          stage_order: 1,
          sequence: 1,
          title: "Wave 1 主机搬迁",
          state: "ready",
          item_count: 1,
          ready: true,
          issues: [],
          summary_lines: ["DEV-1 从 A01 迁移至 B01 U5-U6"],
          wave_locked: false,
          can_cancel: true,
          cross_zone_moved: true,
        },
        {
          task_id: "task-2",
          task_type: "device.management_ip",
          stage_order: 2,
          sequence: 2,
          title: "Wave 2 管理网段切换",
          state: "pending",
          item_count: 1,
          ready: true,
          issues: [],
          summary_lines: ["DEV-1 分配 10.20.0.88"],
          wave_locked: true,
          can_cancel: true,
        },
      ],
    },
    device_context: {
      "dev-1": {
        id: "dev-1",
        asset_code: "DEV-1",
        serial_number: "SN-1",
        model_name: "2U 服务器",
        height_u: 2,
        lifecycle_state: "mounted",
        rack_id: "rack-a",
        rack_path: "中心 / 机房 / A01",
        start_unit: 1,
        version: 1,
      },
    },
    ...overrides,
  }
}

let container: HTMLDivElement | null = null
let root: ReturnType<typeof createRoot> | null = null

beforeEach(() => {
  vi.restoreAllMocks()
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  grantedPermissions.clear()
  mockAuthUser = { id: "operator-1" }
  vi.mocked(notify.success).mockClear()
  vi.mocked(notify.error).mockClear()
  vi.spyOn(mountsService, "history").mockResolvedValue(
    ok({ items: [], page: 1, page_size: 25, total: 0 }),
  )
  vi.spyOn(mountsService, "facts").mockResolvedValue(
    ok({ items: [], page: 1, page_size: 25, total: 0 }),
  )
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

function renderDetail() {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => {
    root!.render(
      <QueryClientProvider client={client}>
        <ConfirmProvider>
          <MemoryRouter initialEntries={["/work-orders/order-1"]}>
            <Routes>
              <Route path="/work-orders/:id" element={<MountOrderDetailPage />} />
            </Routes>
          </MemoryRouter>
        </ConfirmProvider>
      </QueryClientProvider>,
    )
  })
}

it("按波次门控锁住第 2 波次，仅允许对已就绪波次逐项登记 task_id + subject_key 结果", async () => {
  grantedPermissions.add("work-orders:execute")
  let order = makeOrderDetail()
  vi.spyOn(mountsService, "detail").mockImplementation(async () => ok(order))

  const actSpy = vi.spyOn(mountsService, "act").mockImplementation(async (_id, _action, input) => {
    const newFacts: MountFact[] = (input.facts ?? []).map((f, idx) => ({
      id: "fact-" + (idx + 1),
      order_id: order.id,
      task_id: f.task_id,
      device_id: f.device_id ?? null,
      subject_key: f.subject_key,
      outcome: f.outcome,
      evidence: f.evidence,
      network_verified: f.network_verified,
      effective_at: f.effective_at,
      recorded_by: "operator-1",
      recorded_at: "2026-11-24T10:15:00Z",
      is_latest: true,
    }))
    order = makeOrderDetail({
      version: 8,
      latest_facts: newFacts,
      tasks: order.tasks.map((t) =>
        t.id === "task-1"
          ? { ...t, state: "completed" }
          : { ...t, state: "ready" },
      ),
    })
    return ok(order)
  })

  renderDetail()

  await waitFor(() => container!.textContent?.includes("Wave 1 主机搬迁") ?? false)
  expect(container!.textContent).toContain("跨区迁移")
  expect(container!.textContent).toContain("等待前置波次")

  // Only Wave 1 is unlocked, so exactly 1 per-item record button exists
  const recordButtons = [...container!.querySelectorAll("button")].filter(
    (b) => b.textContent?.trim() === "登记结果",
  )
  expect(recordButtons).toHaveLength(1)

  await click(recordButtons[0])
  await waitFor(() => Boolean(document.querySelector('[role="dialog"]')))

  const dialog = document.querySelector('[role="dialog"]')!
  const textarea = dialog.querySelector("textarea") as HTMLTextAreaElement
  const checkbox =
    dialog.querySelector<HTMLElement>('input[type="checkbox"]') ??
    dialog.querySelector<HTMLElement>('[role="checkbox"]')
  await act(async () => {
    setValue(textarea, "已完成跨区机柜上架搬迁")
  })
  await click(checkbox)

  await waitFor(() => {
    const submit = buttonByText("保存现场结果", dialog)
    return Boolean(submit && !submit.disabled)
  })
  await click(buttonByText("保存现场结果", dialog))

  await waitFor(() => actSpy.mock.calls.length === 1)
  expect(actSpy).toHaveBeenCalledWith(
    "order-1",
    "execution",
    expect.objectContaining({
      expected_version: 7,
      facts: [
        expect.objectContaining({
          task_id: "task-1",
          device_id: "dev-1",
          subject_key: "dev-1",
          outcome: "relocated",
          evidence: "已完成跨区机柜上架搬迁",
        }),
      ],
    }),
    expect.any(String),
  )
  await waitFor(() => container!.textContent?.includes("现场迁柜完成") ?? false)
})

it("支持通过二次确认与原因弹窗对可撤销子任务执行局部撤销", async () => {
  grantedPermissions.add("work-orders:cancel")
  let order = makeOrderDetail()
  vi.spyOn(mountsService, "detail").mockImplementation(async () => ok(order))

  const cancelTaskSpy = vi
    .spyOn(mountsService, "cancelTask")
    .mockImplementation(async (_orderId, taskId, body) => {
      order = makeOrderDetail({
        version: 8,
        tasks: order.tasks.map((t) =>
          t.id === taskId
            ? { ...t, state: "canceled", cancel_reason: body.reason ?? "" }
            : t,
        ),
      })
      return ok(order)
    })

  renderDetail()

  await waitFor(() => container!.textContent?.includes("Wave 2 管理网段切换") ?? false)
  const cancelButtons = [...container!.querySelectorAll("button")].filter(
    (b) => b.textContent?.trim() === "撤销此任务",
  )
  expect(cancelButtons).toHaveLength(2)

  // Cancel Wave 2 (task-2)
  await click(cancelButtons[1])
  await waitFor(() => Boolean(buttonByText("继续撤销")))
  await click(buttonByText("继续撤销"))

  await waitFor(() => Boolean(buttonByText("撤销子任务")))
  const dialog = document.querySelector('[role="dialog"]')!
  const reasonArea = dialog.querySelector("textarea") as HTMLTextAreaElement
  act(() => {
    setValue(reasonArea, "变更窗口缩短，暂缓切换管理网段")
  })
  await waitFor(() => {
    const btn = buttonByText("撤销子任务", dialog)
    return Boolean(btn && !btn.disabled)
  })
  await click(buttonByText("撤销子任务", dialog))

  await waitFor(() => cancelTaskSpy.mock.calls.length === 1)
  expect(cancelTaskSpy).toHaveBeenCalledWith(
    "order-1",
    "task-2",
    expect.objectContaining({
      expected_version: 7,
      reason: "变更窗口缩短，暂缓切换管理网段",
    }),
    expect.any(String),
  )
  expect(notify.success).toHaveBeenCalledWith("子任务已撤销")
})

it("展示第 1 步预占标签与第 2 步多角色会签进度，并提交选定 role_code", async () => {
  grantedPermissions.add("work-orders:approve")
  mockAuthUser = {
    id: "ops-user-1",
    roles: [
      { id: "r1", code: "role-ops", name: "运维主管" },
      { id: "r2", code: "role-sec", name: "安全审校" },
    ],
  }
  const at = "2026-11-25T10:00:00Z"
  const order = makeOrderDetail({
    state: "submitted",
    submitted_by: "planner-99",
    reserved_at: at,
    reservation_expires_at: "2026-11-26T10:00:00Z",
    workflow_snapshot: {
      id: "wf-2",
      code: "two-step-all",
      name: "两级会签审批流",
      description: "",
      task_types: ["device.relocate", "device.management_ip"],
      approval_mode: "all",
      approval_steps: [
        { step_order: 1, step_name: "资源初审", mode: "single", approver_roles: ["mount-approver"] },
        { step_order: 2, step_name: "运维安全会签", mode: "all", approver_roles: ["role-ops", "role-sec"] },
      ],
      auto_execute: true,
      auto_accept: false,
      is_builtin: false,
      is_enabled: true,
      created_at: at,
      updated_at: at,
    },
    approval_steps: [
      {
        id: "step-1",
        order_id: "order-1",
        step_order: 1,
        step_name: "资源初审",
        mode: "single",
        approver_roles: ["mount-approver"],
        state: "approved",
        acted_by: "approver-1",
        acted_by_name: "李初审",
        acted_at: at,
        comment: "同意预占",
        created_at: at,
        decisions: [
          {
            id: "dec-1",
            order_id: "order-1",
            step_id: "step-1",
            step_order: 1,
            actor_id: "approver-1",
            actor_name: "李初审",
            role_code: "mount-approver",
            decision: "approved",
            comment: "同意预占",
            created_at: at,
          },
        ],
      },
      {
        id: "step-2",
        order_id: "order-1",
        step_order: 2,
        step_name: "运维安全会签",
        mode: "all",
        approver_roles: ["role-ops", "role-sec"],
        state: "pending",
        created_at: at,
        decisions: [
          {
            id: "dec-2",
            order_id: "order-1",
            step_id: "step-2",
            step_order: 2,
            actor_id: "sec-user-1",
            actor_name: "王安全",
            role_code: "role-sec",
            decision: "approved",
            comment: "安全策略已复核",
            created_at: at,
          },
        ],
      },
    ],
  })

  vi.spyOn(mountsService, "detail").mockResolvedValue(ok(order))
  const actSpy = vi.spyOn(mountsService, "act").mockResolvedValue(ok(order))

  renderDetail()
  await waitFor(() => container!.textContent?.includes("第 1 步已预占资源") ?? false)
  expect(buttonByText("延长预占", container!)).toBeTruthy()
  expect(buttonByText("批准通过", container!)).toBeTruthy()

  // Switch to approvals tab to inspect live preview & cosign progress.
  const approvalsTab = [...container!.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("审批步骤"),
  )
  await click(approvalsTab)
  await waitFor(() => container!.textContent?.includes("已签 1/2") ?? false)
  expect(container!.textContent).toContain("王安全")
  expect(container!.textContent).toContain("安全策略已复核")

  // Approve and verify selected unsatisfied role_code is submitted.
  await click(buttonByText("批准通过", container!))
  await waitFor(() => Boolean(document.querySelector('[role="dialog"]')))
  const dialog = document.querySelector('[role="dialog"]')!
  const roleTrigger = dialog.querySelector<HTMLElement>('[aria-label="代表审批角色"]')!
  expect(roleTrigger.textContent).toContain("运维主管 (role-ops)")
  await click(roleTrigger)
  await waitFor(() => document.querySelectorAll('[role="option"]').length === 1)
  const roleOptionsText = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(
    (o) => o.textContent?.trim(),
  )
  expect(roleOptionsText).toEqual(["运维主管 (role-ops)"])
  await click(document.querySelector<HTMLElement>('[role="option"]'))
  await click(buttonByText("批准并预占", dialog))

  await waitFor(() => actSpy.mock.calls.length === 1)
  expect(actSpy).toHaveBeenCalledWith(
    "order-1",
    "approve",
    expect.objectContaining({
      expected_version: 7,
      role_code: "role-ops",
    }),
    expect.any(String),
  )
})

it("支持待认领任务认领、锁定非执行人、快捷派单及执行人不可自验保护", async () => {
  grantedPermissions.add("work-orders:execute")
  grantedPermissions.add("work-orders:plan")
  grantedPermissions.add("work-orders:accept")
  mockAuthUser = {
    id: "exec-1",
    roles: [{ id: "r-ops", code: "dc-ops", name: "机房现场" }],
  }

  vi.spyOn(mountsService, "executors").mockResolvedValue(
    ok({
      items: [
        { id: "exec-1", username: "ops1", nickname: "张三", email: "o1@ex.com", roles: ["dc-ops"] },
        { id: "exec-2", username: "ops2", nickname: "李四", email: "o2@ex.com", roles: ["dc-ops"] },
      ],
      page: 1,
      page_size: 200,
      total: 2,
    }),
  )

  const base = makeOrderDetail()
  let order = makeOrderDetail({
    state: "executing",
    preview: {
      ...base.preview,
      tasks: base.preview.tasks.map((tp) => ({ ...tp, wave_locked: false })),
    },
    tasks: [
      { ...base.tasks[0], assignee_id: null, executor_roles: ["dc-ops"] },
      {
        ...base.tasks[1],
        assignee_id: "exec-9",
        assignee_name: "王五",
        executor_roles: ["net-ops"],
      },
    ],
  })
  vi.spyOn(mountsService, "detail").mockImplementation(async () => ok(order))
  const claimSpy = vi
    .spyOn(mountsService, "claimTask")
    .mockImplementation(async () => {
      order = {
        ...order,
        version: order.version + 1,
        tasks: [
          { ...order.tasks[0], assignee_id: "exec-1", assignee_name: "张三" },
          order.tasks[1],
        ],
      }
      return ok(order)
    })
  const assignSpy = vi.spyOn(mountsService, "act").mockResolvedValue(ok(order))

  renderDetail()
  await waitFor(() => Boolean(buttonByText("认领任务", container!)))
  expect(container!.textContent).toContain("执行人：王五")
  expect(container!.textContent).toContain("已指派给 王五")
  expect(buttonByText("快捷派单", container!)).toBeTruthy()

  // Claim Wave 1 unassigned task
  await click(buttonByText("认领任务", container!))
  await waitFor(() => claimSpy.mock.calls.length === 1)
  expect(claimSpy).toHaveBeenCalledWith(
    "order-1",
    "task-1",
    { expected_version: 7 },
    expect.any(String),
  )

  // Batch dispatch via header button
  await click(buttonByText("快捷派单", container!))
  await waitFor(() => Boolean(document.querySelector('[role="dialog"]')))
  const dialog = document.querySelector('[role="dialog"]')!
  const assignTrigger = dialog.querySelector<HTMLElement>('[aria-label="执行人"]')!
  await selectOption(assignTrigger, "李四 (ops2)")
  await click(buttonByText("确认派单", dialog))
  await waitFor(() => assignSpy.mock.calls.length === 1)
  expect(assignSpy).toHaveBeenCalledWith(
    "order-1",
    "assign",
    expect.objectContaining({ assignee_id: "exec-2" }),
    expect.any(String),
  )

  // Anti-self-acceptance hint in acceptance_pending
  order = makeOrderDetail({
    state: "acceptance_pending",
    acceptance_submitted_by: "exec-1",
  })
  await act(async () => {
    await root!.unmount()
    root = null
    container?.remove()
  })
  renderDetail()
  await waitFor(() => container!.textContent?.includes("执行人不可自验") ?? false)
  expect(buttonByText("验收并归档", container!)).toBeUndefined()
})

it("展示四步流程进度条、丰富执行上下文及自动执行任务状态", async () => {
  grantedPermissions.add("work-orders:execute")
  mockAuthUser = { id: "ops-user-1" }

  const at = "2026-11-25T10:00:00Z"
  const order = makeOrderDetail({
    state: "executing",
    creator_name: "陈发起",
    approved_by_name: "李确认",
    approved_at: at,
    rack_context: {
      "rack-b": {
        id: "rack-b",
        name: "B01",
        path: "中心 / 二期机房 / B01",
        height_u: 42,
        free_units: 30,
        security_zone_id: "zone-b",
        security_zone_name: "核心生产区",
        active: true,
      },
    },
    subnet_context: {
      "sub-1": {
        id: "sub-1",
        network_scope_id: "scope-1",
        cidr: "10.20.0.0/24",
        name: "核心管理网",
        gateway: "10.20.0.1",
        vlan_id: 120,
        usage_type: "bmc",
        is_allocatable: true,
        security_zone_id: "zone-b",
        status: 1,
        version: 1,
        created_at: at,
        updated_at: at,
      },
    },
    tasks: [
      {
        id: "task-auto-1",
        order_id: "order-1",
        task_type: "device.warranty",
        stage_order: 1,
        sequence: 1,
        title: "Wave 1 维保自动续期",
        state: "completed",
        execution_mode: "auto",
        auto_exec_status: "succeeded",
        payload: {
          warranty: { months: 36, provider: "原厂维保" },
          items: [{ device_id: "dev-1" }],
        },
        created_at: at,
        updated_at: at,
      },
      {
        ...makeOrderDetail().tasks[0],
        state: "ready",
        execution_mode: "manual",
      },
      {
        ...makeOrderDetail().tasks[1],
        state: "ready",
        execution_mode: "manual",
      },
    ],
    preview: {
      ready: true,
      issues: [],
      tasks: [
        {
          task_id: "task-auto-1",
          task_type: "device.warranty",
          stage_order: 1,
          sequence: 1,
          title: "Wave 1 维保自动续期",
          state: "completed",
          item_count: 1,
          ready: true,
          issues: [],
          summary_lines: [],
          wave_locked: false,
          can_cancel: false,
        },
        ...makeOrderDetail().preview.tasks.map((tp) => ({ ...tp, wave_locked: false })),
      ],
    },
  })

  vi.spyOn(mountsService, "detail").mockResolvedValue(ok(order))
  renderDetail()

  await waitFor(() => container!.textContent?.includes("1. 工单创建人") ?? false)
  expect(container!.textContent).toContain("陈发起")
  expect(container!.textContent).toContain("2. 允许执行确认人")
  expect(container!.textContent).toContain("李确认")
  expect(container!.textContent).toContain("系统自动执行")
  expect(container!.textContent).toContain("自动执行完成")
  expect(container!.textContent).toContain("中心 / 二期机房 / B01")
  expect(container!.textContent).toContain("核心管理网 (10.20.0.0/24 · VLAN 120)")
})

it("支持三视角切换、以设备型号和SN替代DEV编码及裸UUID，并支持执行人逐条行内完成报工", async () => {
  grantedPermissions.add("work-orders:execute")
  mockAuthUser = { id: "exec-field-1" }

  const at = "2026-11-26T09:00:00Z"
  let order = makeOrderDetail({
    state: "executing",
    warehouse_context: { "wh-uuid-001": "一号核心备件库" },
    device_context: {
      "dev-1": {
        id: "dev-1",
        asset_code: "DEV-20269999",
        serial_number: "SN-R760-88A",
        manufacturer_name: "Dell",
        model_name: "PowerEdge R760",
        height_u: 2,
        lifecycle_state: "in_service",
        rack_id: "rack-a",
        rack_path: "中心 / 机房 / A01",
        start_unit: 11,
        version: 1,
      },
    },
    tasks: [
      {
        id: "task-off-1",
        order_id: "order-1",
        task_type: "device.offboard",
        stage_order: 1,
        sequence: 1,
        title: "Wave 1 退网下线回库",
        state: "ready",
        execution_mode: "manual",
        payload: {
          destination: { warehouse_id: "wh-uuid-001", bin_id: null },
          items: [{ device_id: "dev-1" }],
        },
        created_at: at,
        updated_at: at,
      },
    ],
    preview: {
      ready: true,
      issues: [],
      tasks: [
        {
          task_id: "task-off-1",
          task_type: "device.offboard",
          stage_order: 1,
          sequence: 1,
          title: "Wave 1 退网下线回库",
          state: "ready",
          item_count: 1,
          ready: true,
          issues: [],
          summary_lines: ["Dell PowerEdge R760 (SN: SN-R760-88A): 退网下线并回库"],
          wave_locked: false,
          can_cancel: true,
        },
      ],
    },
  })

  vi.spyOn(mountsService, "detail").mockImplementation(async () => ok(order))
  const actSpy = vi.spyOn(mountsService, "act").mockImplementation(async (_id, _action, input) => {
    const f = input.facts?.[0]
    if (f) {
      order = {
        ...order,
        version: order.version + 1,
        latest_facts: [
          {
            id: "fact-inline-1",
            order_id: order.id,
            task_id: f.task_id,
            device_id: f.device_id ?? null,
            subject_key: f.subject_key,
            outcome: f.outcome,
            evidence: f.evidence,
            network_verified: f.network_verified,
            effective_at: f.effective_at,
            recorded_by: "exec-field-1",
            recorded_at: at,
            is_latest: true,
          },
        ],
      }
    }
    return ok(order)
  })

  renderDetail()

  await waitFor(() => container!.textContent?.includes("Dell PowerEdge R760") ?? false)
  expect(container!.textContent).toContain("SN: SN-R760-88A")
  expect(container!.textContent).toContain("一号核心备件库")
  expect(container!.textContent).not.toContain("DEV-20269999")
  expect(container!.textContent).not.toContain("wh-uuid-001")

  // Inline one-by-one completion without opening modal dialog
  const inlineBtn = [...container!.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("完成此项"),
  )
  await click(inlineBtn)
  await waitFor(() => Boolean(buttonByText("确认提交此项", container!)))
  await click(buttonByText("确认提交此项", container!))

  await waitFor(() => actSpy.mock.calls.length === 1)
  expect(actSpy).toHaveBeenCalledWith(
    "order-1",
    "execution",
    expect.objectContaining({
      facts: [
        expect.objectContaining({
          task_id: "task-off-1",
          device_id: "dev-1",
          outcome: "powered_off",
        }),
      ],
    }),
    expect.any(String),
  )

  // Switch to Approver perspective and verify Before -> After comparison
  const approverPerspectiveBtn = [...container!.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("审核人视角"),
  )
  await click(approverPerspectiveBtn)
  await waitFor(() => container!.textContent?.includes("涉及目标设备") ?? false)
  expect(container!.textContent).toContain("退网下线并回库至「一号核心备件库」")
})

it("现场登记弹窗通过 TanStack Form + Zod 拦截空核验说明与未勾选确认", async () => {
  grantedPermissions.add("work-orders:execute")
  const order = makeOrderDetail()
  vi.spyOn(mountsService, "detail").mockResolvedValue(ok(order))
  const actSpy = vi.spyOn(mountsService, "act").mockResolvedValue(ok(order))

  renderDetail()
  await waitFor(() => container!.textContent?.includes("Wave 1 主机搬迁") ?? false)

  const recordBtn = [...container!.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "登记结果",
  )
  await click(recordBtn)
  await waitFor(() => Boolean(document.querySelector('[role="dialog"]')))
  const dialog = document.querySelector('[role="dialog"]')!

  await click(buttonByText("保存现场结果", dialog))
  await waitFor(() => dialog.textContent?.includes("请填写现场核验说明") ?? false)
  expect(dialog.textContent).toContain("请先勾选确认现场核对结果真实有效")
  expect(actSpy).not.toHaveBeenCalled()
})

it("错位盘执行时必须选择处理方式并复扫，随后将两项随现场记录提交", async () => {
  grantedPermissions.add("work-orders:execute")
  const order = makeOrderDetail()
  order.tasks = [{
    ...order.tasks[0],
    task_type: "generic.manual",
    title: "核实并处理盘点差异",
    payload: { items: [{ item_key: "disk-1", label: "硬盘 A", required: true, correction_mode: "return_or_transfer", description: "账面：A；实盘：B" }] },
  }]
  vi.spyOn(mountsService, "detail").mockResolvedValue(ok(order))
  const actSpy = vi.spyOn(mountsService, "act").mockResolvedValue(ok(order))
  renderDetail()
  await waitFor(() => Boolean(buttonByText("登记结果")))
  await click(buttonByText("登记结果"))
  const dialog = document.querySelector('[role="dialog"]')!
  expect(dialog.textContent).toContain("账面：A；实盘：B")
  expect(buttonByText("保存现场结果", dialog)?.disabled).toBe(true)
  const group = dialog.querySelector("fieldset")!
  await click([...group.querySelectorAll("label")].find(label => label.textContent?.includes("按实盘库位调拨")))
  await act(async () => {
    setValue(group.querySelector('input:not([type="radio"])')!, "DISK-A")
    setValue(dialog.querySelector("textarea")!, "核对实物标签")
  })
  await click(dialog.querySelector<HTMLElement>('input[type="checkbox"], [role="checkbox"]'))
  await click(buttonByText("保存现场结果", dialog))
  await waitFor(() => actSpy.mock.calls.length === 1)
  expect(actSpy.mock.calls[0][2].facts?.[0]).toMatchObject({
    subject_key: "disk-1", payload: { decision: "transfer", rescan: "DISK-A" },
  })
})
