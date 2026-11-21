// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { receiptsService, type ReceiptResultDTO } from "@/services/receipts"
import { ReceiptPreviewPanel } from "./receipt-preview-panel"

vi.mock("@/services/receipts", () => ({ receiptsService: { preview: vi.fn(), complete: vi.fn() } }))
vi.mock("@/lib/notify", () => ({ notify: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }))

const result: ReceiptResultDTO = {
  receipt_id: "receipt-1",
  state: "completed",
  version: 5,
  completed_at: "2026-11-21T00:00:00Z",
  action_id: "action-1",
  accepted_device_count: 6,
  rejected_device_count: 0,
  created_part_count: 96,
  purchase_batch_id: "order-1",
  order_version: 3,
  result_items_url: "/receipts/receipt-1/result/items",
}

const envelope = { code: 200000, message: "ok", request_id: "test" }
const refresh = vi.fn(async () => {})
const reactTestEnv = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
let previousReactTestEnv: boolean | undefined
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  previousReactTestEnv = reactTestEnv.IS_REACT_ACT_ENVIRONMENT
  reactTestEnv.IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  vi.resetAllMocks()
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  reactTestEnv.IS_REACT_ACT_ENVIRONMENT = previousReactTestEnv
})

const render = (version: number, hasUnsavedItemChanges = false) => act(async () => {
  root.render(<ReceiptPreviewPanel receiptId="receipt-1" receiptVersion={version} canComplete
    hasUnsavedItemChanges={hasUnsavedItemChanges} onLocateIssue={vi.fn()} onCompleted={refresh}
    onVersionConflict={vi.fn()} onQueryLatestState={refresh} />)
})

function button(label: string) {
  const match = Array.from(host.querySelectorAll("button")).find(node => node.textContent?.trim() === label)
  if (!match) throw new Error(`Missing button ${label}`)
  return match
}

const click = (label: string) => act(async () => button(label).click())

it("prevents precheck and final submission while a device edit is unsaved", async () => {
  await render(4, true)
  expect(button("执行预检").disabled).toBe(true)
  expect(button("完成整单验收").disabled).toBe(true)
  await render(4)
  expect(button("执行预检").disabled).toBe(false)
  expect(button("完成整单验收").disabled).toBe(false)
})

it("keeps the original submission key and version after prechecking and refreshing an uncertain result", async () => {
  vi.mocked(receiptsService.complete)
    .mockRejectedValueOnce({ isAxiosError: true })
    .mockResolvedValueOnce({ ...envelope, data: result })
  vi.mocked(receiptsService.preview).mockResolvedValue({ ...envelope, data: {
    receipt_id: "receipt-1", checked_version: 4, can_complete: true, errors: [], warnings: [], summary: result,
  } })

  await render(4)
  await click("完成整单验收")
  const originalCall = vi.mocked(receiptsService.complete).mock.calls[0]
  expect(originalCall).toEqual(["receipt-1", 4, expect.any(String)])
  expect(button("完成整单验收").disabled).toBe(true)
  await click("执行预检")
  expect(host.textContent).toContain("预检通过 · 允许提交")
  await click("查询当前提交结果")
  await render(5)
  expect(host.textContent).not.toContain("预检通过 · 允许提交")
  expect(button("完成整单验收").disabled).toBe(true)
  await click("使用同一幂等键安全重试")
  expect(receiptsService.complete).toHaveBeenNthCalledWith(2, ...originalCall)
  expect(host.textContent).not.toContain("提交结果待确认")
})
