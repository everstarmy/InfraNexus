import { expect, test } from "@playwright/test"

for (const [route, category, title, metric, unit] of [
  ["servers", "server", "服务器", "整机功耗", "W"],
  ["fc-switches", "fc_switch", "光纤交换机", "在线 FC 端口", "口"],
  ["storage", "storage", "存储设备", "阵列 IOPS", "IOPS"],
]) {
  test(title + "配置、维保和待接入监控", async ({ page }) => {
    const errors: string[] = []
    page.on("pageerror", (err) => errors.push(err.message))
    const device = {
      id: "unit-1",
      category,
      asset_code: "UNIT-001",
      model_name: "测试型号",
      serial_number: "TEST01",
      lifecycle_state: "in_service",
      hardware: [],
      configuration_version: 2,
      location_path: "机房 A",
      purchase_batch_id: "order-1",
      order_number: "PO-001",
      receipt_id: "receipt-1",
      receipt_number: "RC-001",
      contracts: [
        {
          id: "original",
          source_id: "order-1",
          category: "purchase",
          kind: "original",
          revision: 1,
          number: "PO-CONTRACT",
          warranty: { months: 12 },
        },
        {
          id: "maintenance",
          source_id: "wo-1",
          category: "maintenance",
          kind: "maintenance",
          number: "MA-001",
          current: true,
          warranty: { months: 24 },
        },
      ],
      equipment: { facts: [], breakdown: [], breakdown_title: "在位分布" },
      observation:
        category === "server"
          ? undefined
          : {
              health: "healthy",
              source: "联调采集器",
              observed_at: "2026-12-01T08:00:00Z",
              alerts: [],
              logical_config: [
                {
                  kind: category === "storage" ? "mapping" : "zone",
                  name: "生产主机 A",
                  context: "业务组",
                  members: ["目标端口 A"],
                  attributes: { 配置标识: "UAT-42" },
                },
              ],
            },
      monitoring: {
        status: "not_connected",
        planned_source: "只读测试接口",
        metrics: [{ key: "metric", label: metric, unit, scope: "device", readings: [] }],
      },
    }
    await page.route("**/api/v1/**", async (route) => {
      const path = new URL(route.request().url()).pathname
      let data: unknown = { items: [], total: 0, page: 1, page_size: 20 }
      if (path.endsWith("/auth/setup")) data = { initialized: true }
      if (path.endsWith("/auth/me"))
        data = {
          id: "tester",
          username: "tester",
          is_admin: true,
          permissions: ["*"],
          roles: [],
          preferences: {},
        }
      if (path.endsWith("/assets/devices"))
        data = { items: [device], total: 1, page: 1, page_size: 20 }
      if (path.endsWith("/assets/devices/unit-1")) data = device
      await route.fulfill({ json: { code: 200000, message: "ok", data } })
    })
    await page.goto("/assets/" + route)
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible()
    await page.getByRole("link", { name: /UNIT-001/ }).click()
    await expect(page.getByText("在位硬件明细")).toBeVisible()
    if (category === "server") {
      await expect(page.getByText("尚未采集告警")).toBeVisible()
      await expect(page.getByRole("tab", { name: "逻辑配置" })).toHaveCount(0)
    } else {
      await expect(page.getByText("本次采集无活动告警")).toBeVisible()
      await page.getByRole("tab", { name: "逻辑配置" }).click()
      await expect(page.getByText(/生产主机 A/)).toBeVisible()
      await expect(page.getByText(/目标端口 A/)).toBeVisible()
      await expect(page.getByText("UAT-42")).toBeVisible()
    }
    await page.getByRole("tab", { name: "采购与验收" }).click()
    await expect(page.getByRole("link", { name: "PO-001" })).toHaveAttribute(
      "href",
      "/arrival-orders/order-1",
    )
    await expect(page.getByRole("link", { name: "RC-001" })).toHaveAttribute(
      "href",
      "/receipts/receipt-1",
    )
    await page.getByRole("tab", { name: "位置与维保" }).click()
    await expect(page.getByText("当前维保依据")).toBeVisible()
    await expect(page.getByText(/采购合同 · PO-CONTRACT/)).toBeVisible()
    await expect(page.getByRole("link", { name: "查看登记工单" })).toHaveAttribute(
      "href",
      "/work-orders/wo-1",
    )
    await expect(page.getByRole("tabpanel").getByText("机房 A", { exact: true })).toBeVisible()
    await page.getByText("机位与 IP 履历", { exact: true }).click()
    await expect(page.getByText("机位履历", { exact: true })).toBeVisible()
    await expect(page.getByText("IP 履历", { exact: true })).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole("tab", { name: "运行监控" }).click()
    await expect(page.getByText(metric, { exact: true })).toBeVisible()
    await expect(page.getByText("待接入采集")).toBeVisible()
    await expect(page.getByText("暂无采样")).toBeVisible()
    expect(errors).toEqual([])
  })
}
