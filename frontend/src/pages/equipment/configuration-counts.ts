import type { ArrivalComponentDTO } from "@/services/arrival-orders"
import type { HardwareGroup, OriginalConfigurationItemDTO } from "@/services/assets"

export function configurationCounts(
  plan: Pick<ArrivalComponentDTO, "part_model_revision_id" | "quantity">[],
  accepted: (Pick<OriginalConfigurationItemDTO, "part_model_revision_id" | "original_placement"> & {
    snapshot: { name: string }
  })[],
  current: Pick<HardwareGroup, "revision_id" | "name" | "quantity">[],
) {
  const counts = new Map<
    string,
    {
      id: string
      name: string
      planned: number
      received: number
      installed: number
      current: number
    }
  >()
  function row(id: string) {
    let entry = counts.get(id)
    if (!entry) {
      entry = { id, name: "", planned: 0, received: 0, installed: 0, current: 0 }
      counts.set(id, entry)
    }
    return entry
  }
  for (const item of plan) row(item.part_model_revision_id).planned += item.quantity
  for (const item of accepted) {
    const entry = row(item.part_model_revision_id)
    entry.name = item.snapshot.name
    entry.received++
    if (item.original_placement === "installed") entry.installed++
  }
  for (const item of current) {
    const entry = row(item.revision_id)
    entry.name ||= item.name
    entry.current += item.quantity
  }
  return Array.from(counts.values())
}
