// WCAG 2.2 AA with axe on the core's screens: desktop and phone, light
// and dark, and the sign-in page signed out. The page's CSP forbids
// inline scripts; the test bypasses it to put axe in.
import { expect, test } from "@playwright/test";
import { axe } from "./axe.js";

test.use({ bypassCSP: true });

const PAGES = ["/", "/apps", "/settings", "/settings/security", "/admin", "/admin/users", "/admin/sign-in", "/admin/sovereignty", "/admin/backup", "/admin/integrations"];

for (const [name, size] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
  for (const scheme of ["light", "dark"] as const) {
    test(`the core's screens pass axe: ${name}, ${scheme}`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme: scheme });
      const failures: string[] = [];
      for (const path of PAGES) {
        await page.goto(path);
        // Live streams keep the network busy: wait for the screen instead.
        await page.locator("main#content > *").first().waitFor();
        await page.waitForTimeout(500);
        failures.push(...(await axe(page)).map((f) => `${path}: ${f}`));
      }
      expect(failures).toEqual([]);
    });
  }
}

test("the people page's bulk bar, its dialogs and the groups pass axe", async ({ page }) => {
  await page.goto("/admin/users");
  await page.getByRole("checkbox", { name: /^Select Taras Bondar$/ }).check();
  await expect(page.getByRole("region", { name: "1 selected" })).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.getByRole("region", { name: "1 selected" }).getByRole("button", { name: "Add to group" }).click();
  await expect(page.getByRole("dialog", { name: "Add 1 person to a group" })).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await page.getByRole("complementary", { name: "Groups" }).getByRole("button", { name: "New group" }).click();
  await expect(page.getByRole("dialog", { name: "New group" })).toBeVisible();
  expect(await axe(page)).toEqual([]);
});

test("plan and billing of a hosted workspace passes axe, desktop and phone", async ({ page }) => {
  await page.route("**/api/v1/site", async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), hosted: true } }));
  await page.route("**/api/v1/workspace/billing**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/prices")) return route.fulfill({ json: { team_year: { amount: 6000, currency: "eur", tax: "exclusive" }, storage_month: { amount: 500, currency: "eur", tax: "exclusive" } } });
    if (path.endsWith("/invoices")) return route.fulfill({ json: { invoices: [{ at: Date.UTC(2026, 11, 2), for: "15 × Ortus Team (yearly)", amount: 110700, currency: "eur", status: "paid", pdf: "https://pay.stripe.test/i/1.pdf" }] } });
    return route.fulfill({ json: { plan: "team", unlimited: false, seats: 15, seats_used: 15, seats_bought: 15, storage_bytes: 300 * 1024 ** 3, stored_bytes: 38 * 1024 ** 3, status: "active", interval: "year", period_end: Date.UTC(2027, 11, 2), cancel_at: null, storage_blocks: 0, can_buy: true } });
  });
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await page.goto("/admin/billing");
    await expect(page.getByRole("region", { name: "Invoices" })).toBeVisible();
    expect(await axe(page)).toEqual([]);
  }
});

test("the sign-in page passes axe", async ({ browser }) => {
  const page = await (await browser.newContext({ storageState: { cookies: [], origins: [] }, bypassCSP: true })).newPage();
  await page.goto("/sign-in");
  await page.getByRole("button").first().waitFor();
  expect(await axe(page)).toEqual([]);
  await page.context().close();
});

test("axe is really looking: an image without a text fails", async ({ page }) => {
  await page.goto("/apps");
  await page.locator("main#content > *").first().waitFor();
  await page.evaluate(() => document.body.append(Object.assign(document.createElement("img"), { src: "/favicon.svg" })));
  expect((await axe(page)).join()).toContain("image-alt");
});
