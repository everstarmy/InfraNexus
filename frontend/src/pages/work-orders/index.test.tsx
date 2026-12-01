// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { Envelope, PageData } from "@/services/types"
import { mountsService, type MountOrder } from "@/services/work-orders"
import MountOrdersPage from "./index"

vi.mock("@/stores/auth-context", () => ({
  useAuth: () => ({
    can: (code: string) => code === "work-orders:plan" || code === "work-orders:read",
    user: { id: "user-1" },
  }),
}))

function ok<T>(data: T): Envelope<T> {
  return { data, code: 200000, message: "ok", request_id: "test", timestamp: 0 }
}

function page<T>(items: T[]): Envelope<PageData<T>> {
  return ok({ items, page: 1, page_size: 20, total: items.length })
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

let container: HTMLDivElement | null = null
let root: ReturnType<typeof createRoot> | null = null

beforeEach(() => {
  vi.restoreAllMocks()
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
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

it("支持按我的待办视图筛选工单并在表格中展示任务执行人与待认领汇总", async () => {
  const at = "2026-11-25T10:00:00Z"
  const listSpy = vi.spyOn(mountsService, "list").mockResolvedValue(
    page([
      {
        id: "o-1",
        number: "WO-2026-201",
        order_kind: "multi_task",
        title: "机房搬迁联合单",
        notes: "",
        workflow_template_id: "wf-1",
        state: "executing",
        created_by: "user-1",
        version: 2,
        created_at: at,
        updated_at: at,
        tasks: [
          {
            id: "t-1",
            order_id: "o-1",
            task_type: "device.relocate",
            stage_order: 1,
            sequence: 1,
            title: "Wave 1 搬迁",
            payload: {},
            state: "executing",
            assignee_id: "u-1",
            assignee_name: "张三",
            created_at: at,
            updated_at: at,
          },
          {
            id: "t-2",
            order_id: "o-1",
            task_type: "device.management_ip",
            stage_order: 2,
            sequence: 1,
            title: "Wave 2 改IP",
            payload: {},
            state: "pending",
            assignee_id: null,
            created_at: at,
            updated_at: at,
          },
        ],
      } as MountOrder,
    ]),
  )

  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => {
    root!.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/work-orders?scope=expiring_reservations"]}>
          <MountOrdersPage />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  })

  await waitFor(() => container!.textContent?.includes("机房搬迁联合单") ?? false)
  expect(listSpy.mock.calls[0]?.[0]?.scope).toBe("expiring_reservations")
  expect(container!.textContent).toContain("张三（含待认领）")

  await click(buttonByText("待我执行", container!))
  await waitFor(() =>
    listSpy.mock.calls.some(([params]) => params?.scope === "my_execution"),
  )

  await click(buttonByText("待我验收", container!))
  await waitFor(() =>
    listSpy.mock.calls.some(([params]) => params?.scope === "my_acceptance"),
  )
})
