import { expect, it } from "vitest"
import { importMIB } from "./mib"
const base = "BASE DEFINITIONS ::= BEGIN root OBJECT IDENTIFIER ::= { enterprises 9999 } END"
const custom = `CUSTOM DEFINITIONS ::= BEGIN
IMPORTS root FROM BASE;
statusBits OBJECT-TYPE SYNTAX BITS { failed(0), high(9) } MAX-ACCESS read-only STATUS current DESCRIPTION "flags" ::= { root 1 }
alarm NOTIFICATION-TYPE STATUS current DESCRIPTION "example" ::= { root 2 }
oldAlarm TRAP-TYPE ENTERPRISE root DESCRIPTION "example" ::= 8
END`
it("解析跨文件依赖、位和两类通知", () => {
  const [m] = importMIB([custom, base], [])
  expect(m.imports).toEqual(["BASE"])
  expect(m.entries[0].bits?.["9"]).toBe("high")
  expect(m.entries[2].oid).toBe("1.3.6.1.4.1.9999.0.8")
})
it("缺依赖、重复、循环和不支持的声明整批拒绝", () => {
  expect(() => importMIB([custom], [])).toThrow()
  expect(() => importMIB([base, base], [])).toThrow()
  expect(() => importMIB([base.replace("enterprises", "root")], [])).toThrow()
  expect(() => importMIB([base.replace("OBJECT IDENTIFIER", "other")], [])).toThrow()
})
