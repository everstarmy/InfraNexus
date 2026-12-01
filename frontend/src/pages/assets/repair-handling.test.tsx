// @vitest-environment happy-dom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { expect, it, vi } from "vitest"
import { api } from "@/services/api"
import type { WarrantyRepairListItem } from "@/services/assets"
import { RepairHandling } from "./repair-handling"

vi.mock("@/stores/auth-context", () => ({
  useAuth: () => ({ can: () => true, user: { id: "approver" } }),
}))
vi.mock("@/components/common/confirm-dialog", () => ({ useConfirm: () => async () => true }))

it("报废交接提交 PDF 与打开表单时的记录版本", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  const row = {
    id: "rma",
    device_id: "device",
    version: 3,
    handling_state: "approved",
    failed_label: "SN-1",
  } as WarrantyRepairListItem
  const post = vi.spyOn(api, "post").mockResolvedValue({})
  const client = new QueryClient()
  const container = document.createElement("div")
  const root = createRoot(container)
  const render = (version: number) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <RepairHandling repair={{ ...row, version }} />
        </QueryClientProvider>,
      ),
    )
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === label)!
  try {
    await render(3)
    await act(async () => button("完成报废交接").click())
    expect(button("保存").disabled).toBe(true)
    await render(4)
    const [note, upload] = container.querySelectorAll("input")
    const pdf = new File(["%PDF-1.7\n%%EOF"], "signed.pdf", { type: "application/pdf" })
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        note,
        "交接至处理单位，凭证已签收",
      )
      note.dispatchEvent(new Event("input", { bubbles: true }))
      Object.defineProperty(upload, "files", { value: [pdf] })
      upload.dispatchEvent(new Event("change", { bubbles: true }))
    })
    await act(async () => button("保存").click())
    expect(post).toHaveBeenCalledWith(
      "/assets/devices/device/repairs/rma/dispose",
      expect.any(FormData),
      {
        headers: expect.objectContaining({
          "Content-Type": "multipart/form-data",
          "Idempotency-Key": expect.any(String),
        }),
      },
    )
    const body = post.mock.calls[0][1] as FormData
    expect(body.get("expected_version")).toBe("3")
    expect((body.get("file") as File).name).toBe("signed.pdf")
  } finally {
    await act(async () => root.unmount())
    client.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
