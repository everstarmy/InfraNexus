// Strip only explicit label fields. An unprefixed SN may itself start with SN, PN or MAC.
const serialPrefix = /^s\/?n\s*[:：=]\s*/i
const partPrefix = /^p\/?n\s*[:：=]/i
const macAddress = /^(?:[\da-f]{2}[:-]){5}[\da-f]{2}$/i

export function serialFromLabel(text: string) {
  return text.trim().replace(serialPrefix, "").trim()
}

export function validateSerialLabel(text: string, field = "序列号"): string | null {
  const raw = text.trim()
  const value = serialFromLabel(raw)
  if (/^https?:\/\//i.test(value)) return `这是网址，请改扫${field}标签。`
  if (partPrefix.test(raw)) return `这是物料编号，请改扫${field}标签。`
  if (/^mac(?:\s+address)?\s*[:：=]/i.test(raw) || macAddress.test(raw)) {
    return `这是 MAC 地址，请改扫${field}标签。`
  }
  if (!/^[!-~]{1,128}$/.test(value)) return `请改扫有效的${field}标签。`
  return null
}
