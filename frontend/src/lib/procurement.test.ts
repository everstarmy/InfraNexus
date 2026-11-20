import { describe, expect, it } from "vitest"
import { formatYuan, parseUnitPrice, hasProcurementRole } from "./procurement"
import type { CurrentUser } from "@/services/types"
describe("订单核价", () => {
  it("区分缺价和免费并保留精度", () => {
    expect(parseUnitPrice("")).toBeNull()
    expect(parseUnitPrice("0")).toBe(0)
    expect(parseUnitPrice("123.05")).toBe(12305)
    for (const input of ["1e2", "-1", "1.001", "9000000.01"])
      expect(parseUnitPrice(input)).toBeNull()
    expect(formatYuan("90071992547409991")).toBe("¥900,719,925,474,099.91")
    expect(formatYuan(null)).toBe("金额未知")
    expect(formatYuan(0)).toBe("¥0.00")
  })
  it("订单权限独立于普通角色的按钮授权", () => {
    for (const [code, allowed] of [
      ["order-admin", true],
      ["admin", true],
      ["reader", false],
    ] as const) {
      expect(
        hasProcurementRole({
          roles: [{ code }],
          permissions: ["arrival-orders:pricing"],
        } as CurrentUser),
      ).toBe(allowed)
    }
  })
})
