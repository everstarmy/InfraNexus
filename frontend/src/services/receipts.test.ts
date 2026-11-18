import { describe, expect, it, vi } from "vitest"
import { api } from "./api"
import { receiptsService } from "./receipts"

vi.mock("./api", () => ({ api: { post: vi.fn() } }))

describe("receipt preview", () => {
  it("sends the receipt version in the request body", async () => {
    await receiptsService.preview("receipt-id", 7)

    expect(api.post).toHaveBeenCalledWith("/receipts/receipt-id/preview", {
      expected_version: 7,
    })
  })
})
