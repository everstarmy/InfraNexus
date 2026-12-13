import { expect, test, type Page } from "@playwright/test"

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
      if (route.request().resourceType() === "eventsource") return route.fulfill({ status: 204 })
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
      await expect(
        page.getByRole("region", { name: "运行概览" }).getByText("活动告警：—（待采集）"),
      ).toBeVisible()
      await page.setViewportSize({ width: 1920, height: 1080 })
      const subsystems = page.getByRole("region", { name: "硬件装机配置摘要" })
      const cpu = subsystems.getByRole("article").filter({ hasText: "处理器 (CPU)" })
      const disk = subsystems.getByRole("article").filter({ hasText: "本地磁盘与阵列卡" })
      await expect(cpu.getByText("测试处理器")).toBeVisible()
      await expect(disk.getByText("测试阵列控制器")).toBeVisible()
      await expect
        .poll(async () =>
          Math.abs((await disk.boundingBox())!.height - (await cpu.boundingBox())!.height),
        )
        .toBeLessThan(1)
      await expect(disk.getByRole("button", { name: "下一项本地磁盘与阵列卡" })).toBeVisible()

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

async function mockSwitch(page: Page, device: { id: string; [key: string]: unknown }) {
  await page.route("**/api/v1/**", async (route) => {
    if (route.request().resourceType() === "eventsource") return route.fulfill({ status: 204 })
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
    if (path.endsWith("/assets/devices/" + device.id)) data = device
    if (device.id === "x7" && path.endsWith("/current-configuration/items"))
      data = {
        items: [
          {
            id: "a",
            slot_key: "3/12",
            part: { id: "optic-1", internal_code: "PART-001", part_model_revision_id: "optic" },
          },
        ],
        page: 1,
        total: 1,
        page_size: 100,
      }
    await route.fulfill({ json: { code: 200000, message: "ok", data } })
  })
}

test("华为 OEM 型号按实际插位展示，按 Index 定位 QSFP 通道", async ({ page }) => {
  const device = {
    id: "oem",
    category: "fc_switch",
    model_name: "SNS3664",
    serial_number: "SNS-01",
    asset_code: "FC-01",
    lifecycle_state: "in_service",
    configuration_version: 1,
    hardware: [],
    observation: {
      health: "healthy",
      source: "测试",
      observed_at: "2026-12-12T01:00:00Z",
      alerts: [],
      logical_config: [{ kind: "port", name: "FC-51", attributes: { index: "99" } }],
    },
  }
  await mockSwitch(page, device)
  const panel = page.getByRole("region", { name: "端口与光模块" })
  await page.goto("/assets/fc-switches/oem")
  await expect(panel.getByRole("heading", { name: /Brocade G620/ })).toBeVisible()
  await expect(panel.getByRole("button", { name: /^QSFP / })).toHaveCount(4)
  await panel.getByLabel("定位方式").selectOption("index")
  await panel.getByLabel("端口定位值").fill("99")
  await panel.getByRole("button", { name: "定位", exact: true }).click()
  await expect(panel.getByRole("button", { name: "QSFP 48–51", pressed: true })).toBeInViewport()
  await expect(panel.getByRole("button", { name: "Port 51", pressed: true })).toBeVisible()
  for (const [code, model, total] of [
    ["SNS2224", "6505", 24],
    ["SNS2248", "6510", 48],
    ["SNS3096", "6520", 96],
  ] as const) {
    device.model_name = code
    await page.reload()
    await expect(panel.getByRole("heading", { name: new RegExp("Brocade " + model) })).toBeVisible()
    await expect(panel.getByRole("button", { name: /^SFP\+ / })).toHaveCount(total)
    await expect(panel.getByRole("button", { name: /^(QSFP |SFP-DD )/ })).toHaveCount(0)
    await panel.getByRole("button", { name: "SFP+ " + (total - 1), exact: true }).click()
    await expect(panel.getByText("Port " + (total - 1), { exact: true })).toBeVisible()
  }
})

test("X7-8 从组件链接定位端口，并按 Index 跨刀片定位双通道", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const device = {
    id: "x7",
    category: "fc_switch",
    model_name: "Brocade X7-8",
    serial_number: "SAN-01",
    asset_code: "SW-01",
    lifecycle_state: "in_service",
    configuration_version: 1,
    hardware: [
      {
        revision_id: "optic",
        kind: "optical_module",
        name: "64G SWL",
        quantity: 1,
        spec: { speed_mbps: 64000 },
      },
    ],
    observation: {
      health: "healthy",
      observed_at: "2026-12-12T02:00:00Z",
      source: "测试",
      alerts: [],
      logical_config: [
        { kind: "port", name: "3/12", attributes: { blade_model: "FC64-48", index: "108" } },
        { kind: "port", name: "12/13", attributes: { blade_model: "FC64-64", index: "109" } },
      ],
    },
  }
  await mockSwitch(page, device)
  await page.goto("/assets/fc-switches/x7#part-optic-1")
  const panel = page.getByRole("region", { name: "端口与光模块" })
  await expect(panel.getByText("Index 108", { exact: true })).toBeVisible()
  await expect(panel.getByRole("link", { name: /PART-001/ })).toHaveAttribute(
    "href",
    "/assets/components/optic-1",
  )
  await panel.getByLabel("定位方式").selectOption("index")
  await panel.getByLabel("端口定位值").fill("109")
  await panel.getByRole("button", { name: "定位", exact: true }).click()
  await expect(
    panel.getByRole("button", { name: "槽位 12 · FC64-64", pressed: true }),
  ).toBeInViewport()
  const cage = panel.getByRole("button", { name: "SFP-DD 12/12·13", pressed: true })
  await expect(cage).toBeInViewport()
  await expect(panel.getByText("Slot/Port 12/13")).toHaveClass(/text-primary/)
  await cage.click()
  await expect(panel.getByText("Slot/Port 12/12")).toHaveClass(/text-primary/)
  await panel.getByRole("button", { name: "Slot/Port 12/13" }).click()
  await expect(panel.getByRole("button", { name: "Slot/Port 12/13", pressed: true })).toBeVisible()
  await expect(panel.getByText("Index 109", { exact: true })).toBeVisible()
})

test("无采集时按端口追溯手工台账，生效成员与定义隔离", async ({ page }) => {
  const host = "10:00:00:00:00:00:00:01"
  const target = "50:00:00:00:00:00:00:02"
  const row = (
    kind: string,
    name: string,
    members: string[] = [],
    attributes: Record<string, string> = {},
  ) => ({ kind, name, context: "SAN_A", fid: 10, members, attributes })
  const device = {
    id: "san",
    category: "fc_switch",
    model_name: "SNS3664",
    serial_number: "SAN001",
    asset_code: "FC01",
    lifecycle_state: "in_service",
    configuration_version: 1,
    hardware: [],
    san: {
      version: 1,
      updated_at: "2026-12-12T01:00:00Z",
      objects: [
        row("port", "9", [], { index: "12", state: "Online", domain: "3" }),
        row("endpoint", host, [], {
          role: "initiator",
          port: "9",
          server: "DB-SRV-01",
          hba: "HBA 1",
        }),
        row("endpoint", target, [], { role: "target", storage: "OceanStor 6800" }),
        row("alias", "db_hba", [host]),
        row("zone", "Z_DRAFT", ["db_hba", target]),
        row("active_config", "CFG_A", ["Z_PROD"]),
        row("effective_zone", "Z_PROD", [host, target]),
        row("mapping", "LUN 042", [host, target]),
      ],
    },
  }
  await mockSwitch(page, device)
  await page.route("**/api/v1/assets/devices/san/san", async (route) => {
    const body = route.request().postDataJSON()
    expect(route.request().method()).toBe("PUT")
    expect(route.request().headers()["idempotency-key"]).toBeTruthy()
    expect(body.expected_version).toBe(1)
    device.san = { ...device.san, version: 2, objects: body.objects }
    await route.fulfill({ json: { code: 200000, message: "ok", data: device.san } })
  })
  await page.goto("/assets/fc-switches/san")
  const panel = page.getByRole("region", { name: "端口与光模块" })
  await panel.getByLabel("面板着色").selectOption("links")
  const port = panel.getByRole("button", { name: "SFP+ 9", exact: true })
  await expect(port).toHaveAttribute("data-status", "online")
  await expect(panel.getByRole("button", { name: "SFP+ 8", exact: true })).toHaveAttribute(
    "data-status",
    "unknown",
  )
  await port.click()
  await expect(panel.getByText("DB-SRV-01 · HBA 1")).toBeVisible()
  await expect(panel.getByText("定义 Zone · Z_DRAFT")).toBeVisible()
  await expect(panel.getByText("共同生效 Zone · Z_PROD")).toBeVisible()
  await expect(panel.getByText("已登记映射 · LUN 042")).toBeVisible()
  await panel.getByRole("button", { name: "编辑端口" }).click()
  const form = page.getByRole("dialog", { name: "编辑交换机端口" })
  await form.getByLabel("Index", { exact: true }).fill("13")
  await form.getByRole("button", { name: "保存记录" }).click()
  await expect(panel.getByText("Index 13", { exact: true })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await panel.getByRole("link", { name: /查看逻辑配置/ }).click()
  await page.getByRole("button", { name: /^Active Config/ }).click()
  await expect(page.getByRole("heading", { name: "CFG_A" })).toBeVisible()
  await expect(page.getByRole("heading", { name: "Z_DRAFT" })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
