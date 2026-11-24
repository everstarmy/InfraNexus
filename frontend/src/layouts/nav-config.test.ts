import { describe, expect, it } from "vitest"
import { findNavByPath, navGroups } from "./nav-config"

describe("Navigation Route Config and Highlighting", () => {
  it("resolves exact matches for location routes independently", () => {
    // 1. /locations/topology should resolve to "空间拓扑与机柜"
    const topologyNav = findNavByPath("/locations/topology")
    expect(topologyNav).toBeDefined()
    expect(topologyNav?.item.title).toBe("空间拓扑与机柜")
    expect(topologyNav?.item.url).toBe("/locations/topology")
    expect(topologyNav?.parent?.title).toBe("位置管理")

    // 2. /locations/warehouses should resolve to "备件仓储与暂存", NOT "空间拓扑与机柜"
    const warehouseNav = findNavByPath("/locations/warehouses")
    expect(warehouseNav).toBeDefined()
    expect(warehouseNav?.item.title).toBe("备件仓储与暂存")
    expect(warehouseNav?.item.url).toBe("/locations/warehouses")
    expect(warehouseNav?.parent?.title).toBe("位置管理")
  })

  it("normalizes /locations to /locations/topology", () => {
    const rootLocationNav = findNavByPath("/locations")
    expect(rootLocationNav).toBeDefined()
    expect(rootLocationNav?.item.title).toBe("空间拓扑与机柜")
    expect(rootLocationNav?.item.url).toBe("/locations/topology")
  })

  it("correctly identifies sub-path under /locations/warehouses", () => {
    const subWarehouse = findNavByPath("/locations/warehouses/bins")
    expect(subWarehouse).toBeDefined()
    expect(subWarehouse?.item.title).toBe("备件仓储与暂存")
  })

  it("resolves other independent groups without overlap", () => {
    expect(findNavByPath("/users")?.item.title).toBe("用户管理")
    expect(findNavByPath("/departments")?.item.title).toBe("部门管理")
    expect(findNavByPath("/roles")?.item.title).toBe("角色管理")
    expect(findNavByPath("/permissions")?.item.title).toBe("权限清单")
  })

  it("resolves model management, arrival orders, receipts, and asset detail paths", () => {
    expect(findNavByPath("/model-management/component-models/123")?.item.url).toBe("/model-management/component-models")
    expect(findNavByPath("/model-management/device-models/456")?.item.url).toBe("/model-management/device-models")
    expect(findNavByPath("/arrival-orders/789")?.item.url).toBe("/arrival-orders")
    expect(findNavByPath("/receipts/abc")?.item.url).toBe("/receipts")
    expect(findNavByPath("/assets/devices/def")?.item.url).toBe("/assets/devices")
    expect(findNavByPath("/assets/components/ghi")?.item.url).toBe("/assets/components")
  })

  it.each([
    ["/assets/servers", "服务器"],
    ["/assets/storage", "存储设备"],
    ["/assets/fc-switches", "光纤交换机"],
  ])("finds %s under physical assets", (path, title) => {
    const nav = findNavByPath(path)
    expect(nav?.parent?.title).toBe("实物资产")
    expect(nav?.item).toMatchObject({ title, url: path, permission: "assets:devices:read" })
  })
})
