import { expect, test } from "@playwright/test"
import { readdirSync, statSync } from "node:fs"
import { join } from "node:path"

test("production login keeps the workspace and charts lazy and all JS chunks within budget", async ({ page }) => {
  const assets = join(process.cwd(), "dist", "assets")
  const files = readdirSync(assets).filter(name => name.endsWith(".js"))
  expect(files.length).toBeGreaterThan(0)
  for (const name of files) {
    expect(statSync(join(assets, name)).size, name).toBeLessThanOrEqual(500_000)
  }

  const scripts = new Set<string>()
  const errors: string[] = []
  page.on("pageerror", error => errors.push(error.message))
  page.on("request", request => {
    if (request.resourceType() === "script") scripts.add(new URL(request.url()).pathname)
  })
  await page.route("**/api/v1/**", route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith("/auth/me")) return route.fulfill({ status: 401, json: { code: 401001 } })
    return route.fulfill({ json: { code: 200000, data: path.endsWith("/auth/setup") ? { initialized: true } : [] } })
  })
  await page.goto("/login")
  await expect(page.getByRole("button", { name: "登录控制台", exact: true })).toBeVisible()
  expect([...scripts].filter(path => /\/(admin-layout|charts|workspace)-/.test(path))).toEqual([])
  expect(errors).toEqual([])
})
