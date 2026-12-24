import { choose } from "./fixtures/select"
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
    created_at: id === "A" ? "2026-12-11T12:00:00Z" : "2026-12-11T12:01:00Z",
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
    if (path === "/arrival-orders/order/pricing") return json({ total_cents: 0, lines: [] })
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
      return json({ item: items[0], receipt_version: 2 })
    }
    if (path.endsWith("/component-models"))
      return json(
        list(
          ["A", "B", "Disk"].map((part) => ({
            id: `processor-${part}`,
            name: `测试处理器 ${part}`,
            part_no: `CPU-${part}`,
            status: 1,
            kind: part === "Disk" ? "disk" : "cpu",
            latest_published_revision: {
              ...component,
              id: part === "A" ? "cpu" : part === "Disk" ? "disk" : "cpu-b",
            },
          })),
        ),
      )
    if (path.endsWith("/processor-A/revisions")) return json(list([component]))
    if (path.endsWith("/processor-Disk/revisions")) return json(list([{ ...component, id: "disk" }]))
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

for (const width of [390, 1280]) {
  test(`arrival configuration menu stays usable above a grouped preview at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 })
    await mockReceiving(page)
    const parts = ["cpu", "disk", "cpu-b"].map((id, index) => ({
      id: `row-${id}`,
      part_model_revision_id: id,
      quantity: index + 1,
      required: index !== 2,
    }))
    await page.route("**/device-models/server/revisions?**", (route) =>
      route.fulfill({
        json: {
          code: 200000,
          data: {
            items: Array.from({ length: 20 }, (_, i) => ({
              id: String(i + 1),
              revision_no: i + 1,
              name: `配置样本 ${i + 1}`,
              state: "published",
              standard_components: parts,
            })),
            total: 20,
          },
        },
      }),
    )
    await page.goto("/arrival-orders/order")
    await page.getByRole("button", { name: "添加设备明细" }).click()
    const picker = page.locator("#arrival-device-model")
    await picker.click()
    await page.getByRole("button", { name: "下一页" }).click()
    await page.getByRole("option", { name: /型号乙/ }).click()
    const configuration = page.getByRole("combobox", { name: "设备配置" })
    await configuration.click()
    await page.getByRole("option", { name: "配置样本 1", exact: true }).click()
    const preview = page.getByRole("region", { name: "每台标配预览" })
    const cpu = preview.getByRole("region", { name: "处理器 (CPU)", exact: true })
    await expect(cpu.getByRole("listitem")).toHaveCount(2)
    await expect(cpu).toContainText("选配")
    await expect(preview.getByRole("region", { name: "硬盘 (Disk)" })).toContainText("× 2")
    await configuration.click()
    await page.getByRole("option", { name: "配置样本 20", exact: true }).click()
    await expect(configuration).toContainText("配置样本 20")
    await expect(page.getByRole("button", { name: "确认添加" })).toBeInViewport()
    await picker.click()
    await page.getByRole("button", { name: "上一页" }).click()
    await page.getByRole("option", { name: /型号甲/ }).click()
    await expect(configuration).toContainText("请选择设备配置")
    await expect(preview).toHaveCount(0)
  })
}

test("合同上传后核价提交，冻结零元价格", async ({ page }) => {
  await mockReceiving(page)
  let version = 1
  let number: string | null = null
  let submitted = false
  const line = { id:"line", line_no:1,device_model_revision_id:"server",planned_quantity:2,accepted_quantity:0,remaining_quantity:2,expected_components:[] }
  await page.route("**/api/v1/arrival-orders/order**", async route=>{
    const path = new URL(route.request().url()).pathname
    const ok=(data:unknown)=>route.fulfill({json:{code:200000,data}})
    if(path.endsWith("/order"))return ok({id:"order",version,number:"PO1",name:"订单",state:submitted?"open":"draft",contract_no:number,submitted_contract_id:submitted?"file":null,supplier_id:"vendor",allowed_actions:submitted?[]:["submit"]})
    if(path.endsWith("/lines"))return ok({items:[line],total:1})
    if(path.endsWith("/contracts")){
      if(route.request().method()==="POST"){
        expect(route.request().postData()).toContain("PO-CONTRACT")
        number="PO-CONTRACT";version++;return ok({order_version:version})
      }
      return ok({items:number?[{id:"file",kind:"original",filename:"signed.pdf",revision:1}]:[],total:number?1:0})
    }
    if(path.endsWith("/submit")){
      expect(route.request().postDataJSON()).toEqual({expected_version:2,prices:[{line_id:"line",unit_price_cents:0}]})
      expect(route.request().headers()["idempotency-key"]).toBeTruthy()
      submitted=true;version++;return ok({})
    }
    if(path.endsWith("/pricing"))return ok({total_cents:0,lines:[{line_id:"line",line_no:1,quantity:2,unit_price_cents:0,amount_cents:0}]})
    return route.fallback()
  })
  await page.setViewportSize({width:390,height:844})
  await page.goto("/arrival-orders/order")
  await expect(page.getByRole("button",{name:"正式提交订单"})).toBeDisabled()
  await page.getByLabel("合同编号").fill("PO-CONTRACT")
  await choose(page.locator("form").filter({has:page.getByLabel("合同编号")}).getByLabel("期限类型"), "months")
  await page.locator('input[type="file"]').setInputFiles({name:"signed.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-1.4\n%%EOF")})
  await page.getByRole("button",{name:"上传合同"}).click()
  await expect(page.getByRole("link",{name:"signed.pdf"})).toBeVisible()
  await page.getByPlaceholder("0.00").fill("0")
  await page.getByRole("button",{name:"正式提交订单"}).click()
  await page.getByRole("button",{name:"确认提交并锁价"}).click()
  await expect(page.getByText("已提交价格")).toBeVisible()
  await expect(page.getByPlaceholder("0.00")).toHaveCount(0)
  await expect(page.getByText(/含税合计.*¥0.00/)).toBeVisible()
})

test("普通角色直接打开金额统计不会请求报表",async({page})=>{
  await mockReceiving(page)
  await page.route("**/auth/me",r=>r.fulfill({json:{code:200000,data:{id:"reader",username:"reader",roles:[{code:"reader"}],permissions:["arrival-orders:pricing","arrival-orders:read"],is_admin:false,preferences:{}}}}))
  const requests:string[]=[]
  page.on("request",r=>{if(r.url().includes("/reports/supplier-procurement"))requests.push(r.url())})
  await page.goto("/arrival-orders/supplier-spend")
  await expect(page.getByText("当前角色无权查看供应商金额。")).toBeVisible()
  expect(requests).toEqual([])
})

test("供应商金额按提交日期查询并精确展示跨订单汇总",async({page})=>{
  await mockReceiving(page)
  await page.route("**/api/v1/reports/supplier-procurement?**",r=>r.fulfill({json:{code:200000,data:{total:1,items:[{supplier_id:"vendor",supplier_name:"测试供货商",order_count:3,unpriced_lines:1,ordered_cents:"90071992547409991",accepted_cents:"0",pending_cents:"23",closed_cents:"8"}]}}}))
  await page.goto("/arrival-orders/supplier-spend")
  await expect(page.getByText("¥900,719,925,474,099.91")).toBeVisible()
  const filtered=page.waitForRequest(r=>new URL(r.url()).searchParams.get("created_from")==="2026-01-01T00:00:00Z")
  await page.getByLabel("提交开始日期").fill("2026-01-01")
  await filtered
  await expect(page.getByText("测试供货商")).toBeVisible()
})

for (const width of [360, 390]) {
  test(`快捷收货号段和长 SN 适配 ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await mockReceiving(page)
    const ok = (data: unknown) => ({ json: { code: 200000, message: "ok", data } })
    await page.route("**/api/v1/arrival-orders/order", route =>
      route.fulfill(ok({ id: "order", number: "PO1", state: "open", version: 1, name: "测试订单", allowed_actions: ["receive"] })),
    )
    const counts = {
      planned_quantity: 2, registered_count: 1, missing_photo_count: 0,
      ready_count: 1, review_count: 0, accepted_quantity: 0,
    }
    await page.route("**/receiving-jobs/order/progress", route =>
      route.fulfill(ok({
        state: "open", order_version: 1, totals: counts,
        lines: [{ ...counts, line_id: "line", line_no: 1, device_model_revision_id: "server" }],
        operators: [{ id: "tester", name: "tester" }],
      })),
    )
    const serial = "X".repeat(128)
    await page.route("**/receiving-jobs/order/items?**", route =>
      route.fulfill(ok({ page: 1, page_size: 100, total: 1, items: [
        { id: "device", line_id: "line", operator_id: "tester", version: 1, serial_number: serial, photo_count: 1, receipt_id: null },
      ] })),
    )
    await page.goto("/arrival-orders/order")
    await page.getByRole("button", { name: "快捷收货" }).click()
    await page.getByRole("button", { name: "连续号段" }).click()
    await expect(page.getByLabel("结束 SN")).toBeVisible()
    await page.getByRole("button", { name: "选择补拍" }).click()
    const camera = page.locator('input[capture="environment"]')
    await expect(camera).toBeInViewport()
    await expect(camera).toBeEnabled()
    const station = page.locator("section").filter({ has: camera }).last()
    expect(await station.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  })
}

test("混合订单自动选中唯一可录明细并保留本台序列号", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockReceiving(page)
  const ok = (data: unknown) => ({ json: { code: 200000, data } })
  await page.route("**/api/v1/receipts/check", route =>
    route.fulfill(ok({ id: "check", number: "R1", purchase_batch_id: "order", state: "draft",
      allowed_actions: ["update"], version: 1, device_count: 1, component_count: 0 })),
  )
  await page.route("**/api/v1/receipts/check/items?**", route =>
    route.fulfill(ok({ items: [{ id: "A", serial_number: "SERVER-01", purchase_line_id: "server",
      created_at: "2026-12-11T12:00:00Z", inspection_result: "pass", configuration_confirmed: true }], total: 1 })),
  )
  await page.route("**/api/v1/arrival-orders/order/lines?**", route =>
    route.fulfill(ok({ items: ["server", "fc-switch"].map((id, i) => ({
      id, line_no: i + 1, device_model_revision_id: id, remaining_quantity: 1,
      planned_quantity: 1, accepted_quantity: 0, expected_components: [],
    })), total: 2 })),
  )
  await page.goto("/receipts/check")
  await page.getByRole("button", { name: "添加设备", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "添加待验设备" })
  await expect(dialog.getByRole("button", { name: "相机扫码" })).toBeInViewport({ ratio: 1 })
  await expect.poll(() => dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  const line = page.getByLabel("采购订单明细行")
  await line.click()
  await expect(page.locator('[role="option"][data-value="fc-switch"]')).toHaveAttribute("aria-selected", "true")
  await expect(page.locator('[role="option"][data-value="server"]')).toBeDisabled()
  await expect(page.getByRole("listbox")).toBeVisible()
  await expect.poll(() => page.getByRole("listbox").evaluate(el => el.contains(document.activeElement))).toBe(true)
  await page.keyboard.press("Escape")
  await expect(line).toHaveAttribute("aria-expanded", "false")
  const serial = page.getByLabel("设备序列号（可先留空，稍后录入）")
  await serial.fill("FC-02")
  const add = page.getByRole("button", { name: "确定添加" })
  await expect(add).toBeInViewport()
  await page.route("**/api/v1/receipts/check/items", route =>
    route.fulfill(ok({ item: { id: "B" }, receipt_version: 2 })),
  )
  const [request] = await Promise.all([
    page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/receipts/check/items")),
    add.click(),
  ])
  expect(request.postDataJSON()).toMatchObject({ purchase_line_id: "fc-switch", serial_number: "FC-02" })
})
