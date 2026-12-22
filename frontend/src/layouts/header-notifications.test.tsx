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
  static stream: FakeEventSource
  constructor(url: string) {
    if (url.includes("/notifications/stream")) {
      FakeEventSource.stream = this
      queueMicrotask(() => {
        const connected = this.addEventListener.mock.calls.find(([name]) => name === "connected")
        connected?.[1](new Event("connected"))
      })
    }
  }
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

function renderHeader() {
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
}

function approvalNotification(): NotificationDTO {
  return {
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
}

it("首次加载期间收到 notification 事件后保留实时待办", async () => {
  type ListResult = Awaited<ReturnType<typeof notificationsService.list>>
  let finish!: (value: ListResult) => void
  const pending = new Promise<ListResult>((resolve) => { finish = resolve })
  vi.spyOn(notificationsService, "list").mockReturnValue(pending)
  renderHeader()
  const listener = FakeEventSource.stream.addEventListener.mock.calls.find(
    ([name]) => name === "notification",
  )?.[1]
  expect(listener).toBeTypeOf("function")
  const notification = approvalNotification()
  await act(async () => {
    listener(new MessageEvent("notification", {
      data: JSON.stringify({ event: "notification", notification }),
    }))
  })
  const hasUnread = () => Boolean(container!.querySelector('button[aria-label*="1 条未读"]'))
  await waitFor(hasUnread)
  await act(async () => {
    finish(ok({ items: [], total: 0, unread_count: 0, page: 1, page_size: 30 }))
  })
  expect(hasUnread()).toBe(true)
})

it("通知铃铛展示工单待办并支持一键批准", async () => {
  const notif = approvalNotification()
  vi.spyOn(notificationsService, "list").mockResolvedValue(
    ok({ items: [notif], total: 1, unread_count: 1, page: 1, page_size: 30 }),
  )
  const markReadSpy = vi
    .spyOn(notificationsService, "markRead")
    .mockResolvedValue(ok({ updated: true }))
  const actSpy = vi
    .spyOn(mountsService, "act")
    .mockResolvedValue(ok({ id: "order-9", state: "executing", version: 3 } as MountOrder))

  renderHeader()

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

it("站内信断线后补齐遗漏告警，重连不重复计数或弹窗", async () => {
  const alert = {
    ...approvalNotification(),
    id: "incident-1",
    category: "incident",
    event_type: "incident.opened",
    title: "时序压缩失败",
    action_required: false,
  }
  const recovered = ok({ items: [alert], total: 1, unread_count: 1, page: 1, page_size: 50 })
  const list = vi.spyOn(notificationsService, "list")
    .mockResolvedValueOnce(ok({ items: [], total: 0, unread_count: 0, page: 1, page_size: 50 }))
    .mockResolvedValue(recovered)
  vi.mocked(notify.info).mockClear()
  renderHeader()
  const stream = FakeEventSource.stream
  const connected = stream.addEventListener.mock.calls.find(([name]) => name === "connected")?.[1]
  const reconnect = async () => {
    await act(async () => {
      stream.onerror?.()
      connected(new Event("connected"))
    })
  }
  await waitFor(() => list.mock.calls.length === 1)
  await reconnect()
  await reconnect()
  expect(list).toHaveBeenCalledTimes(3)
  expect(container!.querySelector('button[aria-label*="1 条未读"]')).toBeTruthy()
  expect(notify.info).not.toHaveBeenCalled()
})
