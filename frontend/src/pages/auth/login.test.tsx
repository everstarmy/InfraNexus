// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { authService } from "@/services/auth"
import type { CurrentUser, Envelope } from "@/services/types"
import LoginPage from "./login"

const mockLogin = vi.fn()

vi.mock("@/stores/auth-context", () => ({
  useAuth: () => ({
    isAuthenticated: false,
    login: mockLogin,
  }),
}))

function ok<T>(data: T): Envelope<T> {
  return { data, code: 200000, message: "ok", request_id: "auth-test", timestamp: 0 }
}

function setValue(element: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value)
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

function buttonByText(label: string, scope: ParentNode = document) {
  return [...scope.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  )
}

function tabByText(label: string, scope: ParentNode = document) {
  return [...scope.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (element) => element.textContent?.includes(label),
  )
}

let container: HTMLDivElement | null = null
let root: ReturnType<typeof createRoot> | null = null

function renderLogin() {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  act(() => {
    root!.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/login"]}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/" element={<div>已进入控制台</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  })
}

const mockUser: CurrentUser = {
  id: "u-admin",
  username: "admin",
  nickname: "系统管理员",
  email: "admin@example.test",
  domain: "",
  auth_type: "local",
  status: 1,
  built_in: true,
  edit_revision: 1,
  roles: [],
  permissions: ["*"],
  is_admin: true,
  created_at: "2026-12-24T00:00:00Z",
  updated_at: "2026-12-24T00:00:00Z",
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  document.documentElement.classList.remove("dark")
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.spyOn(authService, "domains").mockResolvedValue(ok([]))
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
  document.documentElement.classList.remove("dark")
})

describe("LoginPage (INDS v3 · Air Precision)", () => {
  it("renders single-polarity shell, real InfraNexus capabilities, and preserves E2E selectors", () => {
    renderLogin()

    expect(container!.querySelector(".inds-shell-canvas")).toBeTruthy()
    expect(container!.querySelector("header")?.textContent?.trim()).toBe("InfraNexus")
    expect(container!.textContent).toContain("数据中心基础设施")
    expect(container!.textContent).toContain("告警和变更工单")
    expect(container!.querySelector("#login-username")).toBeTruthy()
    expect(container!.querySelector("#login-password")).toBeTruthy()
    expect(container!.textContent).toContain("用户名")
    expect(container!.textContent).toContain("登录密码")
    expect(buttonByText("登录控制台", container!)).toBeTruthy()
  })

  it("shows inline validation errors when submitting empty credentials", async () => {
    const loginSpy = vi.spyOn(authService, "login")
    renderLogin()

    await click(buttonByText("登录控制台", container!))

    expect(container!.textContent).toContain("请输入用户名")
    expect(container!.textContent).toContain("请输入密码")
    expect(loginSpy).not.toHaveBeenCalled()
  })

  it("submits local credentials and invokes context login", async () => {
    const loginSpy = vi
      .spyOn(authService, "login")
      .mockResolvedValue(ok({ user: mockUser }))
    renderLogin()

    act(() => {
      setValue(container!.querySelector<HTMLInputElement>("#login-username")!, "admin")
      setValue(container!.querySelector<HTMLInputElement>("#login-password")!, "Secret!123")
    })
    await click(buttonByText("登录控制台", container!))

    await waitFor(() => loginSpy.mock.calls.length === 1)
    expect(loginSpy).toHaveBeenCalledWith({
      username: "admin",
      password: "Secret!123",
      domain: undefined,
    })
    expect(mockLogin).toHaveBeenCalledWith(mockUser)
  })

  it("shows only local login form when no AD domains are returned or request fails, even with stored domain mode", async () => {
    localStorage.setItem("infranexus_login_mode", "domain")
    renderLogin()
    await waitFor(() => !!buttonByText("登录控制台", container!))

    expect(container!.querySelectorAll('[role="tab"]')).toHaveLength(0)
    expect(container!.textContent).toContain("使用本地账号进入控制台")
    expect(container!.textContent).not.toContain("尚未配置可用的企业域")
    expect(buttonByText("登录控制台", container!)?.hasAttribute("disabled")).toBe(false)

    // Also verify when domains endpoint rejects
    await act(async () => {
      root?.unmount()
    })
    container?.remove()
    vi.spyOn(authService, "domains").mockRejectedValue(new Error("network down"))
    renderLogin()
    await waitFor(() => !!buttonByText("重试加载企业域", container!))
    expect(container!.querySelectorAll('[role="tab"]')).toHaveLength(0)
    expect(buttonByText("登录控制台", container!)).toBeTruthy()
    vi.mocked(authService.domains).mockResolvedValue(ok([
      { id: "d1", domain: "corp.example.com", name: "总部 AD", type: "ad" },
    ]))
    await click(buttonByText("重试加载企业域", container!))
    await waitFor(() => !!buttonByText("使用域账号登录", container!))
    expect(buttonByText("重试加载企业域", container!)).toBeUndefined()
  })

  it("keeps local credentials in local mode when the domain list recovers", async () => {
    localStorage.setItem("infranexus_login_mode", "domain")
    vi.mocked(authService.domains).mockRejectedValueOnce(new Error("offline"))
    renderLogin()
    await waitFor(() => !!buttonByText("重试加载企业域", container!))
    const password = container!.querySelector<HTMLInputElement>("#login-password")!
    await act(async () => {
      setValue(password, "local-only")
    })
    vi.mocked(authService.domains).mockResolvedValue(ok([
      { id: "d1", domain: "corp.example.com", name: "总部 AD", type: "ad" },
    ]))
    await click(buttonByText("重试加载企业域", container!))
    await waitFor(() => !!tabByText("企业 AD 域账号", container!))
    expect(buttonByText("登录控制台", container!)).toBeTruthy()
    expect(password.value).toBe("local-only")
  })

  it("shows AD domain tabs and domain selector only when enterprise domains are available", async () => {
    vi.spyOn(authService, "domains").mockResolvedValue(
      ok([{ id: "d1", domain: "corp.example.com", name: "总部 AD", type: "ad" }]),
    )
    renderLogin()
    await waitFor(() => Boolean(tabByText("企业 AD 域账号", container!)))

    await click(tabByText("企业 AD 域账号", container!))
    await waitFor(() => container!.textContent?.includes("总部 AD（corp.example.com）") ?? false)
    const submitBtn = buttonByText("使用域账号登录", container!)
    expect(submitBtn).toBeTruthy()
    expect(submitBtn!.hasAttribute("disabled")).toBe(false)
  })

  it("toggles dark mode class from header theme button", async () => {
    renderLogin()
    expect(document.documentElement.classList.contains("dark")).toBe(false)

    await click(container!.querySelector<HTMLElement>('button[aria-label="切换至深色模式"]'))
    expect(document.documentElement.classList.contains("dark")).toBe(true)

    await click(container!.querySelector<HTMLElement>('button[aria-label="切换至浅色模式"]'))
    expect(document.documentElement.classList.contains("dark")).toBe(false)
  })
})
