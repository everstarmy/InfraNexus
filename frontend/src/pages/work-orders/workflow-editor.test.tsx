// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { notify } from "@/lib/notify"
import { optionsService } from "@/services/options"
import type { Envelope, RoleRef } from "@/services/types"
import { mountsService, type WorkflowTemplate, type WorkflowTemplateCommand } from "@/services/work-orders"
import WorkflowEditorPage from "./workflow-editor"

vi.mock("@/stores/auth-context", () => ({
  useAuth: () => ({
    can: (code: string) =>
      code === "work-orders:workflow:read" || code === "work-orders:workflow:manage",
    user: { id: "admin-1", is_admin: true },
  }),
}))

vi.mock("@/lib/notify", () => ({
  notify: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}))

function ok<T>(data: T): Envelope<T> {
  return { data, code: 200000, message: "ok", request_id: "test", timestamp: 0 }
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

let container: HTMLDivElement | null = null
let root: ReturnType<typeof createRoot> | null = null

beforeEach(() => {
  vi.restoreAllMocks()
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.mocked(notify.success).mockClear()
  vi.mocked(notify.error).mockClear()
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

it("设计两级会签审批流、启用自动流转并添加预设任务蓝图后提交", async () => {
  const roles: RoleRef[] = [
    { id: "r-ops", code: "role-ops", name: "运维主管" },
    { id: "r-net", code: "role-net", name: "网络审批" },
  ]
  vi.spyOn(optionsService, "roles").mockResolvedValue(ok(roles))

  let captured: WorkflowTemplateCommand | undefined
  const createdTpl: WorkflowTemplate = {
    id: "wf-created",
    code: "two-step-cosign",
    name: "两级会签自动化流",
    description: "",
    task_types: ["device.mount", "generic.manual"],
    approval_mode: "all",
    approval_steps: [],
    default_tasks: [],
    auto_execute: true,
    auto_accept: true,
    is_builtin: false,
    is_enabled: true,
    created_at: "2026-11-25T10:00:00Z",
    updated_at: "2026-11-25T10:00:00Z",
  }
  const createSpy = vi
    .spyOn(mountsService.workflowTemplates, "create")
    .mockImplementation(async (payload) => {
      captured = payload
      return ok(createdTpl)
    })

  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => {
    root!.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/work-orders/workflows/new"]}>
          <Routes>
            <Route path="/work-orders/workflows/new" element={<WorkflowEditorPage />} />
            <Route path="/work-orders/workflows/:id" element={<div>已保存</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  })

  await waitFor(() => container!.textContent?.includes("运维主管 (role-ops)") ?? false)

  act(() => {
    setValue(container!.querySelector<HTMLInputElement>("#wf-code")!, "two-step-cosign")
    setValue(container!.querySelector<HTMLInputElement>("#wf-name")!, "两级会签自动化流")
  })
  await selectOption(container!.querySelector<HTMLElement>("#wf-mode"), "多角色会签")

  // auto_execute defaults to true; ensure enabled and configure acceptor_roles before auto_accept hides it
  const switches = [...container!.querySelectorAll<HTMLElement>('[role="switch"]')]
  expect(switches).toHaveLength(2)
  if (switches[0].getAttribute("aria-checked") !== "true") {
    await click(switches[0])
  }
  await click(container!.querySelector<HTMLElement>('[aria-label="验收角色 网络审批"]'))
  expect(container!.textContent).toContain("限定验收角色")
  await click(switches[1])

  // Step 1: set single mode & add Step 2 in all mode with 2 roles
  act(() => {
    setValue(
      container!.querySelector<HTMLInputElement>('input[aria-label="审批步骤 1 名称"]')!,
      "资源初审",
    )
  })
  await selectOption(
    container!.querySelector<HTMLElement>('[aria-label="审批步骤 1 模式"]'),
    "单签",
  )
  await click(buttonByText("添加审批节点", container!))
  await waitFor(() =>
    Boolean(container!.querySelector('input[aria-label="审批步骤 2 名称"]')),
  )
  act(() => {
    setValue(
      container!.querySelector<HTMLInputElement>('input[aria-label="审批步骤 2 名称"]')!,
      "运维网络会签",
    )
  })
  await selectOption(
    container!.querySelector<HTMLElement>('[aria-label="审批步骤 2 模式"]'),
    "会签",
  )
  await click(
    container!.querySelector<HTMLElement>('[aria-label="步骤 2 角色 运维主管"]'),
  )
  await click(
    container!.querySelector<HTMLElement>('[aria-label="步骤 2 角色 网络审批"]'),
  )

  // Add a preset blueprint task and bind default executor role
  await click(buttonByText("添加预置任务", container!))
  await waitFor(() =>
    Boolean(container!.querySelector('input[aria-label="蓝图任务 1 标题"]')),
  )
  act(() => {
    setValue(
      container!.querySelector<HTMLInputElement>('input[aria-label="蓝图任务 1 标题"]')!,
      "Wave 1 标准上架",
    )
  })
  await click(
    container!.querySelector<HTMLElement>('[aria-label="蓝图任务 1 执行角色 运维主管"]'),
  )

  // Live preview should reflect 2 approval steps, role names, auto flags, and preset blueprint.
  expect(container!.textContent).toContain("2 级审批")
  expect(container!.textContent).toContain("运维网络会签")
  expect(container!.textContent).toContain("第1步通过即预占")
  expect(container!.textContent).toContain("审批后自动开始")
  expect(container!.textContent).toContain("提交验收即自动归档")
  expect(container!.textContent).toContain("Wave 1 标准上架")

  await click(buttonByText("创建流程模板", container!))
  await waitFor(() => createSpy.mock.calls.length === 1)

  expect(captured).toMatchObject({
    code: "two-step-cosign",
    name: "两级会签自动化流",
    approval_mode: "all",
    acceptor_roles: ["role-net"],
    auto_execute: true,
    auto_accept: true,
  })
  expect(captured?.approval_steps).toEqual([
    { step_order: 1, step_name: "资源初审", mode: "single", approver_roles: [] },
    {
      step_order: 2,
      step_name: "运维网络会签",
      mode: "all",
      approver_roles: ["role-ops", "role-net"],
    },
  ])
  expect(captured?.default_tasks).toHaveLength(1)
  expect(captured?.default_tasks?.[0]).toMatchObject({
    stage_order: 1,
    title: "Wave 1 标准上架",
    executor_roles: ["role-ops"],
  })
})
