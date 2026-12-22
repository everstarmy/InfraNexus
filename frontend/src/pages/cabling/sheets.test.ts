import { expect, it } from "vitest"
import { headings, parseBook, parseRows } from "./sheets"

it("拆线允许空目标，保留空行位置和文本编号", () => {
  expect(
    parseRows([headings.wiring, ["disconnect", " 001 "], [], ["connect", "002", "F01"]], "wiring"),
  ).toEqual([
    ["disconnect", "001", ""],
    ["", "", ""],
    ["connect", "002", "F01"],
  ])
})

it("拒绝错误模板与额外列", () => {
  expect(() => parseRows([headings.batch, []], "wiring")).toThrow("表头")
  expect(() => parseRows([headings.wiring, ["move", "J", "F", "extra"]], "wiring")).toThrow("列数")
})

it("限制数据行数并在解压前限制文件大小", async () => {
  const rows = Array.from({ length: 64 }, () => ["disconnect", "J"])
  expect(parseRows([headings.wiring, ...rows], "wiring")).toHaveLength(64)
  expect(() => parseRows([headings.wiring, ...rows, []], "wiring")).toThrow("64")
  expect(() => parseRows([headings.batch], "batch")).toThrow("64")
  await expect(
    parseBook(new File([new Uint8Array(2 * 1024 * 1024 + 1)], "test.xlsx"), "batch"),
  ).rejects.toThrow("2 MB")
})
