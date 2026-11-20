import { expect, test, type Page } from "@playwright/test"

async function mockReceiving(page: Page) {
  const model = {
    id: "server",
    name: "设备型号",
    status: 1,
    category: "server",
    version: 1,
    model_name: "R760",
    physical_spec: {
      mounting_type: "rack",
      height_u: 2,
      rated_power_w: 600,
      spec: { schema_version: 1 },
    },
  }
  const revisions = Array.from({ length: 20 }, (_, i) => ({
    id: String(i + 1),
    revision_no: i + 1,
    name: `配置样本 ${i + 1}`,
    state: "draft",
    version: 1,
    spec: {},
    standard_components: [],
  }))
  const component = { id: "cpu", state: "published", revision_no: 1, spec: {}, version: 1 }
  const items = ["A", "B"].map((id) => ({
    id,
    serial_number: id,
    inspection_result: "pending",
    configuration_confirmed: false,
  }))
  const writes: string[] = []
  let failSave = true
  const list = (items: unknown[], total = items.length) => ({ items, total, page: 1, page_size: 100 })
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace("/api/v1", "")
    const json = (data: unknown, status = 200) =>
      route.fulfill({ status, json: { code: status === 200 ? 200000 : 409001, message: "fixture", data } })
    if (path === "/auth/setup") return json({ initialized: true })
    if (path === "/auth/me")
      return json({
        id: "tester",
        username: "tester",
        is_admin: true,
        permissions: ["*"],
        roles: [],
        preferences: {},
      })
    if (path === "/asset-management/metadata")
      return json({ component_kinds: ["cpu"], spec_schemas: { device: { fields: [] } }, limits: {} })
    if (path.endsWith("/selectable-device-models")) {
      const second = url.searchParams.get("page") === "2"
      return json(
        list([{ ...model, id: second ? "server" : "other", name: second ? "型号乙" : "型号甲" }], 21),
      )
    }
    if (path === "/arrival-orders/order")
      return json({
        id: "order",
        number: "PO1",
        name: "测试到货单",
        state: "draft",
        supplier_id: "vendor",
        allowed_actions: ["update"],
        version: 1,
      })
    if (path === "/receipts/check")
      return json({
        id: "check",
        number: "R1",
        state: "draft",
        allowed_actions: ["update"],
        version: 1,
        device_count: 2,
        component_count: 0,
      })
    if (path === "/receipts/check/items") return json(list(items))
    if (path === "/receipts/check/items/A" && route.request().method() === "PUT") {
      if (failSave) {
        failSave = false
        return json({}, 409)
      }
      writes.push(path)
      Object.assign(items[0], route.request().postDataJSON().data)
      return json(items[0])
    }
    if (path.endsWith("/component-models"))
      return json(
        list(
          ["A", "B"].map((part) => ({
            id: `processor-${part}`,
            name: `测试处理器 ${part}`,
            part_no: `CPU-${part}`,
            status: 1,
            kind: "cpu",
            latest_published_revision: { ...component, id: part === "A" ? "cpu" : "cpu-b" },
          })),
        ),
      )
    if (path.endsWith("/processor-A/revisions")) return json(list([component]))
    if (path.endsWith("/processor-B/revisions")) return json(list([{ ...component, id: "cpu-b" }]))
    if (path.endsWith("/server/compatibilities"))
      return json(list([{ id: "compat", part_model_revision_id: "cpu", evidence_note: "test" }]))
    if (path.endsWith("/server")) return json(model)
    if (path.endsWith("/physical-spec")) {
      Object.assign(model, { physical_spec: route.request().postDataJSON().data })
      return json(model)
    }
    if (path.endsWith("/revisions")) return json(list(revisions))
    if (path.includes("/server/revisions/")) {
      const revision = revisions.find((r) => path.endsWith("/" + r.id))
      if (revision && route.request().method() === "PUT")
        Object.assign(revision, route.request().postDataJSON().data)
      return json(revision)
    }
    return json(list([]))
  })
  return { writes }
}

for (const width of [360, 390]) {
  test(`model workspace keeps drafts and fits ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await mockReceiving(page)
    await page.goto("/model-management/device-models/server")
    const name = page.getByLabel("配置名称")
    await expect(name).toHaveValue("配置样本 20")
    await page.getByRole("button", { name: "配置样本 20 · 草稿" }).click()
    await page.getByRole("combobox").fill("配置样本 1")
    await page.getByRole("option", { name: "配置样本 1 #1 · 草稿", exact: true }).click()
    await expect(name).toHaveValue("配置样本 1")
    await name.fill("新配置名称")
    await page.getByRole("tab", { name: "形态与兼容" }).click()
    await page.getByLabel("机架高度").fill("4")
    await page.locator("#model-compatible-part").click()
    await page.getByRole("option", { name: /测试处理器 B/ }).click()
    await page.getByRole("button", { name: "完成", exact: true }).click()
    await page.getByLabel("验证依据").fill("兼容报告")
    await page.getByRole("tab", { name: "供应商" }).click()
    await page.getByRole("tab", { name: "形态与兼容" }).click()
    await expect(page.getByLabel("机架高度")).toHaveValue("4")
    await page.getByRole("button", { name: "保存型号规格" }).click()
    await expect(page.getByLabel("验证依据")).toHaveValue("兼容报告")
    await expect(page.locator("#model-compatible-part")).toContainText("测试处理器 B")
    await page.getByRole("tab", { name: "配置", exact: true }).click()
    await expect(name).toHaveValue("新配置名称")
    expect(
      await page
        .locator("main")
        .evaluateAll((elements) => elements.every((el) => el.scrollWidth <= el.clientWidth)),
    ).toBe(true)
  })
}

test("BOM changes only on confirmation and accepts an empty quantity while editing", async ({ page }) => {
  await mockReceiving(page)
  await page.goto("/model-management/device-models/server")
  const add = page.getByRole("button", { name: "添加标配组件", exact: true })
  await add.click()
  const cpu = page.getByRole("option", { name: /测试处理器/ })
  await cpu.click()
  await page.getByRole("button", { name: "取消", exact: true }).click()
  await expect(page.getByLabel("每台数量")).toHaveCount(0)
  await add.click()
  await cpu.click()
  await page.getByRole("button", { name: "添加所选（1）" }).click()
  const quantity = page.getByLabel("每台数量")
  await quantity.fill("")
  await page.getByRole("button", { name: "保存草稿", exact: true }).click()
  await expect(quantity).toBeFocused()
  await quantity.fill("24")
  await page.getByRole("button", { name: "保存草稿", exact: true }).click()
  await expect(page.getByText("未保存修改", { exact: true })).toHaveCount(0)
  await expect(quantity).toHaveValue("24")
  await add.click()
  await expect(cpu).toHaveAttribute("aria-disabled", "true")
})

test("receipt switch keeps the original SN on cancellation and failed save", async ({ page }) => {
  const { writes } = await mockReceiving(page)
  await page.goto("/receipts/check")
  const sn = page.locator("#field-serial_number")
  await expect(sn).toHaveValue("A")
  await sn.fill("SN-new")
  const second = page.getByText("#2 · B", { exact: true })
  await second.click()
  await page.getByRole("button", { name: "继续编辑" }).click()
  await expect(sn).toHaveValue("SN-new")
  await second.click()
  await page.getByRole("button", { name: "保存并切换", exact: true }).click()
  await expect(page.getByRole("alertdialog")).toHaveCount(0)
  await expect(sn).toHaveValue("SN-new")
  await second.click()
  await page.getByRole("button", { name: "保存并切换", exact: true }).click()
  await expect(sn).toHaveValue("B")
  expect(writes).toEqual(["/receipts/check/items/A"])
  await sn.fill("临时录入")
  await page.getByText("#1 · SN-new", { exact: true }).click()
  await page.getByRole("button", { name: "放弃修改并切换" }).click()
  await expect(sn).toHaveValue("SN-new")
  await second.click()
  await expect(sn).toHaveValue("B")
  expect(writes).toHaveLength(1)
})

test("arrival model can be selected across pages and changing it clears the configuration", async ({
  page,
}) => {
  await mockReceiving(page)
  await page.goto("/arrival-orders/order")
  await page.getByRole("button", { name: "添加设备明细" }).click()
  const picker = page.locator("#arrival-device-model")
  await picker.click()
  await page.getByRole("button", { name: "下一页" }).click()
  await page.getByRole("option", { name: /型号乙/ }).click()
  const configuration = page.getByRole("dialog").locator("select").first()
  await configuration.selectOption("1")
  await picker.click()
  await page.getByRole("button", { name: "上一页" }).click()
  await page.getByRole("option", { name: /型号甲/ }).click()
  await expect(configuration).toHaveValue("")
})
