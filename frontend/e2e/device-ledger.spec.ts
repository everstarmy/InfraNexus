import { expect, test } from "@playwright/test"

test("设备台账显示在位配置和位置，按验收单追溯并展开组件", async ({ page }) => {
  const device = {
    id: "dev",
    asset_code: "DEV-01",
    serial_number: "SN-01",
    model_name: "R760",
    manufacturer_name: "测试制造商",
    configuration_name: "标准配置",
    lifecycle_state: "in_stock",
    location_path: "北京一库 / A03 / 02",
    receipt_id: "receipt",
    receipt_number: "RC-01",
    order_number: "PO-01",
    configuration_version: 1,
    hardware: [
      {
        revision_id: "mem",
        kind: "memory",
        name: "DDR5 128G",
        quantity: 8,
        spec: { capacity_bytes: 128 * 2 ** 30 },
      },
    ],
    warranty: { start_date: "2026-01-01", end_date: "2099-01-01" },
    accepted_at: "2026-01-01T12:00:00Z",
  }
  const prices: string[] = []
  await page.route("**/api/v1/**", (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname.replace("/api/v1", "")
    let data: unknown = { items: [], total: 0 }
    if (path === "/auth/setup") data = { initialized: true }
    if (path === "/auth/me")
      data = {
        id: "reader",
        username: "reader",
        roles: [],
        permissions: [
          "assets",
          "assets:devices",
          "assets:devices:read",
          "receipts:read",
          "arrival-orders:pricing",
        ],
        preferences: {},
      }
    if (path === "/asset-management/metadata") data = { capabilities: {} }
    if (path === "/assets/devices")
      data = {
        items: [
          {
            ...device,
            hardware: [
              ...device.hardware,
              {
                kind: "cpu",
                revision_id: "cpu",
                name: "测试-CPU 64核",
                quantity: 2,
                spec: { cores: 64 },
              },
              {
                kind: "disk",
                revision_id: "disk",
                name: "数据盘",
                quantity: 12,
                spec: { media_type: "SSD" },
              },
              {
                kind: "disk",
                revision_id: "boot",
                name: "系统盘",
                quantity: 4,
                spec: { media_type: "SSD" },
              },
              { kind: "nic", revision_id: "nic", name: "双口网卡", quantity: 2, spec: {} },
            ],
          },
        ],
        total: 1,
      }
    if (path === "/assets/devices/dev") data = device
    if (path === "/assets/devices/dev/ports") data = []
    if (path.endsWith("/current-configuration"))
      data = { configuration_version: 1, component_count: 8 }
    if (path.endsWith("/original-configuration"))
      data = {
        snapshot: { name: "R760" },
        photos: [],
        hardware: [{ ...device.hardware[0], quantity: 4 }],
      }
    if (path.endsWith("/current-configuration/items"))
      data = {
        total: 1,
        items: [
          {
            id: "alloc",
            slot_key: "DIMM-01",
            part: {
              part_model_revision_id: "mem",
              serial_number: "MEM-01",
              internal_code: "PART-01",
            },
          },
        ],
      }
    if (url.searchParams.get("include_cost") === "true" || path.endsWith("/acquisition-cost"))
      prices.push(path)
    return route.fulfill({ json: { code: 200000, data } })
  })
  await page.goto("/assets/devices")
  const config = page.getByRole("button", { name: "查看完整装机配置" })
  await expect(config).toContainText("2 x 测试-CPU 64核")
  await expect(config).toContainText("8 x DDR5 128G")
  await expect(config).toContainText("12 x 数据盘")
  expect(await config.locator("xpath=ancestor::td").evaluate((td) => td.clientWidth)).toBeLessThan(
    400,
  )
  await config.click()
  await expect(page.getByText("2 x 双口网卡", { exact: true })).toBeVisible()
  await expect(page.getByText("4 x 系统盘", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByText(device.location_path)).toBeVisible()
  await expect(page.getByText("当前配置版本")).toHaveCount(0)
  await expect(page.getByRole("link", { name: "RC-01" })).toHaveAttribute(
    "href",
    "/receipts/receipt",
  )
  const filtered = page.waitForRequest(
    (r) => new URL(r.url()).searchParams.get("receipt_number") === "RC-01",
  )
  await page.getByPlaceholder("输入验收单号筛选…").fill("RC-01")
  await filtered
  await page.getByRole("link", { name: "DEV-01", exact: true }).click()
  await expect(page).toHaveURL(/\/assets\/devices\/dev$/)
  await page.locator("summary").filter({ hasText: "DDR5 128G × 8" }).click()
  await expect(page.getByText("MEM-01", { exact: true })).toBeVisible()
  await expect(page.getByText(/当前槽位: DIMM-01/)).toBeVisible()
  await page.getByRole("tab", { name: "配置差异对比" }).click()
  await expect(page.getByText("内存 512 GB", { exact: true })).toBeVisible()
  await expect(page.getByText("内存 1 TB", { exact: true })).toBeVisible()
  await page.getByRole("tab", { name: "端口实例" }).click()
  await expect(page.getByText("暂无有效端口")).toBeVisible()
  await expect(page.getByRole("button", { name: "补建预览" })).toHaveCount(0)
  await expect(page.getByRole("link", { name: "端口历史" })).toHaveCount(0)
  expect(prices).toEqual([])
})

test("订单管理员可在台账列设置中查看零元与缺价", async ({ page }) => {
  let requestedCost = false
  await page.route("**/api/v1/**", (route) => {
    const url = new URL(route.request().url())
    let data: unknown = { items: [], total: 0 }
    if (url.pathname.endsWith("/auth/setup")) data = { initialized: true }
    if (url.pathname.endsWith("/auth/me"))
      data = {
        id: "manager",
        username: "manager",
        roles: [{ code: "order-admin", status: 1 }],
        permissions: [
          "assets",
          "assets:devices",
          "assets:devices:read",
          "arrival-orders:pricing",
          "api:GET:/api/v1/assets/devices/:id/acquisition-cost",
        ],
        preferences: {},
      }
    if (url.pathname.endsWith("/assets/devices")) {
      requestedCost = url.searchParams.get("include_cost") === "true"
      data = {
        items: [
          { id: "free", asset_code: "FREE", purchase_price_cents: 0 },
          { id: "old", asset_code: "OLD" },
        ],
        total: 2,
      }
    }
    return route.fulfill({ json: { code: 200000, data } })
  })
  await page.goto("/assets/devices")
  await expect(page.getByText("FREE", { exact: true })).toBeVisible()
  await expect(page.getByRole("columnheader", { name: "含税采购单价" })).toHaveCount(0)
  await page.getByRole("button", { name: "表格设置" }).click()
  await page.getByRole("checkbox", { name: "显示含税采购单价" }).click()
  await page.keyboard.press("Escape")
  await expect(page.getByText("¥0.00", { exact: true })).toBeVisible()
  await expect(page.getByText("金额未知", { exact: true })).toBeVisible()
  expect(requestedCost).toBe(true)
})

test("端口历史保留已拆板卡、模块和工单来源，按权限显示工单链接", async ({ page }) => {
  const permissions = ["assets", "assets:devices", "assets:devices:read", "assets:devices:history"]
  const record = {
    id: "old-1",
    kind: "port",
    device_id: "dev",
    asset_code: "AS-01",
    port_id: "old-port",
    port_name: "FC0",
    slot_key: "PCI-1",
    part_item_id: "part",
    part_sn: "HBA-OLD",
    part_code: "PART-01",
    valid_from: "2026-11-01T01:00:00Z",
    valid_until: "2026-11-02T01:00:00Z",
    number: "0",
    start_order_id: "first",
    start_order: "WO-01",
    end_order_id: "second",
    end_order: "WO-02",
    wwpn: "100000000012ABCD",
    record_version: 1,
    observed_at: "2026-11-01T02:00:00Z",
    source: "现场核对",
  }
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname
    let data: unknown = { items: [], total: 0 }
    if (path.endsWith("/auth/setup")) data = { initialized: true }
    if (path.endsWith("/auth/me"))
      data = { id: "reader", username: "reader", roles: [], permissions, preferences: {} }
    if (path.endsWith("/assets/ports/history"))
      data = {
        items: [
          record,
          {
            ...record,
            id: "module-1",
            kind: "module",
            part_code: "MOD-01",
            part_sn: "OPTIC-OLD",
            module_sn: "OPTIC-OLD",
          },
        ],
        total: 2,
      }
    return route.fulfill({ json: { code: 200000, message: "ok", data } })
  })
  await page.goto("/assets/ports/history")
  await expect(page.getByRole("cell", { name: "100000000012ABCD 未知" })).toBeVisible()
  await expect(page.getByText("HBA-OLD", { exact: true })).toBeVisible()
  await expect(page.getByText("光模块", { exact: true })).toBeVisible()
  await expect(page.getByText("WO-02", { exact: true })).toHaveCount(2)
  await expect(page.getByRole("link", { name: "WO-02" })).toHaveCount(0)
  permissions.push("work-orders:read")
  await page.reload()
  await expect(page.getByRole("link", { name: "WO-02" }).first()).toHaveAttribute(
    "href",
    "/work-orders/second",
  )
})
