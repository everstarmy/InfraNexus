import { expect, type Locator } from "@playwright/test"

// Base UI renders the listbox in a portal. Use its option value independently
// of localized labels, then let a real click exercise the selection handler.
export async function choose(trigger: Locator, value: string) {
  await trigger.click()
  await expect(trigger).toHaveAttribute("aria-controls", /\S+/)
  const id = await trigger.getAttribute("aria-controls")
  const listbox = trigger.page().locator(`[role="listbox"][id=${JSON.stringify(id)}]`)
  // Wait for the positioner to finish flipping and scaling before hit testing.
  await listbox.evaluate(async list => {
    const popup = list.closest('[data-slot="select-content"]')
    await Promise.allSettled((popup?.getAnimations() ?? []).map(animation => animation.finished))
  })
  await listbox.locator(`[role="option"][data-value=${JSON.stringify(value)}]`).click()
}
