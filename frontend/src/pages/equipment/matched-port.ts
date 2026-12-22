import type { DevicePort } from "@/services/device-ports"
import type { Cage, Face } from "./brocade"

// A channel number alone cannot identify a port across blades or split cages.
export function matchedPort(ports: DevicePort[] | undefined, face: Face, cell: Cage) {
  if (!Array.isArray(ports) || face.conflict || !cell.ports.length) return
  const card = face.cards[0]?.row.part.id
  if (face.slot && (!face.blade || face.cards.length !== 1 || !card)) return
  const matches = ports.filter(
    (p) =>
      p.protocol.toUpperCase() === "FC" &&
      (face.slot
        ? p.part_item_id === card && p.allocation_id === face.cards[0].row.id
        : !p.part_item_id) &&
      p.terminations.length === cell.ports.length &&
      p.terminations.every((end, i) => end.number === String(cell.ports[i])),
  )
  return matches.length === 1 ? matches[0] : undefined
}
