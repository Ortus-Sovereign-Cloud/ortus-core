// My settings, one page: the sub-navigation, the profile with job title,
// phone, place and time zone, devices by browser and system,
// notifications (quiet hours, do not disturb), and /settings/security
// opening it at Sign-in. A person of their own (invited here), so the
// shared owner's settings stay as they are.
import { expect, test, type Browser, type Page } from "@playwright/test";
import en from "../src/locales/en.js";
import { axe } from "./axe.js";
import { smallTargets } from "./targets.js";

async function newcomer(
  owner: Page,
  browser: Browser,
  name: string,
): Promise<Page> {
  const email = `settings-${Date.now()}-${Math.floor(Math.random() * 1e6)}@ministry.example`;
  const invited = await owner.request.post("/api/v1/admin/users", {
    headers: { "X-Requested-With": "ortus" },
    data: { email, name },
  });
  expect(invited.status()).toBe(200);
  const link = new URL(((await invited.json()) as { link: string }).link);
  const page = await (
    await browser.newContext({ storageState: { cookies: [], origins: [] } })
  ).newPage();
  await page.goto(link.pathname + link.hash);
  await expect(page).toHaveURL(/\/welcome$/);
  return page;
}

test("the sub-navigation leads to each section, and /settings/security opens at Sign-in", async ({
  page,
}) => {
  await page.goto("/settings/security");
  const nav = page.getByRole("navigation", { name: en["settings.title"] });
  await expect(nav.getByRole("link", { name: en["settings.signIn"] })).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("heading", { level: 2, name: en["security.title"] })).toBeInViewport();
  for (const [label, heading] of [
    [en["settings.notifications"], en["settings.notifications"]],
    [en["settings.appPasswords"], en["settings.appPasswords"]],
    [en["settings.devicesNav"], en["settings.devices"]],
    [en["leave.title"], en["leave.title"]],
    [en["settings.profile"], en["settings.profile"]],
  ] as const) {
    await nav.getByRole("link", { name: label }).click();
    await expect(nav.getByRole("link", { name: label })).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("heading", { level: 2, name: heading })).toBeInViewport();
    // The sub-navigation stays in view, wherever the page is.
    await expect(nav.getByRole("link", { name: en["settings.signIn"] })).toBeInViewport();
  }
  await expect(page).toHaveURL(/\/settings#profile$/);
  // A link with a section opens there.
  await page.goto("/settings#notifications");
  await expect(page.getByRole("heading", { level: 2, name: en["settings.notifications"] })).toBeInViewport();
});

test("a person fills in their profile and chooses a time zone", async ({
  page,
  browser,
}) => {
  const olha = await newcomer(page, browser, "Olha Kravets");
  await olha.goto("/settings");
  const profile = olha.getByRole("region", { name: en["settings.profile"] });
  await profile.getByLabel(en["settings.jobTitle"]).fill("Project architect");
  await profile.getByLabel(en["settings.phone"]).fill("+48 12 345 67 89");
  await profile.getByLabel(en["settings.place"]).fill("Kraków office");
  await profile.getByRole("button", { name: en["settings.saveProfile"] }).click();
  await expect(profile.getByRole("status")).toHaveText(en["settings.saved"]);

  // The browser's zones, the device's own as the empty choice.
  const zone = profile.getByLabel(en["settings.timeZone"]);
  await expect(zone.locator("option").first()).toHaveText(/Use this device's \(/);
  expect(await zone.locator("option").count()).toBeGreaterThan(100);
  await zone.selectOption("Europe/Warsaw");
  await expect(profile.getByRole("status")).toHaveText(en["settings.saved"]);

  await olha.reload();
  await expect(profile.getByLabel(en["settings.jobTitle"])).toHaveValue("Project architect");
  await expect(profile.getByLabel(en["settings.phone"])).toHaveValue("+48 12 345 67 89");
  await expect(profile.getByLabel(en["settings.place"])).toHaveValue("Kraków office");
  await expect(zone).toHaveValue("Europe/Warsaw");
  const saved = (await (await olha.request.get("/api/v1/me/profile")).json()) as Record<string, string>;
  expect(saved).toMatchObject({ title: "Project architect", place: "Kraków office", time_zone: "Europe/Warsaw" });

  // Back to the device's own.
  await zone.selectOption("");
  await expect(profile.getByRole("status")).toHaveText(en["settings.saved"]);
  expect(((await (await olha.request.get("/api/v1/me/profile")).json()) as { time_zone: string }).time_zone).toBe("");
  await olha.context().close();
});

test("devices are named by browser and system, and notifications keep quiet hours", async ({
  page,
  browser,
}) => {
  const ivan = await newcomer(page, browser, "Ivan Petrenko");
  await ivan.goto("/settings");
  const devices = ivan.getByRole("region", { name: en["settings.devices"] });
  await expect(devices).toContainText(/Chrome on (Linux|macOS|Windows)/);
  await expect(devices.getByText(en["settings.thisDevice"])).toBeVisible();

  const notes = ivan.getByRole("region", { name: en["settings.notifications"] });
  await notes.getByLabel(en["settings.quietFrom"], { exact: true }).selectOption("22:00");
  await notes.getByRole("button", { name: en["settings.saveQuiet"] }).click();
  // One end only is refused.
  await expect(notes.getByRole("alert")).toHaveText(en["settings.quietBoth"]);
  await notes.getByLabel(en["settings.quietTo"], { exact: true }).selectOption("07:30");
  await notes.getByRole("button", { name: en["settings.saveQuiet"] }).click();
  await expect(notes.getByRole("status")).toHaveText(en["settings.saved"]);
  const dnd = notes.getByRole("switch", { name: new RegExp(`^${en["notify.dnd"]}`) });
  await dnd.check();
  await expect(notes.getByRole("status")).toHaveText(en["settings.saved"]);

  await ivan.reload();
  await expect(notes.getByLabel(en["settings.quietFrom"], { exact: true })).toHaveValue("22:00");
  await expect(notes.getByLabel(en["settings.quietTo"], { exact: true })).toHaveValue("07:30");
  await expect(dnd).toBeChecked();
  // The notification centre shows the same.
  await ivan.getByRole("button", { name: en["notify.open"] }).click();
  await expect(ivan.getByRole("dialog", { name: en["notify.title"] })).toContainText(en["notify.quiet"].replace("{from}", "22:00").replace("{to}", "07:30"));
  await ivan.context().close();
});

test("the settings page fits a phone at 390 and 320 with large targets, and passes axe", async ({
  browser,
}) => {
  const context = await browser.newContext({
    storageState: "test-results/owner.json",
    bypassCSP: true,
  });
  const page = await context.newPage();
  await page.goto("/settings");
  await expect(page.getByRole("heading", { level: 1, name: en["settings.title"] })).toBeVisible();
  expect(await axe(page)).toEqual([]);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForTimeout(200);
    const over = await page.evaluate(() => {
      const main = document.querySelector("ortus-root")?.shadowRoot?.querySelector("ortus-shell")?.shadowRoot?.querySelector("main");
      return { doc: document.documentElement.scrollWidth, main: main ? main.scrollWidth - main.clientWidth : 0 };
    });
    expect(over.doc).toBeLessThanOrEqual(width);
    expect(over.main).toBeLessThanOrEqual(0);
    // The sub-navigation's links are big enough to tap.
    for (const box of await page.getByRole("navigation", { name: en["settings.title"] }).getByRole("link").evaluateAll((links) => links.map((l) => l.getBoundingClientRect().height))) {
      expect(box).toBeGreaterThanOrEqual(44);
    }
    expect(await smallTargets(page, "ortus-settings")).toEqual([]);
    expect(await smallTargets(page, "ortus-security")).toEqual([]);
  }
  await context.close();
});

test("screenshot for comparing with the board", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-04T14:52:00"));
  await page.goto("/settings/security");
  await expect(page.getByRole("heading", { level: 2, name: en["security.title"] })).toBeVisible();
  await page.goto("/settings");
  await expect(page.getByText(en["settings.thisDevice"], { exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/screens/next-ui-settings.png" });
});
