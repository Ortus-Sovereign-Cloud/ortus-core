// A newcomer's first day: the invitation link, the welcome page and
// personal settings. Each test invites its own person (by mail, through
// the test mail server), so the shared owner's settings stay untouched.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { LOCALES } from "../src/i18n.js";
import ar from "../src/locales/ar.js";
import de from "../src/locales/de.js";
import en from "../src/locales/en.js";
import es from "../src/locales/es.js";
import fr from "../src/locales/fr.js";
import it from "../src/locales/it.js";
import pl from "../src/locales/pl.js";
import uk from "../src/locales/uk.js";

const CATALOGS = { en, pl, uk, de, fr, es, it, ar } as const;
type Code = keyof typeof CATALOGS;
const MAILPIT = process.env.ORTUS_TEST_MAILPIT;

async function linkFor(email: string): Promise<string> {
  for (let i = 0; i < 50; i += 1) {
    const found = await (await fetch(`${MAILPIT}/api/v1/search?query=to:${encodeURIComponent(email)}`)).json();
    const id = found.messages?.[0]?.ID;
    if (id) {
      const message = await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json();
      const link = String(message.Text).match(/https?:\/\/\S+\/welcome\/accept#[A-Za-z0-9_-]+/)?.[0];
      if (link) return link;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`no invitation arrived for ${email}`);
}

/** The owner invites a newcomer; the newcomer follows the link in a browser of their own. */
async function newcomer(owner: Page, browser: Browser, name: string, locale?: string): Promise<Page> {
  const email = `${name.split(" ")[0]!.toLowerCase()}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@ministry.example`;
  const invited = await owner.request.post("/api/v1/admin/users", {
    headers: { "X-Requested-With": "ortus" },
    data: { email, name, groups: ["Logistics"] },
  });
  expect(invited.status()).toBe(200);
  const link = new URL(await linkFor(email));
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  if (locale) await page.addInitScript((code) => localStorage.setItem("ortus.locale", code), locale);
  await page.goto(link.pathname + link.hash);
  await expect(page).toHaveURL(/\/welcome$/);
  return page;
}

test.describe("an invitation link", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("that was used or never existed says so", async ({ page }) => {
    await page.goto("/welcome/accept#not-a-real-invitation");
    await expect(page.getByRole("alert")).toHaveText(en["accept.expired"]);
    await expect(page).toHaveURL(/\/welcome\/accept$/); // the token left the address bar
  });
});

test("on a phone, an invitation offers the Ortus app first and waits", async ({ page, browser }) => {
  const email = `phone-${Date.now()}-${Math.floor(Math.random() * 1e6)}@ministry.example`;
  const invited = await page.request.post("/api/v1/admin/users", { headers: { "X-Requested-With": "ortus" }, data: { email, name: "Olena Hrytsenko" } });
  expect(invited.status()).toBe(200);
  const link = new URL(((await invited.json()) as { link: string }).link);
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  });
  const phone = await context.newPage();
  await phone.goto(link.pathname + link.hash);
  const origin = new URL(phone.url()).origin;
  await expect(phone.getByRole("link", { name: en["accept.openApp"] })).toHaveAttribute(
    "href",
    `ortus://join?server=${encodeURIComponent(origin)}&code=${encodeURIComponent(link.hash.slice(1))}`,
  );
  await expect(phone.getByText(en["accept.noApp"])).toBeVisible();
  // The link is still unused: this browser can take it instead.
  await phone.getByRole("button", { name: en["accept.continueHere"] }).click();
  await expect(phone).toHaveURL(/\/welcome$/);
  await context.close();
});

test.describe("the shared app link of an invitation", () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  const code = "GrZQMSTSLFQ-bZjJLte7CE2wAbAZye7iS0osZU1a8os";

  test("names the installation and goes there only when asked", async ({ page }) => {
    const server = "https://work.ministry.example";
    await page.goto(`/i#s=${encodeURIComponent(server)}&c=${code}`);
    await expect(page.getByText(en["relay.lead"].replace("{host}", "work.ministry.example"))).toBeVisible();
    await expect(page.getByRole("link", { name: en["relay.continue"].replace("{host}", "work.ministry.example") })).toHaveAttribute("href", `${server}/welcome/accept#${code}`);
    await expect(page).toHaveURL(/\/i$/); // the code left the address bar
  });

  test("on a phone, offers the app first", async ({ browser }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36" });
    const phone = await context.newPage();
    const server = "https://work.ministry.example";
    await phone.goto(`/i#s=${encodeURIComponent(server)}&c=${code}`);
    await expect(phone.getByRole("link", { name: en["accept.openApp"] })).toHaveAttribute("href", `ortus://join?server=${encodeURIComponent(server)}&code=${code}`);
    await context.close();
  });

  test("refuses what is not an invitation", async ({ page }) => {
    for (const fragment of [`s=${encodeURIComponent("javascript:alert(1)")}&c=${code}`, `s=${encodeURIComponent("http://evil.example")}&c=${code}`, "s=https%3A%2F%2Fok.example&c=short", ""]) {
      await page.goto(`/i#${fragment}`);
      await expect(page.getByRole("alert")).toHaveText(en["relay.broken"]);
      await expect(page.getByRole("link", { name: /Continue to/ })).toHaveCount(0);
    }
  });
});

test.describe("with a test mail server", () => {
  test.skip(!process.env.ORTUS_TEST_SMTP, "needs a test mail server (ORTUS_TEST_SMTP, ORTUS_TEST_MAILPIT)");

  test("a newcomer follows the invitation and works through the first day", async ({ page, browser }) => {
    const iryna = await newcomer(page, browser, "Iryna Savchenko");
    await expect(iryna.getByRole("heading", { level: 1, name: en["welcome.title"].replace("{name}", "Iryna") })).toBeVisible();
    await expect(iryna.getByText(en["welcome.team.detailGroups"].replace("{groups}", "Logistics"))).toBeVisible();
    await expect(iryna.getByText(en["welcome.help"])).toBeVisible();
    await iryna.getByRole("button", { name: en["welcome.team.action"] }).click();
    await expect(iryna.getByRole("region", { name: en["welcome.team.title"] }).getByText(en["overview.done"], { exact: true })).toBeVisible();
    const terms = iryna.context().waitForEvent("page");
    await iryna.getByRole("link", { name: en["welcome.policies.action"] }).click();
    await (await terms).close();
    await expect(iryna.getByText(en["overview.progress"].replace("{done}", "2").replace("{total}", "3"))).toBeVisible();
    await expect(iryna.getByRole("link", { name: en["welcome.secure.action"] })).toHaveAttribute("href", "/settings/security");
  });

  test("a newcomer changes text size, motion, language and name", async ({ page, browser }) => {
    const marek = await newcomer(page, browser, "Marek Nowak");
    await marek.goto("/settings");
    await marek.getByLabel(en["settings.textSize"]).selectOption("125");
    await expect(marek.locator("html")).toHaveAttribute("data-text-size", "125");
    await marek.getByLabel(en["settings.reduceMotion"]).selectOption("reduce");
    await expect(marek.locator("html")).toHaveAttribute("data-motion", "reduce");
    await marek.reload();
    await expect(marek.locator("html")).toHaveAttribute("data-text-size", "125");

    const profile = marek.getByRole("region", { name: en["settings.profile"] });
    await profile.getByLabel(en["people.name"], { exact: true }).fill("Marek A. Nowak");
    await profile.getByRole("button", { name: en["settings.saveProfile"] }).click();
    await expect(marek.getByRole("status")).toHaveText(en["settings.saved"]);

    await expect(marek.getByText(en["settings.thisDevice"], { exact: true })).toBeVisible();
    await marek.locator("ortus-settings").getByLabel(en["settings.language"], { exact: true }).selectOption("pl");
    await expect(marek.locator("html")).toHaveAttribute("lang", "pl");
    await expect(marek.getByRole("heading", { name: pl["settings.title"] as string })).toBeVisible();
    await marek.reload();
    await expect(marek.locator("html")).toHaveAttribute("lang", "pl");

    await marek.getByRole("button", { name: pl["settings.signOut"] as string }).click();
    await expect(marek).toHaveURL(/\/sign-in$/);
  });

  for (const locale of LOCALES) {
    const catalog = CATALOGS[locale.code as Code];
    test(`the first day and settings are in ${locale.name}`, async ({ page, browser }) => {
      const person = await newcomer(page, browser, "Sam Kim", locale.code);
      await expect(person.getByRole("heading", { name: catalog["welcome.secure.title"] as string })).toBeVisible();
      await expect(person.locator("html")).toHaveAttribute("dir", locale.dir);
      await person.goto("/settings");
      await expect(person.getByRole("heading", { name: catalog["settings.languageAccessibility"] as string })).toBeVisible();
    });
  }

  test("screenshots of the first day and settings for comparing with the boards", async ({ page, browser }) => {
    const iryna = await newcomer(page, browser, "Iryna Savchenko");
    await expect(iryna.getByRole("heading", { name: en["welcome.secure.title"] })).toBeVisible();
    await iryna.screenshot({ path: "test-results/welcome.png" });
    await iryna.goto("/settings");
    await expect(iryna.getByText(en["settings.thisDevice"], { exact: true })).toBeVisible();
    await iryna.screenshot({ path: "test-results/settings.png" });
  });
});
