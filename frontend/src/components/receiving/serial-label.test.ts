import { describe, expect, it } from "vitest"
import { serialFromLabel, validateSerialLabel } from "./serial-label"

describe("现场标签识别", () => {
  it.each([
    [" SN: Abc-001 ", "Abc-001"],
    ["s/n： 001a-2", "001a-2"],
    ["S/N=001", "001"],
    ["SN-123", "SN-123"],
    ["MACBOOK01", "MACBOOK01"],
    ["PN1234", "PN1234"],
  ])("只去除明确的 SN 字段前缀 %s", (raw, serial) => {
    expect(validateSerialLabel(raw)).toBeNull()
    expect(serialFromLabel(raw)).toBe(serial)
  })

  it.each([
    ["P/N: 1000", "物料编号"],
    ["PN=PN001", "物料编号"],
    ["MAC: 112233445566", "MAC 地址"],
    ["aa:bb:cc:00:22:44", "MAC 地址"],
    ["SN: https://example.test", "网址"],
    ["S/N:", "有效"],
    ["SN: 11\nPN: 22", "有效"],
    ["SN: " + "a".repeat(129), "有效"],
  ])("拒绝无效或有歧义的标签 %s", (raw, reason) => {
    expect(validateSerialLabel(raw)).toContain(reason)
  })
})
