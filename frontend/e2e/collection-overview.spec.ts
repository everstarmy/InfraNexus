import { choose } from "./fixtures/select"
import { test, expect, type Page } from "@playwright/test"

async function mock(page: Page, empty = false, draining = false) {
  const at = "2026-12-21T08:00:00Z",
    from = "2026-12-21T07:00:00Z"
  const last = { params: new URLSearchParams(), fail: 0 }
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname
    if (req.resourceType() === "eventsource") return route.fulfill({ status: 204 })
    let data: unknown = { items: [], total: 0 }
    if (path.endsWith("/auth/setup")) data = { initialized: true }
    if (path.endsWith("/auth/me"))
      data = {
        id: "tester",
        username: "tester",
        is_admin: !empty,
        permissions: empty ? ["collection:overview", "assets:devices:read"] : ["*"],
        roles: [],
        preferences: {},
      }
    if (path.endsWith("/collection/incidents")) {
      const platform = url.searchParams.get("scope") === "platform" || url.searchParams.has("id")
      data = {
        items: platform
          ? [
              {
                id: "a1",
                asset_code: "华东节点",
                node_id: "s1",
                code: "platform.backlog",
                title: "持续积压",
                rule: "platform",
                resource: "collector",
                summary: "积压 128 条",
                state: "open",
                level: "warning",
                occurrences: 3,
                auto_muted: true,
                suppressed: true,
                first_at: from,
                last_at: at,
                pending: 0,
                required: 2,
              },
            ]
          : [],
        steps: [
          { id: "e1", note: "卫星离线，暂停通知", action: "offline_hold", source: "platform", at },
        ],
        holds: [],
        platform: platform ? { active: 1, critical: 0, muted: 1 } : undefined,
      }
    }
    if (path.endsWith("/collection/overview")) {
      last.params = url.searchParams
      if (last.fail)
        return route.fulfill({
          status: last.fail,
          json: { code: last.fail * 1000 + 1, message: "读取失败" },
        })
      const tasks = last.params.get("view") === "tasks"
      const runtime = {
        at,
        since: from,
        heap_bytes: 67108864,
        cpu_percent: 32.1,
        goroutines: 42,
        free_bytes: 8589934592,
        lag_ms: 1240,
        skipped: 3,
        merged: 1,
      }
      const stats = {
        count: empty ? 0 : 100,
        p50_ms: 250,
        p95_ms: 2700,
        p99_ms: 8500,
        under_second: 79,
        under_five: 17,
        under_thirty: 3,
        over_thirty: 1,
      }
      data = {
        center: empty ? null : runtime,
        center_enabled: !empty,
        metric_storage: empty
          ? undefined
          : {
              checked_at: at,
              pending: 12,
              oldest: from,
              maintenance_at: at,
              maintenance_failed: true,
              failure_stage: "compression",
              cleaned_at: from,
              bytes: 10 * 2 ** 30,
              daily_bytes: 2 ** 30,
              forecast_bytes: 40 * 2 ** 30,
              tiers: ["raw", "5m", "1h", "1d"].map((tier, i) => ({
                at,
                tier,
                bytes: (4 - i) * 2 ** 30,
                before_bytes: i === 0 ? 900 : 100,
                after_bytes: i === 0 ? 90 : 50,
                compressed: 2,
                chunks: 6,
                cutoff: from,
                removed_chunks: i,
              })),
            },
        capacity: empty
          ? undefined
          : {
              at,
              database_bytes: 100 * 2 ** 30,
              hot_bytes: 2 ** 30,
              archive_bytes: 5 * 2 ** 30,
              index_bytes: 2 ** 30,
              budget_bytes: 120 * 2 ** 30,
              daily_bytes: 2 ** 30,
              forecast_bytes: 130 * 2 ** 30,
              days_left: 20,
              days: 30,
              enabled: true,
              archived: 2048,
              recent: [{ day: "2026-12-19", moved: 2048, failures: 13, removed_at: null }],
              expired: 1024,
              last_move: from,
              last_cleanup: from,
            },
        center_durations: { ...stats, count: 0 },
        durations: stats,
        at,
        from,
        eligible: empty ? 0 : 100,
        enabled: empty ? 0 : 90,
        expected: empty ? 0 : 400,
        fresh: empty ? 0 : 380,
        stale: empty ? 0 : 12,
        missing: empty ? 0 : 8,
        abnormal: empty ? 0 : 5,
        states: empty
          ? {}
          : { succeeded: 294, failed: 4, expired: 2, running: 7, queued: 14, canceled: 5 },
        trend: Array.from({ length: 12 }, (_, i) => ({
          at: new Date(Date.parse(from) + i * 300000).toISOString(),
          succeeded: empty ? 0 : 19 + i,
          failed: !empty && i % 4 === 1 ? 2 : 0,
        })),
        nodes: empty
          ? []
          : [
              {
                id: "s1",
                name: "华东卫星",
                online: draining,
                runtime: { ...runtime, cpu_percent: 15.5, lag_ms: 322, skipped: 0 },
                durations: stats,
                queue: [188, 168, 148, 128].map((depth, i) => ({
                  depth,
                  at: new Date(Date.parse(at) - (3 - i) * 10000).toISOString(),
                })),
                per_minute: draining ? -120 : null,
                drain_seconds: draining ? 64 : null,
                devices: 16,
                depth: 128,
                delta: draining ? -20 : 20,
                since: from,
                heartbeat: draining ? at : from,
                group: "生产区",
              },
            ],
        devices:
          tasks || empty
            ? []
            : ["SAN-01", "SAN-02", "SAN-03"].map((asset, i) => ({
                id: asset,
                asset,
                category: "fc_switch",
                node: "中心",
                model: "G620",
                status: i ? "healthy" : "failed",
                enabled: true,
                block: "",
                checks: ["probe", "configuration", "health", "performance", "alerts"].map(
                  (capability) => ({
                    capability,
                    state: !i && capability === "performance" ? "failed" : "succeeded",
                    reason: "network",
                    sample: from,
                    attempt: at,
                    interval: 3600,
                    freshness: "fresh",
                  }),
                ),
              })),
        tasks:
          !tasks || empty
            ? []
            : [
                {
                  id: "T1",
                  duration_ms: 1234,
                  device_id: "SAN-01",
                  asset: "SAN-01",
                  category: "fc_switch",
                  node: "华东卫星",
                  capability: "performance",
                  state: "failed",
                  reason: "authentication",
                  queued: from,
                  started: from,
                  finished: at,
                  manual: false,
                },
              ],
        total: empty ? 0 : tasks ? 1 : 23,
        page_size: 20,
      }
    }
    return route.fulfill({ json: { code: 200000, message: "ok", data } })
  })
  await page.goto("/collection/overview")
  await expect(page.getByText("任务完成趋势")).toBeVisible()
  return last
}
test("全局统计、异常与卫星任务下钻", async ({ page }) => {
  const last = await mock(page)
  await expect(page.getByText("90%", { exact: true })).toBeVisible()
  await expect(page.getByText("95%", { exact: true })).toBeVisible()
  await expect(page.getByRole("link", { name: "SAN-01" })).toHaveAttribute(
    "href",
    "/assets/fc-switches/SAN-01#monitoring",
  )
  await expect(page.getByText("网络不可达")).toBeVisible()
  await expect(page.getByText("98%", { exact: true })).toBeVisible()
  await page.getByTitle("下一页").click()
  await expect.poll(() => last.params.get("page")).toBe("2")
  await page.getByRole("button", { name: "查看任务" }).first().click()
  await expect.poll(() => last.params.get("device")).toBe("SAN-01")
  expect(last.params.get("page")).toBe("1")
  await page.getByTitle("查看异常设备").click()
  await expect.poll(() => last.params.get("filter")).toBe("abnormal")
  await page.getByTitle("查看未启用设备").click()
  await expect.poll(() => last.params.get("filter")).toBe("disabled")
  await page.getByTitle("查看陈旧样本").click()
  await expect.poll(() => last.params.get("filter")).toBe("stale")
  await page.getByTitle("查看失败及过期任务").click()
  await expect(page.getByText("认证失败")).toBeVisible()
  expect(last.params.get("filter")).toBe("errors")
  await choose(page.getByLabel("任务时间范围"), "360")
  await expect.poll(() => last.params.get("minutes")).toBe("360")
  await page.getByTitle("查看卫星最近上报").click()
  await expect(page.getByText("离线", { exact: true })).toBeVisible()
  await page.getByRole("button", { name: "查看任务" }).click()
  await expect.poll(() => last.params.get("node")).toBe("s1")
  expect(last.params.get("view")).toBe("tasks")
  await expect(page.getByText("认证失败")).toBeVisible()
  last.fail = 500
  await page.getByRole("button", { name: "刷新", exact: true }).click()
  await expect(page.getByText(/当前显示上次成功结果/)).toBeVisible()
  last.fail = 403
  await page.getByRole("button", { name: "刷新", exact: true }).click()
  await expect(page.getByText(/权限不足，请检查/)).toBeVisible()
  await expect(page.getByText("认证失败")).toHaveCount(0)
})
test("移动端空数据与只读入口", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mock(page, true)
  await expect(page.getByTitle("查看未启用设备")).toContainText("—")
  await expect(page.getByText("暂无完成记录")).toBeVisible()
  await expect(page.getByRole("link", { name: "卫星运维" })).toHaveCount(0)
  await page.getByRole("button", { name: "节点运行", exact: true }).click()
  await expect(page.getByRole("region", { name: "时序存储" })).toContainText("未启用 TimescaleDB")

  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test("节点资源、耗时分布和连续下降的卫星队列", async ({ page }) => {
  const last = await mock(page, false, true)
  await page.getByRole("button", { name: "节点运行", exact: true }).click()
  await expect(page.getByText("32.1%")).toBeVisible()
  await expect(page.getByRole("region", { name: "数据库容量" })).toContainText("约 20.0 天达到预算")
  await expect(page.getByText("130.0 GiB", { exact: true })).toBeVisible()
  const storage = page.getByRole("region", { name: "时序存储" })
  await expect(storage).toContainText("80.0%")
  await expect(storage).toContainText("40.0 GiB")
  await expect(storage).toContainText("待刷新 12 个五分钟桶")
  await expect(storage).toContainText("时序压缩失败")
  await expect(storage).toContainText("上次清理 3 块")
  await expect(storage.getByRole("listitem")).toHaveCount(4)
  await page.getByText("归档记录与预测依据").click()
  await expect(page.getByLabel("最近归档分区")).toContainText("失败或超时 13 条")
  await expect(page.getByText("3 / 1", { exact: true })).toBeVisible()
  await expect(page.getByText("100 个样本", { exact: false })).toBeVisible()
  await expect(page.getByText("8.5 s", { exact: true })).toBeVisible()
  await page.getByText("采集耗时分布").scrollIntoViewIfNeeded()
  await choose(page.getByLabel("耗时统计节点"), "center")
  await expect(page.getByText("该时段暂无采集耗时样本")).toBeVisible()
  await page.getByRole("button", { name: /华东卫星/ }).click()
  await expect(page.getByLabel("耗时统计节点")).toContainText("华东卫星")
  await page.getByRole("button", { name: "卫星队列", exact: true }).click()
  await expect(page.getByText("约 1 分钟 4 秒")).toBeVisible()
  await expect(page.getByText("-120 条/分")).toBeVisible()
  await page.getByRole("button", { name: "查看任务" }).click()
  await expect.poll(() => last.params.get("node")).toBe("s1")
  await expect(page.getByText("1.23 s", { exact: true })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole("button", { name: "节点运行", exact: true }).click()
  await expect(page.getByText("采集耗时分布")).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test("平台告警下钻与节点处置范围", async ({ page }) => {
  await mock(page)
  const section = page.getByRole("region", { name: "采集平台告警" })
  await expect(section).toContainText("已抑制 1")
  await section.getByText("查看与处置").click()
  const scope = page.getByLabel("告警来源")
  await expect(scope).toContainText("平台告警")
  await page.getByText("持续积压", { exact: true }).click()
  await expect(page.getByText("积压 128 条")).toBeVisible()
  await expect(page.getByText("卫星离线，暂停通知")).toBeVisible()
  await page.getByLabel("处置方式").click()
  await expect(page.getByRole("option", { name: "节点维护" })).toBeVisible()
  await expect(page.getByRole("option", { name: "关联维修" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await choose(scope, "device")
  await expect(page.getByText("持续积压", { exact: true })).toHaveCount(0)
})

test("发布节点组策略、每周维护和分级提醒", async ({ page }) => {
  await mock(page)
  const global = {
    offline_sec: 30,
    backlog_min: 5,
    lag_sec: 10,
    lag_clear_sec: 5,
    overload_sec: 30,
    min_tasks: 20,
    rate_pct: 90,
    rate_clear_pct: 95,
    stale_min: 5,
    disk_mib: 1024,
    disk_critical_mib: 512,
    disk_clear_mib: 2048,
    inbox: "warning",
    external: "warning",
    repeat_min: 0,
    repeat_limit: 3,
    escalate_min: 0,
  }
  let data = {
    revision: 0,
    config: {
      global,
      storage: {
        budget_mib: 0,
        warn_pct: 90,
        clear_pct: 85,
        days: 30,
        backlog_min: 5,
        silence_min: 3,
      },
      groups: {},
      windows: [],
    },
    nodes: { "": 1, 华东: 2 },
    history: [],
  }
  await page.route("**/api/v1/collection/alert-policy", (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON()
      expect(body.revision).toBe(0)
      expect(body.config.groups["华东"]).toMatchObject({
        offline_sec: 60,
        repeat_min: 10,
        escalate_min: 30,
        external: "critical",
      })
      expect(body.config.global).toEqual(global)
      expect(body.config.storage).toMatchObject({
        budget_mib: 8192,
        backlog_min: 8,
        silence_min: 3,
      })
      expect(body.config.windows).toHaveLength(2)
      expect(body.config.windows[1].group).toBe("华东")
      data = { ...data, config: body.config, revision: 1 }
      return route.fulfill({ json: { code: 200000, message: "ok", data: 1 } })
    }
    return route.fulfill({ json: { code: 200000, message: "ok", data } })
  })
  await page.goto("/collection/alert-policy")
  await page.getByLabel("时序预算 MiB").fill("8192")
  await page.getByLabel("聚合积压分钟").fill("8")
  await choose(page.getByLabel("策略范围"), "华东")
  await expect(page.getByLabel("时序预算 MiB")).toHaveCount(0)
  await expect(page.getByLabel("离线秒数")).toBeDisabled()
  await page.getByRole("button", { name: "创建分组策略" }).click()
  await page.getByLabel("离线秒数").fill("60")
  await page.getByLabel("提醒间隔分钟").fill("10")
  await page.getByLabel("升级为严重分钟").fill("30")
  await choose(page.getByLabel("外发通道"), "critical")
  await page.getByLabel("维护名称").fill("链路维护")
  await choose(page.getByLabel("维护范围"), "华东")
  await page.getByLabel("开始时间").fill("2038-05-02T14:00")
  await page.getByLabel("结束时间").fill("2038-05-02T15:00")
  await page.getByLabel("每周重复次数").fill("2")
  await page.getByRole("button", { name: "添加窗口" }).click()
  await expect(page.getByText("链路维护", { exact: true })).toHaveCount(2)
  await page.getByRole("button", { name: "发布策略", exact: true }).click()
  await page.getByRole("button", { name: "确认发布" }).click()
  await expect(page.getByText("v1 · 已生效")).toBeVisible()
  await choose(page.getByLabel("策略范围"), "华东")
  await expect(page.getByLabel("离线秒数")).toHaveValue("60")
  await page.getByRole("button", { name: "恢复继承" }).click()
  await expect(page.getByLabel("离线秒数")).toHaveValue("30")
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
