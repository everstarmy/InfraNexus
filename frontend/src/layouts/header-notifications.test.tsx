// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { SidebarProvider } from "@/components/ui/sidebar"
import { Header } from "@/layouts/header"
import { notify } from "@/lib/notify"
import { notificationsService, type NotificationDTO } from "@/services/notifications"
import type { Envelope } from "@/services/types"
import { mountsService, type MountOrder } from "@/services/work-orders"
import { NotificationsProvider } from "@/stores/notifications"

const grantedPermissions = new Set<string>()

vi.mock("@/stores/auth-context", () => ({
  useAuth: () => ({
    can: (code: string) => grantedPermissions.has(code),
    user: { id: "approver-1", username: "approver", nickname: "审批人" },
  }),
}))

vi.mock("@/components/common/app-command-palette", () => ({
  AppCommandPalette: () => null,
}))

vi.mock("@/lib/notify", () => ({
  notify: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

class FakeEventSource {
  static OPEN = 1
  readyState = 1
  addEventListener = vi.fn()
  close = vi.fn()
  onerror: (() => void) | null = null
  onopen: (() => void) | null = null
}

function ok<T>(data: T): Envelope<T> {
  return { data, code: 200000, message: "ok", request_id: "test", timestamp: 0 }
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
  vi.stubGlobal("EventSource", FakeEventSource)
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
  grantedPermissions.clear()
  grantedPermissions.add("work-orders:approve")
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

it("通知铃铛展示工单待办并支持一键批准", async () => {
  const notif: NotificationDTO = {
    id: "notif-1",
    recipient_id: "approver-1",
    category: "work_order",
    event_type: "work_order.approval_required",
    title: "待批准工单 WO-2026-009：机柜扩容",
    body: "审批节点「执行确认」等待您确认允许执行。",
    resource_type: "work_order",
    resource_id: "order-9",
    action_url: "/work-orders/order-9",
    payload: { order_id: "order-9", order_version: 2 },
    action_required: true,
    action_state: "pending",
    read_at: null,
    created_at: "2026-11-25T10:00:00Z",
  }

  vi.spyOn(notificationsService, "list").mockResolvedValue(
    ok({ items: [notif], total: 1, unread_count: 1, page: 1, page_size: 30 }),
  )
  const markReadSpy = vi
    .spyOn(notificationsService, "markRead")
    .mockResolvedValue(ok({ updated: true }))
  const actSpy = vi
    .spyOn(mountsService, "act")
    .mockResolvedValue(ok({ id: "order-9", state: "executing", version: 3 } as MountOrder))

  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  act(() => {
    root!.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <SidebarProvider>
            <NotificationsProvider>
              <Header onLogout={() => {}} />
            </NotificationsProvider>
          </SidebarProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  })

  await waitFor(() =>
    Boolean(container!.querySelector('button[aria-label*="1 条未读"]')),
  )

  const bell = container!.querySelector<HTMLButtonElement>(
    'button[aria-label*="通知中心"]',
  )!
  await act(async () => {
    bell.click()
  })

  await waitFor(() =>
    Boolean(
      [...document.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("一键批准"),
      ),
    ),
  )

  const approveBtn = [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("一键批准"),
  )!
  await act(async () => {
    approveBtn.click()
  })

  await waitFor(() => actSpy.mock.calls.length === 1)
  expect(actSpy).toHaveBeenCalledWith("order-9", "approve", {
    expected_version: 2,
    reason: "通知中心一键批准",
  })
  expect(markReadSpy).toHaveBeenCalledWith("notif-1")
  await waitFor(() => document.body.textContent?.includes("已处理") ?? false)
  expect(notify.success).toHaveBeenCalledWith("已一键批准并进入执行")
})
