import { readFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { expect, test } from "@playwright/test"
import type { CatalogRevisionDTO, PortTemplate } from "../src/services/receiving-models"

test("设备与组件端口模板保存、发布和复制隔离", async ({ page, context, baseURL }) => {
  test.setTimeout(90000)
  const suffix = randomUUID().slice(0, 8)
  await page.goto("/login")
  await page.getByLabel("用户名", { exact: true }).fill("admin")
  await page.getByLabel("登录密码", { exact: true }).fill("Smoke!Admin2468")
  await page.getByRole("button", { name: "登录控制台", exact: true }).click()
  await expect(page).not.toHaveURL(/\/login/)
  const write = async (path: string, data: object, method = "POST") => {
    const res = await context.request.fetch("/api/v1" + path, {
      method,
      data,
      headers: { Origin: baseURL!, "Idempotency-Key": randomUUID() },
    })
    expect(res.status(), path).toBe(200)
    return (await res.json()).data as { id: string; version: number }
  }
  const manufacturer = await write("/vendor-management/companies", {
    name: "端口验证" + suffix,
    type: 3,
  })
  for (const [sample, kind, title] of [
    ["g620", "device", "固定交换机"],
    ["hba", "hba", "双口 HBA"],
    ["x7-blade", "other", "X7 刀片"],
    ["controller", "controller", "存储控制器"],
  ] as const) {
    const file = readFileSync(`../docs/examples/ports/${sample}.json`)
    const templates: PortTemplate[] = JSON.parse(file.toString())
    const device = kind === "device"
    const base = device ? "/model-management/device-models" : "/model-management/component-models"
    const model = await write(base, {
      manufacturer_id: manufacturer.id,
      name: title,
      ...(device
        ? { model_name: "G620-" + suffix, category: "fc_switch", brocade_model: "g620" }
        : { part_no: sample + "-" + suffix, kind }),
    })
    const path = base + "/" + model.id
    if (device)
      await write(
        path + "/physical-spec",
        {
          expected_version: model.version,
          data: { mounting_type: "rack", height_u: 1, spec: { schema_version: 1 } },
        },
        "PUT",
      )
    const rev = await write(path + "/revisions", {})
    const url = path + "/revisions/" + rev.id
    if (kind === "hba")
      await write(
        url,
        {
          expected_version: rev.version,
          data: {
            tracking_mode: "individual",
            unit: "piece",
            spec: { schema_version: 1, protocol: "FC", port_count: 2, speed_mbps: 32000 },
          },
        },
        "PUT",
      )
    await page.goto(path)
    const panel = page.getByRole("region", { name: "端口模板" })
    const add = panel.getByRole("button", { name: "添加端口" })
    await expect(add).toBeVisible()
    if (device) {
      await add.click()
      await panel.getByLabel("端口名称").fill("QSFP0")
      await panel.getByLabel("协议").fill("FC")
      await panel.getByLabel("连接器").fill("QSFP")
      await panel.getByLabel("通道速率").fill("32000")
      for (let n = 1; n <= 4; n++) {
        if (n > 1) await panel.getByRole("button", { name: "添加通道" }).click()
        await panel.getByLabel("通道 " + n + " 编号").fill(String(47 + n))
      }
    } else {
      await page.setViewportSize({ width: 390, height: 844 })
      await panel.getByLabel("导入端口模板").setInputFiles({
        name: sample + ".json",
        mimeType: "application/json",
        buffer: file,
      })
      await page.getByRole("button", { name: "替换模板" }).click()
      await expect(panel.getByText(templates[0].name, { exact: true })).toBeVisible()
      expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
      await page.setViewportSize({ width: 1440, height: 900 })
    }
    const saving = page.waitForResponse(
      (r) => r.request().method() === "PUT" && r.url().endsWith(url),
    )
    await page
      .getByRole("button", { name: device ? "保存草稿" : "保存规格草稿", exact: true })
      .click()
    const response = await saving
    expect(response.status()).toBe(200)
    const saved: CatalogRevisionDTO = (await response.json()).data
    expect(saved.port_templates).toEqual(templates)
    await expect(page.getByText("未保存修改")).toHaveCount(0)
    await page.getByRole("button", { name: device ? "发布此配置" : "发布此版本" }).click()
    await page.getByRole("button", { name: "确认发布" }).click()
    await expect(add).toHaveCount(0)
    await page.reload()
    await expect(panel.getByText(templates[0].name, { exact: true })).toBeVisible()
    await expect(add).toHaveCount(0)
    const download = page.waitForEvent("download")
    await panel.getByRole("button", { name: "导出" }).click()
    expect(JSON.parse(readFileSync(await (await download).path(), "utf8"))).toEqual(templates)
    const copy = await write(path + "/revisions", { from_revision_id: rev.id })
    const copied = await context.request.get("/api/v1" + path + "/revisions/" + copy.id)
    expect((await copied.json()).data.port_templates).toEqual(saved.port_templates)
  }
})
