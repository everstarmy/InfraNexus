import { expect, test } from "@playwright/test"

const serverHardware = [
  {
    revision_id: "cpu",
    kind: "cpu",
    name: "测试处理器",
    quantity: 2,
    spec: { cores: 64, threads: 128 },
  },
  {
    revision_id: "memory",
    kind: "memory",
    name: "测试内存",
    quantity: 16,
    spec: { capacity_bytes: 128 * 1024 ** 3, memory_generation: "DDR5" },
  },
  ...["NVMe SSD", "SATA SSD", "SAS SSD"].map((name, index) => ({
    revision_id: "disk-" + index,
    kind: "disk",
    name,
    quantity: 4,
    spec: { capacity_bytes: 1024 ** 4, media_type: "SSD", interface: name.split(" ")[0] },
  })),
  {
    revision_id: "controller",
    kind: "controller",
    name: "测试阵列控制器",
    quantity: 1,
    spec: { cache_bytes: 4 * 1024 ** 3 },
  },
]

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
      hardware: category === "server" ? serverHardware : [],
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
    await expect(page.getByRole("heading", { name: title + "资产台账", exact: true })).toBeVisible()
    await page.getByRole("link", { name: /UNIT-001/ }).click()
    await expect(page.getByText("在位硬件明细")).toBeVisible()
    if (category === "server") {
      await expect(page.getByText("尚未采集告警")).toBeVisible()
      await page.setViewportSize({ width: 1920, height: 1080 })
      const subsystems = page.getByRole("region", { name: "硬件装机配置摘要" })
      const cpu = subsystems.getByRole("article").filter({ hasText: "处理器 (CPU)" })
      const disk = subsystems.getByRole("article").filter({ hasText: "本地磁盘与阵列卡" })
      await expect(cpu.getByText("测试处理器")).toBeVisible()
      await expect(disk.getByText("测试阵列控制器")).toBeVisible()
      await expect
        .poll(async () => (await disk.boundingBox())!.height - (await cpu.boundingBox())!.height)
        .toBeGreaterThan(40)

      const nic = subsystems.getByRole("article").filter({ hasText: "网络适配器 (NIC)" })
      const cpuBounds = (await cpu.boundingBox())!
      const nicBounds = (await nic.boundingBox())!
      expect(nicBounds.x).toBe(cpuBounds.x)
      const cardGap = nicBounds.y - (cpuBounds.y + cpuBounds.height)
      expect(cardGap).toBeGreaterThan(0)
      expect(cardGap).toBeLessThan(24)

      await page.setViewportSize({ width: 390, height: 844 })
      const subsystemBounds = (await subsystems.boundingBox())!
      expect(subsystemBounds.x + subsystemBounds.width).toBeLessThanOrEqual(390)
      await expect(cpu.getByText("测试处理器")).toBeVisible()
      await page.setViewportSize({ width: 1920, height: 1080 })
      await expect(page.getByRole("tab", { name: "逻辑配置" })).toHaveCount(0)
    } else {
      await expect(page.getByText("本次采集无活动告警")).toBeVisible()
      await page.getByRole("tab", { name: "逻辑配置" }).click()
      const logicalObject = page
        .getByRole("tabpanel")
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: "生产主机 A" }) })
      await expect(logicalObject.getByText("目标端口 A", { exact: true })).toBeVisible()
      await expect(logicalObject.getByText("UAT-42", { exact: true })).toBeVisible()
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
