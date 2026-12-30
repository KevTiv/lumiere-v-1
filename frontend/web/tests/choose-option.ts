import type { Locator } from "@playwright/test"

/** Open a shared Select and pick an option by its value, or by its visible text. */
export async function chooseOption(trigger: Locator, choice: string | { label: string }) {
  await trigger.click()
  const page = trigger.page()
  await (typeof choice === "string"
    ? page.locator(`[role="option"][data-value="${choice}"]`)
    : page.getByRole("option", { name: choice.label, exact: true })).click()
}
