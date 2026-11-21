import { expect, it, vi } from "vitest"
import { fetchAllPages } from "@/lib/fetch-all-pages"
import { compareReceiptConfiguration } from "./configuration-comparison"

it("compares components beyond the first page and includes separately stored parts", async () => {
  const planned = [{ part_model_revision_id: "memory", quantity: 101 }]
  const installed = { part_model_revision_id: "memory", initial_placement: "installed" } as const
  const stored = { part_model_revision_id: "spare", initial_placement: "stored" } as const
  const load = vi.fn(async (page: number) => ({
    code: 200000,
    message: "ok",
    request_id: "test",
    data: { page, page_size: 100, total: 102, items: page === 1 ? Array.from({ length: 100 }, () => installed) : [installed, stored] },
  }))

  const received = await fetchAllPages(load)
  expect(load.mock.calls).toEqual([[1], [2]])
  expect(compareReceiptConfiguration(planned, received.slice(0, -1)).hasDiff).toBe(false)
  expect(compareReceiptConfiguration(planned, received)).toEqual({
    hasDiff: true,
    plannedTotal: 101,
    receivedTotal: 102,
    rows: [
      { revisionId: "memory", planned: 101, installed: 101, stored: 0 },
      { revisionId: "spare", planned: 0, installed: 0, stored: 1 },
    ],
  })
})
