// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { ConfirmProvider } from "@/components/common/confirm-dialog"
import { notify } from "@/lib/notify"
import type { Envelope } from "@/services/types"
import {
  mountsService,
  type MountFact,
  type MountOrderDetail,
} from "@/services/work-orders"
import MountOrderDetailPage from "./detail"

const grantedPermissions = new Set<string>()

vi.mock("@/stores/auth-context", () => ({
  useAuth: () => ({
    can: (code: string) => grantedPermissions.has(code),
    user: { id: "operator-1" },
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
