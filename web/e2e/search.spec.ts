// The command bar and the Search page (Next UI boards): Ctrl K opens the
// bar from anywhere in the shell, in every language; actions come from
// what was found; Ctrl Enter opens every result on the Search page, with
// tabs and counts, When, Show all and a preview.
import { expect, test, type Page } from "@playwright/test";
import { axe } from "./axe.js";
import ar from "../src/locales/ar.js";
import de from "../src/locales/de.js";
import en from "../src/locales/en.js";
import es from "../src/locales/es.js";
import fr from "../src/locales/fr.js";
import it from "../src/locales/it.js";
import pl from "../src/locales/pl.js";
import uk from "../src/locales/uk.js";


// axe is put in as a script: these tests lift the page's script policy.
test.use({ bypassCSP: true });

const NOW = Date.now();
const HITS = [
  { app: "chat", id: "e1", title: "#harbour-library", snippet: "Can we show the new harbour renders at the review?", meta: { path: "/chat?room=r1&message=e1", kind: "message", from: "Daniel Okafor" }, at: NOW - 60_000 },
  { app: "mail", id: "m1", title: "Re: Harbour Library, slab comments", snippet: "Two openings need a deeper lintel.", meta: { path: "/mail?thread=t1", from: "Jonas Berg" }, at: NOW - 3_600_000 },
  { app: "drive", id: "f1", title: "Area schedule, Harbour Library.xlsx", snippet: "", meta: { path: "/drive?file=f1", kind: "file", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }, at: NOW - 7_200_000 },
  { app: "people", id: "p1", title: "Daniel Okafor", snippet: "Project architect, harbour team", meta: { path: "/people?section=contacts", email: "daniel@lumen.example" }, at: 0 },
  { app: "mail", id: "m2", title: "Harbour Library invoice", snippet: "Invoice attached.", meta: { path: "/mail?thread=t2", from: "Sofia Reyes" }, at: NOW - 86_400_000 * 3 },
  { app: "mail", id: "m3", title: "Harbour site visit", snippet: "Thursday works.", meta: { path: "/mail?thread=t3", from: "Jonas Berg" }, at: NOW - 86_400_000 * 4 },
  { app: "mail", id: "m4", title: "Harbour drawings, rev E", snippet: "New reading room area.", meta: { path: "/mail?thread=t4", from: "Maja Nowak" }, at: NOW - 86_400_000 * 5 },
];

async function withHits(page: Page): Promise<string[]> {
  const asked: string[] = [];
  await page.route("**/api/v1/search?**", (route) => {
    const url = new URL(route.request().url());
    asked.push(url.search);
    const app = url.searchParams.get("app");
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const results = HITS.filter((h) => !app || h.app === app).slice(offset);
    return route.fulfill({ json: { results, words: ["harbour"], counts: { chat: 1, mail: 4, drive: 1, people: 1 }, total: 7, more: false } });
  });
  return asked;
}

for (const [code, texts] of [["en", en], ["pl", pl], ["uk", uk], ["de", de], ["fr", fr], ["es", es], ["it", it], ["ar", ar]] as const) {
  test(`Ctrl K opens the command bar in ${code}`, async ({ page }) => {
    await page.addInitScript((c) => localStorage.setItem("ortus.locale", c), code);
    await page.goto("/settings");
    await expect(page.locator("ortus-search")).toBeAttached();
    await page.keyboard.press("Control+k");
    const bar = page.getByRole("dialog", { name: texts["search.title"] as string });
    await expect(bar).toBeVisible();
    await expect(bar.getByRole("searchbox")).toBeFocused();
    await expect(bar.getByText(texts["search.scope"] as string)).toBeVisible();
  });
}

test("a search with nothing found offers its actions, opens every result, and Escape closes it", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.locator("ortus-search")).toBeAttached();
  await page.keyboard.press("Control+k");
  const bar = page.getByRole("dialog", { name: en["search.title"] });
  await bar.getByRole("searchbox").fill("gauge from:anna");
  await expect(bar.getByRole("status").filter({ hasText: en["search.nothing"] })).toBeVisible();
  const actions = bar.getByRole("list", { name: en["search.actions"] });
  await expect(actions).toContainText("Book a meeting with Anna");
  await expect(actions).toContainText("Write a message about “gauge”");
  await page.keyboard.press("Escape");
  await expect(bar).toBeHidden();
});

test("the command bar acts on what it found, and Ctrl Enter opens the Search page", async ({ page }) => {
  await withHits(page);
  await page.goto("/settings");
  await expect(page.locator("ortus-search")).toBeAttached();
  await page.getByRole("banner").getByRole("button", { name: en["shell.command"] }).click();
  const bar = page.getByRole("dialog", { name: en["search.title"] });
  await bar.getByRole("searchbox").fill("harbour");
  const actions = bar.getByRole("list", { name: en["search.actions"] });
  await expect(actions.getByRole("link").first()).toHaveText(/Start a call in #harbour-library/);
  await expect(actions.getByRole("link").first()).toHaveAttribute("href", "/calls?room=r1");
  await expect(actions).toContainText("Write to Daniel Okafor");
  const found = bar.getByRole("list", { name: en["search.found"] });
  await expect(found.getByRole("link")).toHaveCount(7);
  await expect(found.getByRole("link").nth(1)).toContainText(en["search.kind.mail"]);
  await expect(found.locator("mark").first()).toHaveText(/harbour/i);
  // The keyboard moves from the actions into what was found.
  await expect(actions.getByRole("link").first()).toHaveAttribute("aria-current", "true");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowDown");
  await expect(found.getByRole("link").first()).toHaveAttribute("aria-current", "true");
  expect(await axe(page)).toEqual([]);
  await page.screenshot({ path: "test-results/screens/next-ui-command.png" });
  await page.keyboard.press("Control+Enter");
  await expect(page).toHaveURL(/\/search\?q=harbour/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("7 results for “harbour”");
});

test("the Search page has a tab per kind with counts, When, Show all and a preview", async ({ page }) => {
  const asked = await withHits(page);
  await page.goto("/search?q=harbour");
  await expect(page).toHaveTitle(`${en["search.title"]} · Ortus`);
  const tabs = page.getByRole("tablist", { name: en["search.kinds"] });
  await expect(tabs.getByRole("tab")).toHaveText(["All 7", "Mail 4", "Chat 1", "Files 1", "People 1"]);
  // Under All: a few of each kind, then Show all.
  const mail = page.getByRole("region", { name: en["search.tab.mail"] });
  await expect(mail.getByRole("link")).toHaveCount(3);
  await mail.getByRole("link").first().click();
  const preview = page.getByRole("complementary", { name: en["search.preview"] });
  await expect(preview.getByRole("heading", { level: 3 })).toHaveText("Re: Harbour Library, slab comments");
  await expect(preview.getByRole("link", { name: en["search.openIt"] })).toHaveAttribute("href", "/mail?thread=t1");
  await expect(mail.getByRole("link").first()).toHaveAttribute("aria-current", "true");
  expect(await axe(page)).toEqual([]);
  await page.screenshot({ path: "test-results/screens/next-ui-search.png" });
  await mail.getByRole("button", { name: "Show all 4" }).click();
  await expect(tabs.getByRole("tab", { name: "Mail 4" })).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/kind=mail/);
  await expect(page.getByRole("region", { name: en["search.tab.mail"] }).getByRole("link")).toHaveCount(4);
  // When: the past week asks from a week ago.
  await page.getByLabel(en["search.when"]).selectOption("week");
  await expect.poll(() => asked.some((q) => q.includes("since="))).toBe(true);
  await expect(page).toHaveURL(/when=week/);
  // From: one of the senders found.
  await page.getByLabel(en["search.from"]).selectOption("Jonas Berg");
  await expect.poll(() => asked.some((q) => q.includes("from%3AJonas"))).toBe(true);
});

test("the Search page fits a phone", async ({ page }) => {
  await withHits(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/search?q=harbour");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await axe(page)).toEqual([]);
});
