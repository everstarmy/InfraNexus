// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { notify } from "@/lib/notify"
import { cabList, cabWrite, type CabCommand, type End } from "@/services/cabling"
import { CablingDialog, type Editor } from "./edit"

vi.mock("@/services/cabling", () => ({
  cabList: vi.fn(),
  cabWrite: vi.fn(),
}))

vi.mock("@/lib/notify", () => ({
  notify: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}))

vi.mock("@/components/common/confirm-dialog", () => ({
  useConfirm: () => vi.fn().mockResolvedValue(true),
}))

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

function findTriggerByLabel(labelPrefix: string) {
  const labels = [...document.querySelectorAll<HTMLLabelElement>("label")]
  const match = labels.find((el) => el.textContent?.trim().startsWith(labelPrefix))
  expect(match, `label starting with "${labelPrefix}"`).toBeTruthy()
  const trigger = match!.querySelector<HTMLElement>('[data-slot="select-trigger"]')
  expect(trigger, `select trigger inside "${labelPrefix}"`).toBeTruthy()
  return trigger!
}

async function selectOption(trigger: HTMLElement | null | undefined, labelSnippet: string) {
  expect(trigger).toBeTruthy()
  await click(trigger)
  const findOpt = () => {
    const openPopup =
      document.querySelector<HTMLElement>('[data-slot="select-content"][data-open]') ??
      document.querySelector<HTMLElement>('[data-slot="select-content"]:not([hidden])') ??
      document
    return [...openPopup.querySelectorAll<HTMLElement>('[role="option"]')].find((el) => {
      const text = el.textContent?.trim() ?? ""
      return text === labelSnippet || text.includes(labelSnippet)
    })
  }
  await waitFor(() => Boolean(findOpt()))
  await click(findOpt())
}

async function selectExactOption(trigger: HTMLElement | null | undefined, label: string) {
  expect(trigger).toBeTruthy()
  await click(trigger)
  const findOpt = () => {
    const openPopup =
      document.querySelector<HTMLElement>('[data-slot="select-content"][data-open]') ??
      document.querySelector<HTMLElement>('[data-slot="select-content"]:not([hidden])') ??
      document
    return [...openPopup.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (el) => el.textContent?.trim() === label,
    )
  }
  await waitFor(() => Boolean(findOpt()))
  await click(findOpt())
}

function submitButton() {
  return [...document.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].find(
    (b) => b.textContent?.trim() === "保存",
  )
}

let container: HTMLDivElement | null = null
let root: ReturnType<typeof createRoot> | null = null

function renderDialog(editor: Editor, close = vi.fn()) {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  act(() => {
    root!.render(
      <QueryClientProvider client={client}>
        <CablingDialog editor={editor} close={close} />
      </QueryClientProvider>,
    )
  })
  return { close }
}

const mockLocation = {
  id: "rack-1",
  room_id: "room-1",
  label: "A区 / R01",
}

const mockFace = {
  id: "face-1",
  tray_no: 1,
  port_no: 1,
  side: "front" as const,
  label: "ODF-01 / 1盘 / 1口 前侧",
  version: 1,
  connector: "LC-DUPLEX",
  lanes: 2,
  polarity: "unknown" as const,
  evidence: "",
  end_label: "",
}

const mockEnd: End = {
  id: "end-1",
  cable_id: "cable-1",
  label: "CBL-01 · A端",
  side: "A",
  kind: "patch",
  connector: "LC-DUPLEX",
  version: 3,
  first_lane: 1,
  lanes: 2,
  face_label: "",
  reserved: 0,
  in_use: 0,
  pending_release: 0,
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.mocked(cabWrite).mockResolvedValue(undefined as never)
  vi.mocked(cabList).mockImplementation(async (kind) => {
    if (kind === "locations") {
      return { items: [mockLocation], total: 1, page: 1, page_size: 100 } as never
    }
    if (kind === "faces") {
      return { items: [mockFace], total: 1, page: 1, page_size: 100 } as never
    }
    return { items: [], total: 0, page: 1, page_size: 100 } as never
  })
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

describe("CablingDialog Select FormData & required validation", () => {
  it("frame: blocks submit without location, then submits default LC connector", async () => {
    let submitted: CabCommand | undefined
    vi.mocked(cabWrite).mockImplementation(async (cmd) => {
      submitted = cmd
      return undefined as never
    })

    renderDialog({ kind: "frame" })
    await waitFor(() => !findTriggerByLabel("安装位置").hasAttribute("disabled"))

    act(() => {
      setValue(document.querySelector<HTMLInputElement>('input[name="code"]')!, "ODF-01")
      setValue(document.querySelector<HTMLInputElement>('input[name="name"]')!, "主配线架")
    })

    await click(submitButton())
    expect(cabWrite).not.toHaveBeenCalled()

    await selectOption(findTriggerByLabel("安装位置"), "A区 / R01")
    await click(submitButton())

    await waitFor(() => vi.mocked(cabWrite).mock.calls.length === 1)
    expect(submitted).toEqual({
      path: "frames",
      body: {
        room_id: "room-1",
        rack_id: "rack-1",
        code: "ODF-01",
        name: "主配线架",
        kind: "odf",
        trays: 1,
        ports_per_tray: 12,
        connector: "LC",
      },
    })
  })

  it("frame: switching kind to panel unlocks RJ45 and submits updated values", async () => {
    let submitted: CabCommand | undefined
    vi.mocked(cabWrite).mockImplementation(async (cmd) => {
      submitted = cmd
      return undefined as never
    })

    renderDialog({ kind: "frame" })
    await waitFor(() => !findTriggerByLabel("安装位置").hasAttribute("disabled"))

    act(() => {
      setValue(document.querySelector<HTMLInputElement>('input[name="code"]')!, "PNL-02")
      setValue(document.querySelector<HTMLInputElement>('input[name="name"]')!, "铜缆配线架")
    })

    await selectExactOption(findTriggerByLabel("架体类型"), "配线架")
    await selectOption(findTriggerByLabel("端口接口"), "RJ45")
    await selectOption(findTriggerByLabel("安装位置"), "A区 / R01")
    await click(submitButton())

    await waitFor(() => vi.mocked(cabWrite).mock.calls.length === 1)
    expect(submitted).toEqual({
      path: "frames",
      body: {
        room_id: "room-1",
        rack_id: "rack-1",
        code: "PNL-02",
        name: "铜缆配线架",
        kind: "panel",
        trays: 1,
        ports_per_tray: 12,
        connector: "RJ45",
      },
    })
  })

  it("cable: untouched default Selects populate FormData", async () => {
    let submitted: CabCommand | undefined
    vi.mocked(cabWrite).mockImplementation(async (cmd) => {
      submitted = cmd
      return undefined as never
    })

    renderDialog({ kind: "cable" })
    await waitFor(() => Boolean(document.querySelector('input[name="code"]')))

    const form = document.querySelector("form")!
    act(() => {
      setValue(form.querySelector<HTMLInputElement>('input[name="code"]')!, "CBL-OS2-01")
      setValue(form.querySelector<HTMLInputElement>('input[name="length"]')!, "10")
    })

    // happy-dom miscalculates floating-point step={0.01} on input[type="number"], so assert Select validity & dispatch submit
    expect(
      [...form.elements]
        .filter((el) => (el as HTMLInputElement).name !== "length")
        .every((el) => (el as HTMLInputElement).checkValidity?.() ?? true),
    ).toBe(true)
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    })
    await waitFor(() => vi.mocked(cabWrite).mock.calls.length === 1)
    expect(submitted).toEqual({
      path: "cables",
      body: {
        code: "CBL-OS2-01",
        kind: "patch",
        media: "OS2",
        length_m: 10,
        core_count: 2,
        connector_a: "LC-DUPLEX",
        connector_b: "LC-DUPLEX",
        polarity: "unknown",
      },
    })
  })

  it("cable: switching media to CAT6A updates copper defaults in FormData", async () => {
    let submitted: CabCommand | undefined
    vi.mocked(cabWrite).mockImplementation(async (cmd) => {
      submitted = cmd
      return undefined as never
    })

    renderDialog({ kind: "cable" })
    await waitFor(() => Boolean(document.querySelector('input[name="code"]')))

    const form = document.querySelector("form")!
    act(() => {
      setValue(form.querySelector<HTMLInputElement>('input[name="code"]')!, "CBL-CAT6A-01")
      setValue(form.querySelector<HTMLInputElement>('input[name="length"]')!, "3")
    })

    await selectOption(findTriggerByLabel("介质"), "CAT6A")
    expect(
      [...form.elements]
        .filter((el) => (el as HTMLInputElement).name !== "length")
        .every((el) => (el as HTMLInputElement).checkValidity?.() ?? true),
    ).toBe(true)
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    })

    await waitFor(() => vi.mocked(cabWrite).mock.calls.length === 1)
    expect(submitted).toEqual({
      path: "cables",
      body: {
        code: "CBL-CAT6A-01",
        kind: "patch",
        media: "CAT6A",
        length_m: 3,
        core_count: 1,
        connector_a: "RJ45",
        connector_b: "RJ45",
        polarity: "straight",
      },
    })
  })

  it("connect: blocks submit without termination, then submits selected face id", async () => {
    let submitted: CabCommand | undefined
    vi.mocked(cabWrite).mockImplementation(async (cmd) => {
      submitted = cmd
      return undefined as never
    })

    renderDialog({ kind: "connect", end: mockEnd })
    await waitFor(() => !findTriggerByLabel("空闲插口").hasAttribute("disabled"))

    act(() => {
      setValue(document.querySelector<HTMLInputElement>('input[name="evidence"]')!, "WO-2026-01")
    })

    await click(submitButton())
    expect(cabWrite).not.toHaveBeenCalled()
    expect(
      vi.mocked(notify.error).mock.calls.length > 0 ||
        document.querySelector("form")?.checkValidity() === false,
    ).toBe(true)

    await selectOption(findTriggerByLabel("空闲插口"), "ODF-01 / 1盘 / 1口 前侧")
    await click(submitButton())

    await waitFor(() => vi.mocked(cabWrite).mock.calls.length === 1)
    expect(submitted).toEqual({
      path: "ends/end-1/connect",
      body: {
        expected_version: 3,
        termination_id: "face-1",
        evidence: "WO-2026-01",
      },
    })
  })
})
