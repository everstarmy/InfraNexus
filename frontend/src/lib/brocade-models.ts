// Model codes, faceplate geometry and channel numbering are separate. A 64-port
// licence or a count of installed modules cannot identify the hardware.
export const fixedProfiles = {
  "6505": { generation: 5, sfp: 24, expansion: null },
  "6510": { generation: 5, sfp: 48, expansion: null },
  "6520": { generation: 5, sfp: 96, expansion: null },
  G610: { generation: 6, sfp: 24, expansion: null },
  G620: { generation: 6, sfp: 48, expansion: "QSFP" },
  G630: { generation: 6, sfp: 96, expansion: "QSFP" },
  G720: { generation: 7, sfp: 48, expansion: "SFP-DD" },
  G730: { generation: 7, sfp: 96, expansion: "SFP-DD" },
} as const
export type FixedModel = keyof typeof fixedProfiles
export type BrocadeModel = FixedModel | "X7-4" | "X7-8"
export type BrocadeOverride = BrocadeModel | "GENERIC" | ""

const aliases: Record<BrocadeModel, string[]> = {
  "6505": ["SNS2224", "DS-6505B", "SAN24B-5", "SN3000B"],
  "6510": ["SNS2248", "DS-6510B", "SAN48B-5", "SN6000B"],
  "6520": ["SNS3096", "DS-6520B", "SAN96B-5", "SN6500B"],
  G610: ["DS-6610B", "SAN24B-6"],
  G620: ["SNS3664", "DS-6620B", "SAN64B-6", "SN6600B"],
  G630: ["SNS3696E", "DS-6630B", "SAN128B-6"],
  G720: ["DS-7720B", "SAN64B-7", "SN6700B"],
  G730: ["DS-7730B", "SAN128B-7"],
  "X7-4": ["ED-DCX7-4B", "SAN256B-7"],
  "X7-8": ["ED-DCX7-8B", "SAN512B-7"],
}
export const brocadeModels = Object.keys(aliases) as BrocadeModel[]
const patterns = brocadeModels.map((model) => ({
  model,
  pattern: new RegExp(
    "(?:^|[^A-Z0-9])(?:" +
      [model, ...aliases[model]]
        .map((token) => token.replaceAll("-", "[- ]?").replace(/^SNS/, "SNS[- ]?"))
        .join("|") +
      ")(?=$|[^A-Z0-9])",
  ),
}))

export function brocadeModel(code: string, override?: string): BrocadeModel | undefined {
  if (override) return brocadeModels.find((m) => m === override)
  const normalized = code
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[‐‑–—]/g, "-")
  const hits = patterns.filter((p) => p.pattern.test(normalized))
  return hits.length === 1 ? hits[0].model : undefined
}

export function isFixed(model: BrocadeModel): model is FixedModel {
  return Object.hasOwn(fixedProfiles, model)
}

export function panelSummary(model: BrocadeModel) {
  if (!isFixed(model))
    return (
      (model === "X7-8" ? "竖插 · 8 个业务槽位" : "横插 · 4 个业务槽位") +
      " · 2 个控制槽位 / 2 个核心槽位"
    )
  const { generation, sfp, expansion } = fixedProfiles[model]
  const ports = expansion ? sfp + sfp / 3 : sfp
  const extra = expansion ? ` / ${sfp / (expansion === "QSFP" ? 12 : 6)} × ${expansion}` : ""
  return `第 ${generation} 代 · ${ports} 个 FC 端口 · ${sfp} × SFP+${extra}`
}
