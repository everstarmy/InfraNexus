import { choose } from "./fixtures/select"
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
      if (path.endsWith("/assets/devices/unit-1/ports")) data = []
      if (path.endsWith("/assets/devices/unit-1/ports/preview"))
        data = {
          configuration_version: 2,
          preview_hash: "simulated",
          existing_count: 0,
          create_count: 0,
          unknown_count: 1,
          conflict_count: 1,
          hosts: ["missing_slot", "duplicate_slot"].map((issue, i) => ({
            host_id: "part-" + i, name: "双口 FC", slot_key: i ? "SLOT-3" : "",
            options: [], missing: [], existing: 0, issue, revision_no: 1,
          })),
        }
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
    await page.getByRole("tab", { name: "端口实例" }).click()
    await page.getByRole("button", { name: "补建预览" }).click()
    const plan = page.getByRole("region", { name: "端口补建预览" })
    await expect(plan.getByText(/未登记槽位，本次跳过/)).toBeVisible()
    await expect(plan.getByText(/多个组件指向同一槽位/)).toBeVisible()
    await expect(plan.getByRole("button", { name: "补建端口" })).toBeDisabled()
    expect(await plan.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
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
    if (device.id === "oem" && path.endsWith("/assets/devices/oem/ports"))
      data = [{ id: "qsfp-0", protocol: "FC", port_name: "QSFP0",
        terminations: ["48", "49", "50", "51"].map(number => ({ number })) }]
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
      logical_config: ["online", "offline", "no_module", "no_light"].map((state, i) => ({
        kind: "port",
        name: "FC-" + (48 + i),
        attributes: { index: String(96 + i), "physical-states": state },
      })),
    },
  }
  await mockSwitch(page, device)
  const panel = page.getByRole("region", { name: "端口与光模块" })
  await page.goto("/assets/fc-switches/oem")
  await expect(panel.getByRole("heading", { name: /Brocade G620/ })).toBeVisible()
  await expect(panel.getByRole("button", { name: /^QSFP / })).toHaveCount(4)
  await expect(panel.locator(".fc-cage")).toHaveCount(52)
  await expect(panel.locator(".fc-led")).toHaveCount(64)
  const qsfp = panel.getByRole("button", { name: "QSFP 48–51", exact: true })
  const lights = qsfp.locator(".fc-led")
  await expect(lights).toHaveCount(4)
  for (const [i, state] of ["online", "offline", "no_module", "inactive"].entries()) {
    await expect(lights.nth(i)).toHaveAttribute("data-status", state)
    await expect(lights.nth(i)).toHaveCSS("animation-name", i === 0 ? "fc-online" : "none")
    await lights.nth(i).click()
    await expect(
      panel.getByRole("button", { name: "Port " + (48 + i), pressed: true }),
    ).toBeVisible()
  }
  await expect(panel.getByRole("link", { name: "查看端口详情 · QSFP0" })).toHaveAttribute("href", "/assets/ports/qsfp-0")
  await qsfp.press("ArrowLeft")
  await expect(lights.nth(2)).toHaveAttribute("data-selected", "true")
  await choose(panel.getByLabel("定位方式"), "index")
  await panel.getByLabel("端口定位值").fill("99")
  await panel.getByRole("button", { name: "定位", exact: true }).click()
  await expect(panel.getByRole("button", { name: "QSFP 48–51", pressed: true })).toBeInViewport()
  await expect(panel.getByRole("button", { name: "Port 51", pressed: true })).toBeVisible()
  await expect(lights.nth(3)).toHaveAttribute("data-selected", "true")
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
  await choose(panel.getByLabel("定位方式"), "index")
  await panel.getByLabel("端口定位值").fill("109")
  await panel.getByRole("button", { name: "定位", exact: true }).click()
  await expect(
    panel.getByRole("button", { name: "槽位 12 · FC64-64", pressed: true }),
  ).toBeInViewport()
  const cage = panel.getByRole("button", { name: "SFP-DD 12/12·13", pressed: true })
  await expect(cage).toBeInViewport()
  await expect(cage.locator(".fc-led")).toHaveCount(2)
  await expect(cage.locator(".fc-led[data-selected]")).toHaveAttribute("data-port", "13")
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
  await choose(panel.getByLabel("面板着色"), "links")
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

test("G730 单通道和双通道灯分别按 physical-states 着色，支持暂停与减少动态效果", async ({
  page,
}) => {
  const states = ["online", "offline", "no_module", "No_Light", "online", "offline"]
  await mockSwitch(page, {
    id: "lights",
    category: "fc_switch",
    model_name: "G730",
    asset_code: "LED-01",
    serial_number: "LED-01",
    lifecycle_state: "in_service",
    hardware: [],
    configuration_version: 1,
    observation: {
      source: "测试",
      health: "unknown",
      observed_at: "2026-12-12T01:00:00Z",
      logical_config: states.map((s, i) => ({
        name: String(i < 4 ? i : i + 92),
        kind: "port",
        context: "SAN_A",
        members: [],
        attributes: { "physical-states": s },
      })),
    },
  })
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.goto("/assets/fc-switches/lights")
  const panel = page.getByRole("region", { name: "端口与光模块" })
  await expect(panel.getByLabel("面板着色")).toContainText("端口状态")
  await expect(panel.locator(".fc-cage")).toHaveCount(112)
  await expect(panel.locator(".fc-led")).toHaveCount(128)
  const dd = panel.getByRole("button", { name: "SFP-DD 96·97", exact: true })
  const left = dd.locator(".fc-led").first()
  const right = dd.locator(".fc-led").last()
  await expect(dd.locator(".fc-led")).toHaveCount(2)
  await expect(left).toHaveAttribute("data-status", "online")
  await expect(right).toHaveAttribute("data-status", "offline")
  await expect(left).toHaveCSS("animation-name", "fc-online")
  await expect(right).toHaveCSS("animation-name", "none")
  await right.click()
  await expect(panel.getByRole("button", { name: "Port 97", pressed: true })).toBeVisible()
  await left.click()
  await expect(panel.getByRole("button", { name: "Port 96", pressed: true })).toBeVisible()
  const colors = new Set<string>()
  for (const [i, state] of ["online", "offline", "no_module", "inactive", "unknown"].entries()) {
    const port = panel.getByRole("button", { name: "SFP+ " + i, exact: true })
    await expect(port).toHaveAttribute("data-status", state)
    const light = port.locator(".fc-led")
    await expect(light).toHaveCSS("border-radius", "50%")
    await expect(light).toHaveCSS("animation-name", i === 0 ? "fc-online" : "none")
    colors.add(await light.evaluate((el) => getComputedStyle(el).backgroundColor))
  }
  expect(colors.size).toBe(5)
  const toggle = panel.getByRole("switch", { name: "在线闪烁" })
  const led = panel.locator('.fc-led[data-port="0"]')
  await toggle.click()
  await expect(left).toHaveCSS("animation-name", "none")
  await expect(led).toHaveCSS("animation-name", "none")
  await toggle.click()
  await expect(led).toHaveCSS("animation-name", "fc-online")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await expect(led).toHaveCSS("animation-name", "none")
  await expect(toggle).toBeHidden()
  await choose(panel.getByLabel("面板着色"), "modules")
  await expect(panel.locator(".fc-led").first()).toHaveCSS("animation-name", "none")
})

test("F02 批次、通道读数、探测恢复及台账冲突", async ({ page }) => {
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()) })
  const at = "2026-12-20T01:01:00Z"
  const probe = { capability: "probe", state: "failed", at, task_id: "33333333", priority: 1 }
  const device = {
    id: "panel", category: "fc_switch", model_name: "G620", serial_number: "TEST",
    asset_code: "FC-LAB", lifecycle_state: "in_service", configuration_version: 1, hardware: [],
    panel_samples: [
      { capability: "configuration", at, task_id: "11111111", state: "succeeded" },
      { capability: "performance", at, task_id: "22222222", state: "succeeded" }, probe,
    ],
    san: { version: 1, objects: [{ kind: "port", name: "1", attributes: { index: "7", state: "offline" }, members: [], context: "Lab" }] },
    observation: {
      source: "Brocade FOS REST", firmware: "v9.1.1d2", observed_at: at, health: "healthy",
      sample_times: { configuration: at, performance: at },
      system_info: { "blade.0": "sw blade", "blade.0.state": "enabled" },
      logical_config: [0,1].map(i => ({kind: "port", name: "0/"+i, context: "Lab", members: [],
        attributes: { index: String(i), "default-index": String(i+10), "physical-state":"online", "pod-license-status": String(!i), speed: "32", wwpn:"20:00:00:00:00:00:00:0"+i }})),
      metrics: [{subject:"0/0", key:"port_crc_errors",value:0},{subject:"0/0",key:"fos_rx_power_raw",value:1234},{subject:"0/1",key:"port_crc_errors",value:37}],
    },
  }
  await mockSwitch(page, device)
  await page.goto("/assets/fc-switches/panel")
  const panel = page.getByRole("region", { name: "端口与光模块" })
  const metrics = panel.getByRole("group", {name:"端口性能快照"})
  await expect(panel.getByText(/最近探测失败/)).toBeVisible()
  await expect(panel).toHaveAttribute("data-blink","false")
  await expect(panel).toContainText("批次 22222222")
  await expect(panel).toContainText("POD 授权 1 / 2")
  await choose(panel.getByLabel("定位方式"), "default")
  await panel.getByLabel("端口定位值").fill("10")
  await panel.getByRole("button", {name:"定位",exact:true}).click()
  await expect(panel.getByRole("button",{name:"SFP+ 0",exact:true,pressed:true})).toBeVisible()
  await expect(metrics.getByText("0",{exact:true})).toBeVisible()
  await expect(metrics).toContainText("1234")
  await expect(panel).toContainText("Default Index 10")
  await expect(panel).toContainText("协商速率 (Gbit/s) 32")
  await expect(panel).toContainText("WWPN 20:00:00:00:00:00:00:00")
  if (process.env.F02_QA) {
    await page.setViewportSize({width:1440,height:1050})
    await panel.evaluate(el=>el.scrollIntoView({block:"center"}))
    await panel.screenshot({path:"/private/tmp/infranexus-f02-panel.png"})
  }
  probe.state="succeeded"
  probe.priority=2
  await page.reload()
  await expect(panel).toContainText("连通性探测 · 成功 · 入口优先级 2")
  await expect(panel.getByText(/最近探测失败/)).toHaveCount(0)
  await page.setViewportSize({width:390,height:844})
  const conflict=panel.getByRole("button",{name:"SFP+ 1",exact:true})
  await expect(conflict).toHaveAttribute("data-status","conflict")
  await conflict.click()
  await expect(panel.getByText(/台账与快照冲突/)).toBeVisible()
  await expect(metrics.getByText("37",{exact:true})).toBeVisible()
  await expect(metrics).not.toContainText("1234")
  await expect(metrics.getByText("未知",{exact:true})).toHaveCount(3)
  expect(await panel.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
  if (process.env.F02_QA) {
    await metrics.evaluate(el=>el.scrollIntoView({block:"center"}))
    await page.screenshot({path:"/private/tmp/infranexus-f02-mobile.png"})
  }
  await expect(page.locator("vite-error-overlay")).toHaveCount(0)
  expect(errors).toEqual([])
})

for (const server of [true, false]) {
  test(server ? "H02 整机摘要与 RAID 成员" : "H01 容量、端口与组成员时间", async ({ page }) => {
    const errors: string[] = []
    page.on("pageerror", e => errors.push(e.message))
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()) })
    const at = "2026-12-21T09:25:27Z"
    const model = server ? "UniServer R4900 G5" : "OceanStor Dorado 6000"
    const device = {
      id: "demo", category: server ? "server" : "storage", model_name: model,
      serial_number: "TEST", asset_code: "LAB", lifecycle_state: "in_service", configuration_version: 1, hardware: [],
      monitoring:{status:"connected",planned_source:server?"Redfish":"OceanStor",metrics:[
        {key:server?"temperature":"pool_free_bytes",label:server?"温度传感器":"存储池可用容量",scope:server?"sensor":"pool",unit:server?"°C":"B",
         readings:[20,32].map((v,i)=>({subject:"S-"+i,value:server?v:v*1024**4,source:"demo",observed_at:at}))},
      ]},
      automatic_attempts:[
        {capability:"performance",state:"expired",started_at:at},
        {capability:"probe",state:"succeeded",priority:2,started_at:at},
        {capability:"health",state:"failed",reason:"authentication",started_at:at},
      ],
      observation: {
        source: server ? "h3c.redfish" : "huawei.oceanstor",
        observed_at: at, firmware: server ? "Demo" : "V600R005C50", health: "healthy",
        sample_times: { configuration: at, performance: at, health: at },
        system_info: server ? {
          model, "inventory.cpu":"2",memory_gib:"512","inventory.memory":"8","inventory.disk":"4","inventory.fan":"12",
          "inventory.power-supply":"2","inventory.nic":"3","inventory.temperature":"33","inventory.ethernet_port":"8",
          "inventory.raid":"1","inventory.raid_volume":"2", hba_wwpn:"unknown",
        } : {
          model,"inventory.controller":"4","inventory.disk":"66","inventory.fc_port":"32","inventory.pool":"1",
          pool_raw_bytes:String(12*1024**4),pool_total_bytes:String(10*1024**4),pool_used_bytes:String(4*1024**4),
          pool_free_bytes:String(6*1024**4),relations_at:"2026-12-21T08:21:09Z",
        },
        logical_config: server ? [
          {kind:"raid_volume",name:"RAIDStorage0/VD0",members:["DiskFront0","DiskFront1"],attributes:{raid_level:"RAID1",capacity_bytes:"1099511627776"}},
          {kind:"raid_volume",name:"RAIDStorage0/VD1",members:["DiskFront2","DiskFront3"],attributes:{raid_level:"RAID1",capacity_bytes:"1099511627776"}},
        ] : [
          {kind:"fc_port",name:"Port-A",context:"demo",members:[],attributes:{wwpn:"20:00:00:00:00:00:00:01"}},
          {kind:"lun_group",name:"Group-A",context:"demo",members:["Volume-A"]},
        ],
      },
    }
    await mockSwitch(page,device)
    const trendRequests:string[]=[]
    await page.route("**/api/v1/collection/metrics/demo?*",route=>{
      const q=new URL(route.request().url()).searchParams
      trendRequests.push([q.get("key"),q.get("subject"),q.get("tier")].join("/"))
      const points=[0,1,4,5].map((x,i)=>{
        const value=(server?1:1024**4)*(20+i)
        return {time:new Date(Date.parse(q.get("to")!)-(7-x)*60000).toISOString(),value,min:value,max:value,last:value,count:1,gap:i===2,coverage:1}
      })
      return route.fulfill({json:{code:200000,message:"ok",data:{enabled:true,points,from:q.get("from"),to:q.get("to"),tier:"raw"}}})
    })
    await page.goto("/assets/"+(server?"servers":"storage")+"/demo")
    const automatic = page.getByRole("region",{name:"自动采集状态"})
    await expect(automatic.getByText("认证失败")).toBeVisible()
    await expect(automatic.getByText("成功 · 备用地址 2")).toBeVisible()
    await automatic.getByRole("button",{name:"刷新采集状态"}).click()
    const section=page.getByRole("region",{name:"采集清单"})
    await expect(section.getByRole("heading",{name:model+" · 采集清单"})).toBeVisible()
    if(server){
      await expect(section).toContainText("DiskFront0、DiskFront1")
      await expect(section).toContainText("HBA WWPN未知")
    }else{
      await expect(section).toContainText("6 TB")
    }
    await section.evaluate(el=>el.scrollIntoView({block:"center"}))
    if(process.env.EXPANSION_QA)await section.screenshot({path:"/private/tmp/infranexus-"+device.category+".png"})
    await page.setViewportSize({width:390,height:844})
    expect(await section.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
    await page.getByRole("tab",{name:"运行监控"}).click()
    const trend=page.getByRole("region",{name:"性能历史"})
    if(server)await choose(trend.getByLabel("历史指标"), "temperature")
    const key=server?"temperature":"pool_free_bytes"
    await expect.poll(()=>trendRequests.at(-1)).toBe(key+"/S-0/auto")
    await trend.getByLabel(server?"传感器标识":"存储池标识").fill("S-1")
    await expect.poll(()=>trendRequests.at(-1)).toBe(key+"/S-1/auto")
    await expect(trend).toContainText("4 个有效点 · 1 个断点")
    await expect(trend.getByText("23",{exact:true}).first()).toBeVisible()
    expect(await trend.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
    const monitoring=page.getByRole("region",{name:"运行监控"})
    await expect(monitoring.getByText("本次未更新 · 上次读数")).toBeVisible()
    await expect(monitoring).toContainText(server?"20 °C – 32 °C":"20 TB – 32 TB")
    expect(await monitoring.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1)
    if(!server){
      await page.getByRole("tab",{name:"逻辑配置"}).click()
      await expect(page.getByText(/组成员采样于/)).toBeVisible()
      await page.getByRole("button",{name:/FC 前端口/}).click()
      await expect(page.getByText("Port-A",{exact:true})).toBeVisible()
      await expect(page.getByText("Group-A",{exact:true})).toHaveCount(0)
    }
    await expect(page.locator("vite-error-overlay")).toHaveCount(0)
    expect(errors).toEqual([])
  })
}
