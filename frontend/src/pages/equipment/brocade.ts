import type {
  CurrentConfigurationItemDTO,
  EquipmentObservation,
  HardwareGroup,
} from "@/services/assets"

import { fixedProfiles, isFixed, type BrocadeModel, type FixedModel } from "@/lib/brocade-models"
export type Installed = {
  row: CurrentConfigurationItemDTO
  kind: string
  slot?: string
  model?: HardwareGroup
}
type Observation = NonNullable<EquipmentObservation["logical_config"]>[number]
type Media = "SFP+" | "SFP-DD" | "QSFP" | "ICL"

const range = (length: number) => Array.from({ length }, (_, i) => i)

function cage(media: Media, index: number, offset = 0) {
  const count = media === "SFP-DD" ? 2 : media === "QSFP" ? 4 : 1
  return {
    media,
    index,
    ports: range(count).map((i) => offset + index * count + i),
    modules: [] as Installed[],
    observations: [] as { port: number; observation: Observation }[],
    indexes: new Map<number, Set<number>>(),
  }
}
export type Cage = ReturnType<typeof cage>

export function physicalState(attrs?: Record<string, string>) {
  const value =
    attrs?.["physical-states"] ??
    attrs?.["physical-state"] ??
    attrs?.state ??
    attrs?.State ??
    attrs?.["状态"]
  return value?.trim().toLowerCase().replace(/[- ]+/g, "_") || undefined
}

// A cage shares one module, but each logical port has its own link state.
export function linkStatuses(cell: Cage): ReturnType<typeof linkStatus>[] {
  return cell.ports.map((port) => linkStatus(cell, port))
}

function linkStatus(cell: Cage, port: number) {
  const states = new Set<string>()
  const wwpns = new Set<string>()
  if ((cell.indexes.get(port)?.size ?? 0) > 1) return "conflict"
  for (const record of cell.observations) {
    if (record.port !== port) continue
    const wwpn = record.observation.attributes?.wwpn?.toLowerCase()
    if (wwpn) wwpns.add(wwpn)
    if (wwpns.size > 1) return "conflict"
    const state = physicalState(record.observation.attributes)
    if (!state) continue
    states.add(state)
    if (states.size > 1) return "conflict"
  }
  const [state] = states
  if (state === "online" || state === "offline" || state === "no_module") return state
  if (["no_light", "disabled", "faulty"].includes(state)) return "inactive"
  return "unknown"
}

// Groups of eight SFP+ ports have four connectors per row. Gen 6 and Gen 7
// share this grid, but different breakout connectors occupy the right side.
export function fixedRows(model: FixedModel) {
  const { sfp, expansion } = fixedProfiles[model]
  return range(sfp === 96 ? 4 : 2).map((row) => {
    const shelf = Math.floor(row / 2)
    const base = 48 * shelf + 4 * (row % 2)
    const cells = range(sfp === 24 ? 12 : 24).map((i) =>
      cage("SFP+", base + Math.floor(i / 4) * 8 + (i % 4)),
    )
    if (expansion === "QSFP") {
      // G620: 0,2 above 1,3. G630 adds a second bank of four QSFP cages.
      const first = 4 * shelf + (row % 2)
      for (const i of [0, 2]) cells.push(cage(expansion, first + i, sfp))
    } else if (expansion === "SFP-DD") {
      const first = 8 * shelf + 2 * (row % 2)
      for (const i of [0, 1, 4, 5]) cells.push(cage(expansion, first + i, sfp))
    }
    return cells
  })
}

// X7-4 port side, also X7-8 viewed with the vertical blade rotated 90° left.
// The actual chassis preview uses the native orientation.
export function bladeRows(blade: string): Cage[][] {
  switch (blade) {
    case "FC64-48":
    case "FC32-X7-48":
    case "FC32-48":
      return [47, 23].map((last) => range(24).map((i) => cage("SFP+", last - i)))
    case "FC64-64":
      return [31, 29].map((last) =>
        range(16).map((i) => cage("SFP-DD", last - 4 * Math.floor(i / 2) - (i % 2))),
      )
    case "FC32-64":
      return [range(16).map((i) => cage("QSFP", 15 - i))]
    case "SX6":
      // FC connectors only. Ethernet and FC numbers overlap.
      return [15, 11].map((last) =>
        range(8).map((i) => cage("SFP+", last - 8 * Math.floor(i / 4) - (i % 4))),
      )
    case "CR64-4":
    case "CR64-8": {
      const width = blade === "CR64-4" ? 4 : 8
      return [2, 1].map((row) => range(width).map((i) => cage("ICL", width * row - i - 1)))
    }
    default:
      return []
  }
}

export function directorSlots(model: "X7-4" | "X7-8") {
  const small = model === "X7-4"
  return range(small ? 8 : 12).map((i) => {
    const slot = i + 1
    const core = small ? [5, 6].includes(slot) : [7, 8].includes(slot)
    const role = slot <= 2 ? "CP" : core ? "CR" : "FC"
    const label = role === "CP" ? "CP" + i : core ? (small ? "CR64-4" : "CR64-8") : "业务刀片"
    return { slot, role, label }
  })
}

function bladeName(name: string) {
  return name
    .toUpperCase()
    .match(
      /(?:^|[^A-Z0-9])(FC(?:32-X7-48|(?:32|64)-(?:48|64))|SX6|CR64-[48]|CPX7?)(?=$|[^A-Z0-9])/,
    )?.[1]
}

export function parseAddress(input: string, director: boolean) {
  const text = input.trim().toUpperCase()
  const match = director
    ? /^(?:FC[- ]?|SLOT[- ]?)?(\d{1,2})\s*\/\s*(?:(FC|ICL|QSFP)[- ]?)?(\d{1,3})$/.exec(text)
    : /^(?:0\/)?(FC|PORT|QSFP)?[- ]?(\d{1,3})$/.exec(text)
  if (!match || text.startsWith("-")) return
  const kind = match.at(-2)
  return {
    slot: director ? Number(match[1]) : 0,
    physical: kind === "ICL" || kind === "QSFP",
    port: Number(match.at(-1)),
  }
}

// A FOS Index identifies a logical port. Never derive it from the slot number.
function portRecord(observation: Observation) {
  const attrs = Object.fromEntries(
    Object.entries(observation.attributes ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()]),
  )
  const address =
    attrs.slot_port ||
    attrs["slot/port"] ||
    (attrs.slot && attrs.port ? attrs.slot + "/" + attrs.port : observation.name)
  const index = attrs.index ?? attrs.port_index
  return {
    observation,
    address,
    index: /^\d{1,6}$/.test(index) ? Number(index) : undefined,
    blade: bladeName(attrs.blade_model ?? ""),
  }
}

export function buildPanel(
  model: BrocadeModel,
  items: Installed[],
  observations: Observation[] = [],
) {
  const fixed = isFixed(model)
  const records = observations.filter((o) => o.kind === "port").map(portRecord)
  const slots = fixed ? [{ slot: 0, role: "fixed", label: model }] : directorSlots(model)
  const mapped = new Set<Installed>()
  const faces = slots.map(({ slot, role, label }) => {
    const cards = slot
      ? items.filter((item) => {
          if (!["other", "controller", "nic", "hba"].includes(item.kind)) return false
          const key = item.slot?.toUpperCase() ?? ""
          const num = /^(?:SLOT[- ]?|BLADE[- ]?)?(\d{1,2})$/.exec(key)
          return num ? Number(num[1]) === slot : role === "CP" && key === label
        })
      : []
    cards.forEach((card) => mapped.add(card))
    const reported = new Set(
      records
        .filter((r) => r.blade && parseAddress(r.address, true)?.slot === slot)
        .map((r) => r.blade),
    )
    const recorded = cards.length === 1 ? bladeName(cards[0].model?.name ?? "") : undefined
    const name = recorded ?? (reported.size === 1 ? [...reported][0] : undefined)
    const compatible =
      role === "CP"
        ? name?.startsWith("CP")
        : role === "CR"
          ? name === label
          : name?.startsWith("FC") || name === "SX6"
    const conflict =
      !fixed &&
      (cards.length > 1 ||
        (!!name && !compatible) ||
        reported.size > 1 ||
        (!!recorded && reported.size === 1 && !reported.has(recorded)))
    const blade = compatible && !conflict ? name : undefined
    const rows = fixed
      ? fixedRows(model)
      : bladeRows(blade ?? (role === "CR" && !conflict ? label : ""))
    const cages = rows.flat()
    return {
      slot,
      role,
      label,
      cards,
      blade,
      reported: !recorded && !!blade,
      conflict,
      rows,
      cages,
    }
  })
  const addresses = new Map<string, Cage>()
  for (const face of faces) {
    for (const c of face.cages) {
      for (const port of c.ports) addresses.set(face.slot + "/" + port, c)
    }
  }
  const physicalQSFP = fixed ? faces[0].cages.filter((c) => c.media === "QSFP") : []
  function locate(input: string) {
    const address = parseAddress(input, !fixed)
    if (!address) return
    const { slot, port, physical } = address
    if (fixed && physical) {
      const cell = physicalQSFP.find((c) => c.index === port)
      return cell ? { slot, cell, port: cell.ports[0], physical: true } : undefined
    }
    const cell = addresses.get(slot + "/" + port)
    if (cell && physical === (cell.media === "ICL")) return { slot, cell, port, physical }
  }
  type Location = NonNullable<ReturnType<typeof locate>>
  const byIndex = new Map<number, Location[]>()
  function bindIndex(location: Location, index: number) {
    const { cell, port } = location
    const values = cell.indexes.get(port) ?? new Set<number>()
    values.add(index)
    cell.indexes.set(port, values)
    const hits = byIndex.get(index) ?? []
    if (!hits.some((hit) => hit.cell === cell && hit.port === port)) hits.push(location)
    byIndex.set(index, hits)
  }
  for (const record of records) {
    const result = locate(record.address)
    // A QSFP cage label alone cannot identify one of its four logical ports.
    if (!result || (fixed && result.physical)) continue
    result.cell.observations.push({ port: result.port, observation: record.observation })
    if (record.index !== undefined) bindIndex(result, record.index)
  }
  for (const item of items) {
    if (item.kind !== "optical_module" || !item.slot) continue
    const [address, index] = item.slot.split(/\s*#(?=\d{1,6}$)/)
    const result = locate(address)
    if (result) {
      result.cell.modules.push(item)
      if (index !== undefined && !result.physical) bindIndex(result, Number(index))
      mapped.add(item)
    }
  }
  function findDefaultIndex(index: number) {
    const hits = new Map<string, Location>()
    for (const record of records) {
      if (record.observation.attributes?.["default-index"] !== String(index)) continue
      const result = locate(record.address)
      if (!result || result.physical) return "conflict"
      hits.set(result.slot + "/" + result.port, result)
    }
    if (hits.size > 1) return "conflict"
    const hit = hits.values().next().value
    if (
      hit?.cell.observations.some(
        ({ port, observation }) =>
          port === hit.port &&
          observation.attributes?.["default-index"] != null &&
          observation.attributes["default-index"] !== String(index),
      )
    )
      return "conflict"
    return hit
  }
  function findIndex(index: number) {
    const hits = byIndex.get(index) ?? []
    if (!hits.length) return undefined
    if (hits.length > 1 || hits[0].cell.indexes.get(hits[0].port)?.size !== 1) return "conflict"
    return hits[0]
  }
  return {
    fixed,
    faces,
    locate,
    findIndex,
    findDefaultIndex,
    remaining: items.filter((item) => !mapped.has(item)),
  }
}

export type Face = ReturnType<typeof buildPanel>["faces"][number]
