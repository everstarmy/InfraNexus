import type { ReceiptComponentDTO } from "@/services/receipts"

type ExpectedComponent = { part_model_revision_id: string; quantity: number }
type ReceivedComponent = Pick<ReceiptComponentDTO, "part_model_revision_id" | "initial_placement">

export function compareReceiptConfiguration(planned: ExpectedComponent[], received: ReceivedComponent[]) {
  const byRevision = new Map<string, { revisionId: string; planned: number; installed: number; stored: number }>()
  const rowFor = (revisionId: string) => {
    let row = byRevision.get(revisionId)
    if (!row) {
      row = { revisionId, planned: 0, installed: 0, stored: 0 }
      byRevision.set(revisionId, row)
    }
    return row
  }

  for (const component of planned) {
    rowFor(component.part_model_revision_id).planned += component.quantity
  }
  for (const component of received) {
    rowFor(component.part_model_revision_id)[component.initial_placement]++
  }

  const rows = Array.from(byRevision.values())
  return {
    rows,
    plannedTotal: planned.reduce((total, component) => total + component.quantity, 0),
    receivedTotal: received.length,
    hasDiff: rows.some(row => row.planned !== row.installed || row.stored > 0),
  }
}
