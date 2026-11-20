import { expect, test } from "@playwright/test"

const routes = [
  "/arrival-orders",
  "/assets/components",
  "/receipts",
  "/assets/devices",
  "/locations/warehouses",
  "/ldap",
]
const rows = Array.from({ length: 20 }, (_, i) => ({
  id: String(i + 1),
  name: `记录 ${i + 1}`,
  number: `PO-${i}`,
  state: "draft",
  serial_number: `SN-${i}`,
  internal_code: `PART-${i}`,
  asset_code: `DEVICE-${i}`,
  allowed_actions: [],
  placement: { kind: "warehouse" },
  status: 1,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  domain: `domain-${i}`,
  type: "ldap",
  department_sync: { strategy: "none" },
  attribute_mapping: {},
}))

for (const viewport of [
  { width: 1280, height: 720 },
  { width: 390, height: 844 },
  { width: 1280, height: 500 },
]) {
  test(`业务列表滚动区域 ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await page.route("**/api/v1/**", (route) => {
      const path = new URL(route.request().url()).pathname.replace("/api/v1", "")
      let data: unknown = { items: [], total: 0 }
      if (path === "/auth/setup") data = { initialized: true }
      else if (path === "/auth/me")
        data = {
          id: "viewer",
          username: "viewer",
          roles: [],
          permissions: ["*"],
          is_admin: true,
          preferences: {},
        }
      else if (path === "/ldap/configs") data = rows
      else if (path.startsWith("/options/")) data = []
      else if (
        routes.includes(path) ||
        ["/locations/shelves", "/locations/bins", "/locations/temporary-locations"].includes(path)
      )
        data = { items: rows, total: 40, page: 1, page_size: 20 }
      return route.fulfill({ json: { code: 200000, data } })
    })
    for (const path of routes) {
      await page.goto(path)
      const checkLayout = async () => {
        const table = page.locator('[data-slot="table-container"]:visible')
        await expect(table.locator("tbody tr[data-row-id]").first(), path).toBeVisible()
        const main = page.locator("main").last()
        if (viewport.width >= 1024 && viewport.height >= 640) {
          await expect
            .poll(() => main.evaluate((el) => el.scrollHeight - el.clientHeight), { message: path })
            .toBeLessThanOrEqual(1)
          await table.evaluate((el) => {
            el.scrollTop = el.scrollHeight
          })
          expect(await table.evaluate((el) => el.scrollTop), path).toBeGreaterThan(0)
          await expect(table.locator("thead")).toBeInViewport()
          await expect(page.locator('[data-slot="data-table-pagination"]:visible')).toBeInViewport()
        } else {
          expect(await main.evaluate((el) => el.scrollHeight > el.clientHeight), path).toBe(true)
          expect(
            await table.evaluate((el) => el.scrollHeight - el.clientHeight),
            path,
          ).toBeLessThanOrEqual(1)
        }
      }
      await checkLayout()
      if (path === "/locations/warehouses") {
        for (const name of ["货架", "库位", "临时保管点"]) {
          await page.getByRole("tab", { name, exact: true }).click()
          await checkLayout()
        }
      }
    }
  })
}
