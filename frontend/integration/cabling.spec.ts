import { readSheet } from "read-excel-file/node"
import writeXlsxFile from "write-excel-file/node"
import { headings } from "../src/pages/cabling/sheets"
import { randomUUID } from "node:crypto"
import { expect, test } from "@playwright/test"

test("配线架映射、双端插接、单端拔出、扫码与批量线路作业", async ({ page, context, baseURL }) => {
  test.setTimeout(90000)
  const suffix = randomUUID().slice(0, 8)
  await page.goto("/login")
  await page.getByLabel("用户名", { exact: true }).fill("admin")
  await page.getByLabel("登录密码", { exact: true }).fill("Smoke!Admin2468")
  await page.getByRole("button", { name: "登录控制台", exact: true }).click()
  await expect(page).not.toHaveURL(/\/login/)
  const node = async (type: string, ext: object, parent?: string) => {
    const res = await context.request.post("/api/v1/locations/nodes", {
      data: { type, name: type + suffix, ext, parent },
      headers: { Origin: baseURL!, "Idempotency-Key": randomUUID() },
    })
    expect(res.status(), type).toBe(200)
    return (await res.json()).data.uid as string
  }
  const dc = await node("datacenter", { address: "测试地址", contact: { name: "测试联系人" } })
  const building = await node("building", {}, dc)
  const room = await node("room", { floor: 1 }, building)
  await page.goto("/assets/cabling")
  const click = (name: string) => page.getByRole("button", { name, exact: true }).first().click()
  const dialog = page.getByRole("dialog", {
    name: /^(新增配线架|登记线缆|核对映射|登记插接|登记拔出)$/,
  })
  const field = (name: string) => dialog.locator('[name="' + name + '"]')
  const save = async (note?: string) => {
    if (note) await field("evidence").fill(note)
    await dialog.getByRole("button", { name: "保存" }).click()
    await expect(dialog).toHaveCount(0)
  }
  await click("新增配线架")
  await field("location").selectOption(room + "/")
  await field("code").fill("ODF-" + suffix)
  await field("name").fill("测试光架")
  await field("connector").selectOption("LC-DUPLEX")
  await save()
  await click("查看端面")
  await click("核对映射")
  await field("polarity").selectOption("reverse")
  await save("现场反序")
  await expect(page.getByText("反序 · 2 芯").first()).toBeVisible()
  await page.getByRole("tab", { name: "线缆", exact: true }).click()
  await click("登记线缆")
  await field("code").fill("LC-" + suffix)
  await field("length").fill("3.5")
  await field("polarity").selectOption("straight")
  await save()
  await click("查看插头")
  const row = (plug: string) => page.getByRole("row").filter({ hasText: suffix + " / " + plug })
  for (const plug of ["A1", "B1"]) {
    await row(plug).getByRole("button", { name: "插接" }).click()
    await expect(field("termination").locator("option")).toHaveCount(plug === "A1" ? 13 : 12)
    await field("termination").selectOption({ index: 1 })
    await save("现场插接" + plug)
    await expect(row(plug)).toContainText("已插接")
  }
  const trace = page.getByRole("dialog", { name: "线路追踪", exact: true })
  await row("A1").getByRole("button", { name: "追踪线路" }).click()
  await expect(trace).toContainText("5 个节点")
  await expect(trace).toContainText("第 1 芯")
  await trace.getByLabel("起查通道").selectOption("2")
  await expect(trace).toContainText("第 2 芯")
  const nodes = trace.getByRole("listitem")
  const first = await nodes.first().innerText()
  await trace.getByRole("button", { name: "反向查看" }).click()
  await expect(nodes.first()).not.toHaveText(first)
  await expect(trace).toContainText("第 2 芯")
  await expect(nodes.first()).toContainText("后侧")
  await page.keyboard.press("Escape")
  await row("A1").getByRole("button", { name: "拔出" }).click()
  await field("evidence").fill("仅拔出近端")
  await click("保存")
  await click("确认拔出")
  await expect(row("A1")).toContainText("未插接")
  await expect(row("B1")).toContainText("已插接")
  const endPage = page.url()
  await click("本项插拔记录")
  await expect(row("A1")).toContainText("仅拔出近端")
  await page.setViewportSize({ width: 390, height: 844 })
  await row("B1").getByRole("button", { name: "插接时路径" }).click()
  await expect(trace).toContainText("5 个节点")
  await trace.getByRole("button", { name: "查看当前" }).click()
  await expect(trace).toContainText("3 个节点")
  await expect(trace).toContainText("未插接")
  await page.keyboard.press("Escape")
  await expect(row("B1")).toContainText("已插接")

  await page.setViewportSize({ width: 1440, height: 960 })
  await page.goto(endPage)
  await row("A1").getByRole("link", { name: "线路工单" }).click()
  await page.locator("#mount-title").fill("线路工单" + suffix)
  const plugs = page.getByRole("combobox", { name: "线缆插头", exact: true })
  await expect(plugs.locator("option").filter({ hasText: suffix + " / A1" })).toHaveCount(1)
  await expect(plugs).not.toHaveValue("")
  const destinations = page.getByRole("combobox", { name: "空闲目标端面", exact: true })
  await expect(destinations.locator("option").nth(1)).toBeAttached()
  await destinations.selectOption({ index: 1 })
  await click("保存草稿")
  await expect(page).toHaveURL(/work-orders\/[a-f0-9-]{36}/)
  await expect(page.getByText("线路工单" + suffix).first()).toBeVisible()
  await click("保存并提交审批")
  await click("提交审批")
  await expect(page.getByText("待审批", { exact: true }).first()).toBeVisible()

  await page.goto("/assets/cabling")
  await click("批量作业")
  await page.getByLabel("仅未插接且未预占").check()
  await click("可用路径")
  await expect(page.getByRole("dialog").getByText("没有可用路径")).toBeVisible()
  await page.keyboard.press("Escape")
  await page.getByLabel("查找对象").selectOption("ends")
  await row("A1").getByRole("button", { name: "标签", exact: true }).click()
  const image = page.getByRole("dialog").getByRole("img", { name: /^INX1:E:/ })
  await expect(image).toBeVisible()
  const tag = await image.getAttribute("aria-label")
  await page.emulateMedia({ media: "print" })
  const printed = page.locator("#cabling-print svg")
  await expect(printed).toBeVisible()
  await expect(printed).toHaveAttribute("aria-label", tag!)
  await expect(page.locator("main:visible")).toHaveCount(0)
  const qr = await printed.screenshot()
  await page.emulateMedia({ media: "screen" })
  await page.keyboard.press("Escape")
  await click("相机扫码")
  await page
    .getByRole("dialog")
    .locator('input[type="file"]')
    .first()
    .setInputFiles({ name: "label.png", mimeType: "image/png", buffer: qr })
  await expect(page.getByLabel("查询标签")).toHaveValue(tag!, { timeout: 10000 })
  await expect(page.getByText(/标签匹配/)).toContainText(suffix + " / A1")
  const upload = async (mode: keyof typeof headings, rows: string[][]) => {
    await page.getByLabel("导入 Excel").setInputFiles({
      name: "import.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: await writeXlsxFile([headings[mode], ...rows]).toBuffer(),
    })
  }
  const line = "NEW-" + suffix
  await page.getByRole("tab", { name: "资源导入" }).click()
  const template = page.waitForEvent("download")
  await click("下载模板")
  expect(await readSheet(await (await template).path())).toEqual([headings.batch])
  await upload("batch", [["patch", line, "OS2", "3", "3", "LC-DUPLEX", "LC-DUPLEX", "straight"]])
  await expect(page.getByRole("button", { name: "整批导入" })).toBeDisabled()
  const download = page.waitForEvent("download")
  await click("导出错误行")
  const errors = await readSheet(await (await download).path())
  expect(errors[0]).toEqual(headings.batch)
  expect(errors[1][1]).toBe(line)
  await click("修正")
  await page.getByLabel("机柜 UUID 或芯数").fill("2")
  await click("修正后复验整批")
  await click("整批导入")
  await click("确认导入")
  await expect(page.getByText("已导入 1 条资源").first()).toBeVisible()
  await page.getByRole("tab", { name: "批量布线" }).click()
  await expect(page.getByRole("button", { name: "生成布线工单" })).toBeVisible()
  await upload(
    "wiring",
    ["A1", "B1"].map((plug, i) => [
      "connect",
      line + " / " + plug,
      "ODF-" + suffix + " / 盘1 / 口" + (i ? 3 : 1) + " / 前",
    ]),
  )
  await expect(page.getByRole("button", { name: "生成布线工单" })).toBeEnabled({ timeout: 8000 })
  await click("生成布线工单")
  await page.locator("#mount-title").fill("批量接线" + suffix)
  await expect(plugs.first()).not.toHaveValue("")
  await click("保存草稿")
  await expect(page).toHaveURL(/work-orders\/[a-f0-9-]{36}/)
  await expect(plugs).toHaveCount(2)
  await expect(plugs.locator("option:checked")).toHaveText(
    ["A1", "B1"].map((plug) => line + " / " + plug + " · LC-DUPLEX"),
  )
})
