// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ReceiptIssueDTO } from "@/lib/api-error"
import { receiptsService } from "@/services/receipts"
import { ReceiptPreviewPanel } from "./receipt-preview-panel"

describe("ReceiptPreviewPanel", () => {
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    vi.restoreAllMocks()
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    vi.unstubAllGlobals()
  })

  it("collapses >3 precheck warnings by device and locates clicked warning", async () => {
    const warnings: ReceiptIssueDTO[] = [
      ...Array.from({ length: 12 }, (_, idx) => ({
        item_id: "item-1",
        component_id: `comp-1-${idx}`,
        field: "serial_number",
        reason: "missing_component_serial_number",
        message: "组件序列号可后补",
      })),
      ...Array.from({ length: 6 }, (_, idx) => ({
        item_id: "item-2",
        component_id: `comp-2-${idx}`,
        field: "serial_number",
        reason: "missing_component_serial_number",
        message: "组件序列号可后补",
      })),
    ]

    vi.spyOn(receiptsService, "preview").mockResolvedValue({
      code: 200000,
      message: "ok",
      request_id: "req-1",
      timestamp: 0,
      data: {
        receipt_id: "rcpt-1",
        can_complete: true,
        checked_version: 3,
        summary: {
          receipt_id: "rcpt-1",
          state: "draft",
          version: 3,
          completed_at: "",
          action_id: "",
          accepted_device_count: 2,
          rejected_device_count: 0,
          created_part_count: 18,
          purchase_batch_id: "arr-1",
          order_version: 1,
          result_items_url: "",
        },
        errors: [],
        warnings,
      },
    })

    const onLocateIssue = vi.fn()
    const itemLabels = new Map([
      ["item-1", "#1 · SN-SRV-1"],
      ["item-2", "#2 · SN-FC-1"],
    ])

    await act(async () => {
      root.render(
        <ReceiptPreviewPanel
          receiptId="rcpt-1"
          receiptVersion={3}
          canComplete
          hasUnsavedItemChanges={false}
          itemLabels={itemLabels}
          onLocateIssue={onLocateIssue}
          onCompleted={async () => {}}
          onVersionConflict={() => {}}
          onQueryLatestState={async () => {}}
        />,
      )
    })

    const previewBtn = Array.from(host.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("执行预检"),
    )!
    await act(async () => {
      previewBtn.click()
    })
    await act(() => new Promise((r) => setTimeout(r, 20)))

    const groups = Array.from(host.querySelectorAll("details"))
    expect(groups).toHaveLength(2)
    expect(groups[0].open).toBe(false)
    expect(groups[0].textContent).toContain("#1 · SN-SRV-1")
    expect(groups[0].textContent).toContain("12 项")
    expect(groups[1].open).toBe(false)
    expect(groups[1].textContent).toContain("#2 · SN-FC-1")
    expect(groups[1].textContent).toContain("6 项")

    await act(async () => {
      groups[1].querySelector("summary")!.click()
    })
    const locateBtns = Array.from(groups[1].querySelectorAll("button"))
    expect(locateBtns).toHaveLength(6)
    await act(async () => {
      locateBtns[0].click()
    })
    expect(onLocateIssue).toHaveBeenCalledWith(warnings[12])
  })
})
