import type { BatchMode } from "@/services/cabling"

export const headings = {
  batch: [
    "类型",
    "编号",
    "架名或介质",
    "机房 UUID 或长度（米）",
    "机柜 UUID 或芯数",
    "盘数或 A 端接口",
    "每盘口数或 B 端接口",
    "端口接口或极性",
  ],
  wiring: ["操作", "插头标签", "目标端面标签"],
}
export async function downloadSheet(name: string, header: string[], rows: string[][] = []) {
  const { default: write } = await import("write-excel-file/browser")
  await write([header.map((value) => ({ value, bold: true })), ...rows], {
    columns: header.map(() => ({ width: 32 })),
  }).toFile(name + ".xlsx")
}
export async function parseBook(file: File, mode: BatchMode) {
  if (file.size > 2 * 1024 * 1024 || !file.name.toLowerCase().endsWith(".xlsx"))
    throw new Error("请选择不超过 2 MB 的 .xlsx 文件")
  const { readSheet } = await import("read-excel-file/browser")
  return parseRows(await readSheet(file), mode)
}
export function parseRows(rows: unknown[][], mode: BatchMode) {
  const header = headings[mode]
  if (
    !rows[0] ||
    header.some((h, i) => rows[0][i] !== h) ||
    rows.some((r) => r.length > header.length)
  )
    throw new Error("表头或列数不匹配，请使用当前模板")
  if (rows.length < 2 || rows.length > 65) throw new Error("每批需要 1 至 64 行数据")
  return rows.slice(1).map((row) => header.map((_, i) => String(row[i] ?? "").trim()))
}
