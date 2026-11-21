import { formatBytes, labelComponentKind, getSpecHighlightTokens } from "@/components/receiving/receiving-meta"
import type { HardwareGroup } from "@/services/assets"

export function hardwareSummary(hardware?: HardwareGroup[]) {
  if (!hardware?.length) return "暂无在位组件记录"
  const memory = hardware.filter((g) => g.kind === "memory")
  const knownCapacity = memory.length > 0 && memory.every((g) => g.spec.capacity_bytes != null)
  const labels = hardware
    .filter((g) => g.kind === "cpu")
    .map((g) =>
      g.spec.cores ? `CPU ${g.quantity} × ${g.spec.cores} 核` : `${g.name} × ${g.quantity}`,
    )
  if (knownCapacity)
    labels.push(
      "内存 " +
        formatBytes(memory.reduce((n, g) => n + g.quantity * g.spec.capacity_bytes!, 0)).split(
          " (",
        )[0],
    )
  for (const g of hardware) {
    if (g.kind === "cpu" || (g.kind === "memory" && knownCapacity)) continue
    const spec = getSpecHighlightTokens(g.spec).slice(0, 2).join(" ")
    labels.push(`${spec ? labelComponentKind(g.kind) + " " + spec : g.name} × ${g.quantity}`)
  }
  return labels.join(" · ")
}
