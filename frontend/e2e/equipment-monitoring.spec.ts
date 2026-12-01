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
      contracts: [],
      equipment: { facts: [], breakdown: [], breakdown_title: "在位分布" },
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
    await expect(page.getByText("在位配置汇总")).toBeVisible()
    await page.getByRole("tab", { name: "位置与维保" }).click()
    await expect(page.getByText("机房 A", { exact: true })).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole("tab", { name: "运行监控" }).click()
    await expect(page.getByText(metric, { exact: true })).toBeVisible()
    await expect(page.getByText("待接入采集")).toBeVisible()
    await expect(page.getByText("暂无采样")).toBeVisible()
    expect(errors).toEqual([])
  })
}
