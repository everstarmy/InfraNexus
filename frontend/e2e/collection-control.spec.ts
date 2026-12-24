import { choose } from "./fixtures/select"
import { test, expect, type Page } from "@playwright/test"
async function mock(page: Page, category = "fc_switch", shared = false, ready = false, run = true) {
  const configured = category === "fc_switch"
  const devices = ["A", "B"].map((id) => ({
    id,
    asset_code: "UNIT-" + id,
    model_name: "测试型号",
    category,
    hardware: [],
    serial_number: "SN-" + id,
    lifecycle_state: "in_service",
    current_rack_id: "rack-1",
    configuration_version: 1,
    management_ips: [],
    equipment: { facts: [], breakdown: [], breakdown_title: "在位分布" },
  }))
  const rows = devices.map((d, i) => ({
    device_id: d.id,
    asset_code: d.asset_code,
    model_id: "model",
    model_name: d.model_name,
    category,
    adapter: configured ? "brocade.fos" : "",
    version: shared || ready ? 1 : 0,
    can_probe: ready,
    runnable: ready ? ["configuration"] : [],
    targets: shared ? 2 : 1,
    shared_assets: shared ? ["UNIT-A", "UNIT-B"] : [],
    node: "",
    credential: "",
    block: ready ? "" : configured ? "未选择管理地址" : "型号未适配",
    validation_level: "replay",
    enabled: ready,
    addresses: [
      { id: d.id + "1", address: "192.0.2." + (i + 1) },
      { id: d.id + "2", address: "192.0.2." + (i + 3) },
    ],
    address_ids: [] as string[],
  }))
  const commits: unknown[] = []
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname
    if (req.resourceType() === "eventsource") return route.fulfill({ status: 204 })
    let data: unknown = { items: [], total: 0, page: 1, page_size: 20 }
    if (path.endsWith("/auth/setup")) data = { initialized: true }
    if (path.endsWith("/auth/me"))
      data = {
        id: "tester",
        username: "tester",
        is_admin: run,
        permissions: run
          ? ["*"]
          : ["collection:configure", "collection:read", "assets:devices:read"],
        roles: [],
        preferences: {},
      }
    if (path.endsWith("/assets/devices"))
      data = { items: devices, total: 2, page: 1, page_size: 20 }
    if (path.endsWith("/collection/catalog"))
      data = {
        nodes: [{ id: "center", name: "中心" }],
        credentials: [{ id: "credential", name: "只读凭据", kind:"password" }],
        adapters: [{ id: "fos", category: "fc_switch", code: "brocade.fos" }],
      }
    if (path.endsWith("/collection/devices/query"))
      data = rows.filter((d) => req.postDataJSON().ids.includes(d.device_id))
    if (path.endsWith("/collection/policies"))
      data = [
        {
          scope: "global",
          enabled: true,
          capability: "configuration",
          interval_seconds: 21600,
          timeout_seconds: 90,
          version: 1,
        },
      ]
    if (path.endsWith("/collection/test")) {
      commits.push(req.postDataJSON())
      data = { failure: "", address_id: "A1" }
    }
    if (path.endsWith("/collection/tasks")) {
      commits.push(req.postDataJSON())
      data = { id: "job", state: "queued", capability: "configuration" }
    }
    if (path.endsWith("/collection/tasks/job"))
      data = { id: "job", state: "succeeded", capability: "configuration" }
    if (path.endsWith("/collection/credentials")) data = []
    if (path.endsWith("/devices/preview") || path.endsWith("/devices/apply")) {
      const body = req.postDataJSON()
      const items = rows.map((r, i) => ({
        ...r,
        node: "中心",
        credential: "只读凭据",
        enabled: body.enabled,
        address_ids: body.devices[i].address_ids,
        block: "",
        version: 1,
      }))
      if (path.endsWith("/apply")) {
        commits.push(body)
        rows.splice(0, 2, ...items)
      }
      data = { items, ready: true, preview: "verified" }
    }
    return route.fulfill({ json: { code: 200000, message: "ok", data } })
  })
  return commits
}

test("FC 批量采集配置预览、地址优先级与保存", async ({ page }) => {
  const commits = await mock(page)
  await page.goto("/assets/fc-switches")
  const checks = page.getByLabel("勾选该行；按住 Shift 可连续选择")
  await checks.nth(0).click()
  await checks.nth(1).click()
  await page
    .getByRole("button", { name: /批量操作/ })
    .first()
    .click()
  await page.getByRole("button", { name: "配置采集", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await choose(dialog.getByLabel("认证凭据"), "credential")
  await choose(dialog.getByLabel("采集开关"), "on")
  await dialog.getByRole("button", { name: "优先使用 192.0.2.3" }).click()
  await dialog.getByRole("button", { name: "按 IPAM 主备顺序全选" }).click()
  await expect(dialog.getByRole("button",{name:"优先使用 192.0.2.3"})).toBeVisible()
  await dialog.getByRole("button",{name:"优先使用 192.0.2.3"}).click()
  await dialog.getByRole("button", { name: "预览变更" }).click()
  await expect(dialog.getByText("192.0.2.3 → 192.0.2.1")).toBeVisible()
  expect(commits).toHaveLength(0)
  await dialog.getByRole("button", { name: "确认保存" }).click()
  await expect(page.getByRole("heading", { name: "已保存 2 台设备的采集配置" })).toBeVisible()
  await expect(page.getByText("已启用 · 暂无可调度任务")).toHaveCount(2)
  expect(commits).toEqual([
    {
      preview: "verified",
      devices: [
        { device_id: "A", version: 0, address_ids: ["A2", "A1"] },
        { device_id: "B", version: 0, address_ids: ["B1", "B2"] },
      ],
      credential_id: "credential",
      enabled: true,
    },
  ])
})
for (const [route, category] of [
  ["servers", "server"],
  ["storage", "storage"],
]) {
  test(route + " 单台未适配状态", async ({ page }) => {
    await mock(page, category)
    await page.goto("/assets/" + route)
    await page.getByRole("button", { name: "配置采集 UNIT-A" }).click()
    await expect(page.getByText("暂无此类型适配器")).toBeVisible()
    await expect(page.getByRole("button", { name: "立即采集" })).toBeDisabled()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole("button", { name: "预览变更" })).toBeVisible()
    await expect(page.getByRole("dialog")).toBeInViewport()
  })
}

test("凭据创建成功后清除输入的账号和密码", async ({ page }) => {
  await mock(page)
  await page.goto("/assets/fc-switches")
  await page.getByRole("button", { name: "采集凭据" }).click()
  const dialog = page.getByRole("dialog", { name: "采集凭据" })
  await dialog.getByLabel("凭据名称").fill("只读测试")
  const account = dialog.getByLabel("账号", { exact: true })
  const password = dialog.getByLabel("密码", { exact: true })
  await account.fill("reader")
  await password.fill("test-sentinel")
  await expect(password).toHaveAttribute("type", "password")
  await dialog.getByRole("button", { name: "创建凭据" }).click()
  await expect(account).toHaveValue("")
  await expect(password).toHaveValue("")
})

test("共享入口列出同一入口的其他成员", async ({ page }) => {
  await mock(page, "fc_switch", true)
  await page.goto("/assets/fc-switches")
  await page.getByRole("button", { name: "配置采集 UNIT-A" }).click()
  await expect(page.getByText(/UNIT-A、UNIT-B/)).toBeVisible()
})

test("采集策略继承及 SSE 断开后按任务 ID 查询", async ({ page }) => {
  const commits = await mock(page, "fc_switch", false, true)
  await page.goto("/assets/fc-switches")
  await page.getByRole("button", { name: "配置采集 UNIT-A" }).click()
  await page.getByRole("button", { name: "采集策略" }).click()
  await expect(page.getByText("当前来源 · 全局默认")).toBeVisible()
  await expect(page.getByLabel("周期（秒）")).toHaveValue("21600")
  await page.getByRole("button", { name: "立即采集", exact: true }).click()
  await expect(page.getByText("配置 · 采集完成")).toBeVisible({ timeout: 8000 })
  expect(commits).toEqual([{ device_id: "A", version: 1, capability: "configuration" }])
})

test("配置权限不包含执行和策略权限", async ({ page }) => {
  await mock(page, "fc_switch", false, true, false)
  await page.goto("/assets/fc-switches")
  await page.getByRole("button", { name: "配置采集 UNIT-A" }).click()
  await expect(page.getByRole("button", { name: "预览变更" })).toBeVisible()
  await expect(page.getByRole("button", { name: "立即采集" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: "采集策略" })).toHaveCount(0)
})

test("测试连接仅使用已保存设备版本", async ({ page }) => {
  const commands = await mock(page, "fc_switch", false, true)
  await page.goto("/assets/fc-switches")
  await page.getByRole("button", { name: "配置采集 UNIT-A" }).click()
  await page.getByRole("button", { name: "测试连接" }).click()
  await expect(page.getByText("身份验证通过 · 192.0.2.1")).toBeVisible()
  expect(commands).toEqual([{ device_id: "A", version: 1 }])
  await choose(page.getByLabel("采集开关"), "off")
  await expect(page.getByRole("button", { name: "测试连接" })).toBeDisabled()
})

test("卫星审批需人工填写配对码，按身份代次吊销", async ({ page }) => {
  await mock(page)
  let approved = false
  const calls: unknown[] = []
  await page.route("**/api/v1/collection/satellites**", async (route) => {
    const req = route.request()
    if (req.method() === "POST") {
      calls.push(req.postDataJSON())
      approved = true
    }
    const data =
      req.method() === "POST"
        ? true
        : [
            {
              node_id: "fixture-node",
              last_heartbeat_at: "2026-12-19T00:06:00Z",
              backlog_since: "2026-12-19T00:00:00Z",
              queue_depth: 10,
              queue_delta: 4,
              clock_offset_ms: 350,
              free_bytes: 123456,
              gap_count: approved ? 1 : 0,
              recent_gaps: [
                {
                  id: "test",
                  task_id: "sample",
                  reason: "disk_reserve",
                  capability: "performance",
                  observed_at: new Date().toISOString(),
                },
              ],
              request_id: "request",
              state: approved ? "approved" : "pending",
              name: approved ? "测试卫星" : "",
              generation: 2,
              key_fingerprint: "fixture",
              networks: [],
              online: approved,
            },
          ]
    return route.fulfill({ json: { code: 200000, message: "ok", data } })
  })
  await page.goto("/collection/satellites")
  await page.getByRole("button", { name: "审批", exact: true }).click()
  await expect(page.getByLabel("配对码")).toHaveValue("")
  await page.getByLabel("节点名称").fill("测试卫星")
  await page.getByLabel("分组").fill("一组")
  await page.getByLabel("授权网段").fill("192.0.2.0/24")
  await page.getByLabel("离线租约").fill("24")
  await page.getByLabel("配对码").fill("abcdef123456")
  await page.getByRole("button", { name: "批准并签发证书" }).click()
  await expect(page.getByText(/增加 4 · 持续 6 分/)).toBeVisible()
  await expect(page.getByText("350 ms")).toBeVisible()
  await page.getByRole("button", { name: "查看 1 条" }).click()
  await expect(page.getByText(/磁盘安全余量不足/)).toBeVisible()
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "吊销证书" }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "吊销证书" }).click()
  await expect
    .poll(() => calls)
    .toEqual([
      {
        name: "测试卫星",
        group: "一组",
        networks: ["192.0.2.0/24"],
        lease_hours: 24,
        pairing_code: "abcdef123456",
      },
      { generation: 2 },
    ])
})

for (const allowed of [true, false]) {
  test("FC 性能历史 " + (allowed ? "切换精度并断开缺口" : "未授权不可见"), async ({ page }) => {
    await mock(page, "fc_switch", false, true, allowed)
    const requests: string[] = []
    await page.route("**/api/v1/assets/devices/A", (route) =>
      route.fulfill({
        json: {
          code: 200000,
          message: "ok",
          data: {
            id: "A",
            category: "fc_switch",
            asset_code: "unit-A",
            model_name: "测试型号",
            serial_number: "fixture",
            lifecycle_state: "in_service",
            hardware: [],
            management_ips: [],
            configuration_version: 1,
            equipment: { facts: [], breakdown: [], breakdown_title: "在位分布" },
            observation: {
              source: "fixture",
              observed_at: new Date().toISOString(),
              health: "healthy",
              metrics: [{ subject: "0/1", key: "port_rx_rate", value: 22 }],
            },
            monitoring: { status: "connected", metrics: [], planned_source: "FOS" },
          },
        },
      }),
    )
    await page.route("**/api/v1/collection/metrics/A?*", (route) => {
      const q = new URL(route.request().url()).searchParams
      requests.push(q.get("key") + "-" + q.get("subject") + "-" + q.get("tier"))
      const end = new Date(q.get("to")!).getTime()
      const points = [0, 1, 4, 5].map((n, j) => ({
        time: new Date(end - 3600000 + n * 60000).toISOString(),
        value: j,
        count: 1,
        coverage: 1,
        min: j,
        max: j,
        reset: false,
        gap: j === 2,
      }))
      return route.fulfill({
        json: {
          code: 200000,
          message: "ok",
          data: {
            enabled: true,
            tier: q.get("tier") === "auto" ? "raw" : q.get("tier"),
            points,
            from: q.get("from"),
            to: q.get("to"),
          },
        },
      })
    })
    await page.goto("/assets/fc-switches/A#monitoring")
    await expect(page.getByRole("heading", { name: "运行监控" })).toBeVisible()
    if (!allowed) {
      await expect(page.getByRole("heading", { name: "性能历史" })).toHaveCount(0)
      expect(requests).toEqual([])
      return
    }
    await expect(page.getByText(/4 个有效点 · 1 个断点/)).toBeVisible()
    await choose(page.getByLabel("历史指标"), "port_rx_rate")
    await expect.poll(() => requests.at(-1)).toBe("port_rx_rate-0/1-auto")
    await choose(page.getByLabel("历史精度"), "5m")
    await expect(page.getByText(/5 分钟 · 4 个有效点/)).toBeVisible()
    await expect(page.locator("path.recharts-line-curve")).toHaveCount(1)
    await expect
      .poll(
        async () =>
          ((await page.locator("path.recharts-line-curve").getAttribute("d")) ?? "").split("M")
            .length,
      )
      .toBe(3)
  })
}

test("硬件履历、配置对比和核查登记", async ({ page }) => {
  await mock(page)
  const ok = (data: unknown) => ({ json: { code: 200000, message: "ok", data } })
  const time = "2026-12-01T00:00:00Z"
  await page.route("**/api/v1/assets/devices/A", (route) =>
    route.fulfill(
      ok({
        id: "A",
        category: "fc_switch",
        asset_code: "A",
        serial_number: "fixture",
        model_name: "FOS",
        lifecycle_state: "in_service",
        hardware: [],
        management_ips: [],
        configuration_version: 1,
        equipment: { facts: [], breakdown: [], breakdown_title: "在位分布" },
      }),
    ),
  )
  let reviewed = false
  await page.route("**/api/v1/collection/hardware-history/A**", (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({
        evidence_id: "E2",
        action_id: null,
        note: "现场已确认",
      })
      reviewed = true
      return route.fulfill(ok(true))
    }
    return route.fulfill(
      ok({
        purchase: "采购批次一",
        device_model: "FOS",
        accepted_at: time,
        purchased: [{ model: "原始电源", quantity: 2 }],
        accepted: [],
        allocations: [],
        observations: [2, 1].map((v) => ({
          id: "E" + v,
          version: v,
          source: "FOS",
          observed_at: time,
          last_seen_at: time,
          reviewed_at: reviewed ? time : null,
          note: "现场已确认",
          parts: [{ kind: "fan", serial: "F", slot: String(v) }],
        })),
      }),
    )
  })
  await page.route("**/api/v1/collection/config-history/A**", (route) => {
    const v = Number(new URL(route.request().url()).searchParams.get("version"))
    return route.fulfill(
      ok(
        (v ? [v] : [3, 2, 1]).map((version) => ({
          version,
          observed_at: time,
          last_seen_at: time,
          source: "FOS",
          snapshot: { firmware: version === 2 ? "B" : "A", objects: [] },
        })),
      ),
    )
  })
  await page.goto("/assets/fc-switches/A#changes")
  await expect(page.getByText(/原始电源/)).toBeVisible()
  await expect(page.getByText("→ A", { exact: true })).toBeVisible()
  await page.getByLabel("对比起始版本").fill("1")
  await expect(page.getByText("→ A", { exact: true })).toHaveCount(0)
  await page.getByLabel("核查结论").fill("现场已确认")
  await page.getByRole("button", { name: "登记核查" }).click()
  await page.getByRole("alertdialog").getByRole("button").last().click()
  await expect(page.getByText(/已核查 ·/)).toBeVisible()
})

for (const proto of ["snmp", "syslog"]) {
  test(proto + " 接收记录和无副作用历史试算", async ({ page }) => {
    await mock(page)
    const oid = proto === "snmp" ? "1.3.6.1.6.3.1.1.5.3" : "local4.warning"
    const actions: string[] = []
    const analysis = {
      status: "no_rule",
      steps: [],
      variables: [{ oid: "1.2.3", value: "2", type: "Integer", display: "down" }],
      events: [],
    }
    await page.route("**/api/v1/collection/" + proto + "/**", (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname
      let data: unknown
      if (path.endsWith("/catalog"))
        data = {
          enabled: true,
          center: "center",
          builtins: [{ name: "IF-MIB", entries: [{ name: "example", oid: "1.2.3" }] }],
          revisions: [],
        }
      if (path.endsWith("/records"))
        data = [
          {
            id: "test",
            node: "center",
            space: "lab",
            received: new Date().toISOString(),
            source: "192.0.2.1",
            status: "no_rule",
            sample: { kind: "trap", version: "v2c", oid },
            analysis,
          },
        ]
      if (req.method() === "POST") {
        actions.push(path)
        expect(req.postDataJSON().policy.rules[0].prefix).toBe(oid)
        data = { ...analysis, status: "matched", steps: ["rule:hit"] }
      }
      return route.fulfill({ json: { code: 200000, message: "ok", data } })
    })
    await page.goto("/collection/" + proto)
    await page.getByRole("button", { name: oid, exact: true }).click()
    await expect(page.getByText("down", { exact: true })).toBeVisible()
    await page.getByRole("button", { name: "预填规则", exact: true }).click()
    await page.getByRole("button", { name: "历史试算", exact: true }).click()
    await expect(page.getByText(/rule:hit/)).toBeVisible()
    expect(actions).toEqual(["/api/v1/collection/" + proto + "/trial"])
  })
}
test("采集告警确认仍显示活动实例及证据", async ({ page }) => {
  await mock(page)
  let state = "open"
  await page.route("**/api/v1/collection/incidents**", (route) => {
    const r = route.request()
    if (r.method() === "POST") {
      expect(r.postDataJSON().note).toBe("检查光路")
      state = r.postDataJSON().action
    }
    return route.fulfill({
      json: {
        code: 200000,
        message: "ok",
        data:
          r.method() === "POST"
            ? true
            : {
                items: [
                  {
                    id: "a",
                    asset_code: "UNIT-A",
                    resource: "port-1",
                    code: "LINK_DOWN",
                    occurrences: 3,
                    level: "critical",
                    state,
                    last_at: new Date().toISOString(),
                  },
                ],
                steps: [
                  {
                    id: "s",
                    source: "snmp",
                    action: "opened",
                    note: "端口失联",
                    evidence: "event-id",
                  },
                ],
              },
      },
    })
  })
  await page.goto("/collection/incidents")
  await page.getByRole("button", { name: "LINK_DOWN" }).click()
  await expect(page.getByText("端口失联")).toBeVisible()
  await page.getByLabel("处置说明").fill("检查光路")
  await page.getByRole("button", { name: "提交处置" }).click()
  await page.getByRole("button", { name: "确认提交" }).click()
  await expect(page.getByText("已确认", { exact: true })).toBeVisible()
})
test("通知通道启停、测试和未知回执核查", async ({ page }) => {
  await mock(page)
  let enabled = false
  const actions: string[] = []
  await page.route("**/api/v1/collection/forward**", (r) => {
    if (r.request().method() === "POST") {
      const input = r.request().postDataJSON()
      actions.push(input.action)
      if (input.action === "enable") enabled = true
      if (input.action === "confirmed") expect(input.note).toBe("网关核对")
      return r.fulfill({ json: { code: 200000, data: true } })
    }
    return r.fulfill({
      json: {
        code: 200000,
        data: {
          routes: [{ id: "a", name: "值班组", kind: "webhook", enabled, rate: 20 }],
          jobs: [
            {
              id: "job",
              route_id: "a",
              event: "test",
              state: "unknown",
              attempts: 1,
              created_at: new Date().toISOString(),
            },
          ],
        },
      },
    })
  })
  await page.goto("/collection/forward")
  const click = async (name: string) => page.getByRole("button", { name, exact: true }).click()
  await expect(page.getByRole("button", { name: "发送测试" })).toBeDisabled()
  for (const name of ["启用", "发送测试"]) {
    await click(name)
    await click("确认操作")
  }
  await click("登记结果")
  await page.getByLabel("核查依据").fill("网关核对")
  await click("核实已收到")
  await click("确认操作")
  await expect.poll(() => actions).toEqual(["enable", "test", "confirmed"])
})

test("卫星运维按分组选择灰度首台并核对代次", async ({ page }) => {
  await mock(page)
  const posted: unknown[] = []
  await page.route("**/api/v1/collection/satellites**", (route) =>
    route.fulfill({
      json: {
        code: 200000,
        data: ["b", "a"].map((node_id) => ({
          node_id,
          name: "测试节点" + node_id,
          group_name: "机房一",
          state: "approved",
          generation: 2,
          online: true,
          queue_depth: 0,
        })),
      },
    }),
  )
  await page.route("**/api/v1/collection/operations**", (route) => {
    if (route.request().method() === "POST") {
      posted.push(route.request().postDataJSON())
      return route.fulfill({ json: { code: 200000, data: true } })
    }
    return route.fulfill({
      json: {
        code: 200000,
        data: {
          releases: [{ id: "version3", version: "3", platform: "linux/amd64", digest: "fixture" }],
          jobs: [],
        },
      },
    })
  })
  await page.goto("/collection/operations")
  await choose(page.getByLabel("目标节点"), "group-机房一")
  await choose(page.getByLabel("运维动作"), "upgrade")
  await expect(page.getByText(/灰度首台为 测试节点a/)).toBeVisible()
  await expect(page.getByRole("button", { name: "下发操作" })).toBeDisabled()
  await choose(page.getByLabel("目标版本"), "version3")
  await page.getByRole("button", { name: "下发操作" }).click()
  await page.getByRole("button", { name: "确认下发" }).click()
  await expect
    .poll(() => posted)
    .toEqual([
      {
        action: "upgrade",
        canary: 1,
        release: { id: "version3" },
        targets: [
          { node_id: "a", generation: 2 },
          { node_id: "b", generation: 2 },
        ],
      },
    ])
})

test("采集配置跳转到当前设备的管理地址工单", async ({ page }) => {
  await mock(page, "storage")
  await page.goto("/assets/storage")
  await page.getByRole("button", { name: "配置采集 UNIT-A" }).click()
  await page.getByRole("button", { name: "配置管理地址工单" }).click()
  await expect(page).toHaveURL(/work-orders\/new\?task_type=device.management_ip/)
  expect(await page.evaluate(() => Object.keys(history.state.usr.deviceContext))).toEqual(["A"])
})
