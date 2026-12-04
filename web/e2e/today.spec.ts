// The start page (Next UI, Today board): what needs the person across
// apps, what comes next with its call, and what they had open, with a
// fixed clock and the board's own example so the picture can be compared.
import { expect, test, type Page } from "@playwright/test";
import en from "../src/locales/en.js";
import pl from "../src/locales/pl.js";
import { axe } from "./axe.js";

// Wednesday 2 December 2026, 13:05 in the browser's zone.
const NOW = new Date(2026, 11, 2, 13, 5);
const at = (h: number, m = 0, dayOffset = 0) => new Date(2026, 11, 2 + dayOffset, h, m).getTime();

const FEED = {
  needs: [
    { kind: "approval", title: "Approve the invoice for Harbour Library drawings", detail: "from Sofia Reyes · due 14:00", at: at(9, 12), due: at(14), path: "/approvals/1" },
    { kind: "mail", title: "Structural comments on the level 2 slab", detail: "Jonas Berg", at: at(11, 42), path: "/mail/m/1", count: 2 },
    { kind: "mention", title: "“Can we show the new façade renders at the review?”", detail: "#harbour-library · Daniel Okafor", at: at(12, 5), path: "/chat/r/1" },
    { kind: "comments", title: "Competition brief, Wola Courtyards", detail: "", at: at(16, 0, -1), count: 2, path: "/docs/d/1" },
  ],
  next: [
    { title: "Client review, Harbour Library", start: at(15), end: at(15, 45), path: "/calendar/e/1", call: "/calls/room/1", people: 6, place: "city library team" },
    { title: "Wola Courtyards design sync", start: at(16, 30), end: at(17), path: "/calendar/e/2", people: 4 },
    { title: "Studio drinks", start: at(18), end: at(20), path: "/calendar/e/3", people: 12 },
  ],
  recent: [
    { kind: "sheet", title: "Area schedule, Harbour Library", detail: "", at: at(12, 45), path: "/docs/s/1" },
    { kind: "document", title: "Competition brief, v2", detail: "", at: at(13, 0, -1), path: "/docs/d/2" },
    { kind: "folder", title: "Site photos, November", detail: "", at: at(10), path: "/drive/f/1", count: 48 },
    { kind: "room", title: "#wola-courtyards", detail: "", at: at(11), path: "/chat/r/2", count: 6 },
  ],
};

async function withFeed(page: Page, feed: unknown = FEED): Promise<void> {
  await page.clock.setFixedTime(NOW);
  await page.route("**/api/v1/today", (route) => route.fulfill({ json: feed }));
  await page.route("**/api/v1/site", async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), name: "Lumen Studio" } }));
}

test.use({ bypassCSP: true });

test("Today shows what needs the person, what is next and where they left off", async ({ page }) => {
  await withFeed(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Good afternoon, Taras");
  await expect(page.getByText("4 things need you before Client review, Harbour Library at 15:00.")).toBeVisible();
  const needs = page.getByRole("region", { name: en["today.needs"] });
  await expect(needs.getByRole("link")).toHaveCount(4);
  // Due soonest first, with how long is left; the kind leads each detail.
  await expect(needs.getByRole("link").first()).toContainText("Approval · from Sofia Reyes");
  await expect(needs.getByRole("link").first()).toContainText(/in 55 min/);
  await expect(needs.getByRole("link").nth(3)).toContainText("Yesterday");
  await expect(needs.getByRole("link").first()).toHaveAttribute("href", "/approvals/1");
  const next = page.getByRole("region", { name: en["today.next"] });
  await expect(next.getByRole("link", { name: en["today.join"] })).toHaveAttribute("href", "/calls/room/1");
  await expect(next).toContainText("15:00 – 15:45 · call");
  await expect(next).toContainText("6 people · city library team");
  await expect(next.getByRole("link", { name: /16:30/ })).toContainText("Wola Courtyards design sync");
  const recent = page.getByRole("region", { name: en["today.recent"] });
  await expect(page.getByText("Mail · Jonas Berg · 2 attachments")).toBeVisible();
  await expect(page.getByText("Document · 2 comments for you")).toBeVisible();
  await expect(recent.getByRole("link")).toHaveText([/Edited 20 min\. ago/, /Edited yesterday/, /48 files/, /6 unread/]);
  await expect(recent.getByRole("link")).toHaveText([/Spreadsheet\s*Area schedule/, /Document\s*Competition brief, v2/, /Folder\s*Site photos/, /Chat\s*#wola-courtyards/]);
  expect(await axe(page)).toEqual([]);
  await page.screenshot({ path: "test-results/screens/next-ui-today.png" });
});

test("Today says when nothing waits, and when it could not load", async ({ page }) => {
  await withFeed(page, { needs: [], next: [], recent: [] });
  await page.goto("/");
  await expect(page.locator("ortus-today .summary")).toHaveText(en["today.empty"]);
  await expect(page.getByRole("region", { name: en["today.next"] })).toContainText(en["today.nothingNext"]);
  await expect(page.getByRole("region", { name: en["today.recent"] })).toHaveCount(0);
  await page.unroute("**/api/v1/today");
  await page.route("**/api/v1/today", (route) => route.fulfill({ status: 500, json: { error: { code: "internal", message: "x", request_id: "r" } } }));
  await page.reload();
  await expect(page.getByRole("alert")).toHaveText(en["today.loadFailed"]);
});

test("Today is in the person's language and fits a phone", async ({ page }) => {
  await withFeed(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.locator("ortus-shell header .language > button").click();
  await page.locator('ortus-shell [role="menuitemradio"][lang="pl"]').click();
  await expect(page.getByRole("region", { name: pl["today.needs"] as string })).toBeVisible();
  await expect(page.getByRole("link", { name: pl["today.join"] as string })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await axe(page)).toEqual([]);
  await page.screenshot({ path: "test-results/screens/next-ui-today-phone.png", fullPage: true });
  await page.locator("ortus-shell header .language > button").click();
  await page.locator('ortus-shell [role="menuitemradio"][lang="en"]').click();
});

test("an owner sees the first steps until they are done or put away", async ({ page }) => {
  await withFeed(page);
  let dismissed = false;
  const steps = () => ({
    steps: [
      { id: "passkey", done: true, count: 1 },
      { id: "people", done: true, count: 3 },
      { id: "domain", done: false, domain: null },
      { id: "mail", done: false },
      { id: "phone", done: false },
    ],
    done: 2,
    dismissed,
  });
  await page.route("**/api/v1/me/first-steps", (route) => route.fulfill({ json: steps() }));
  await page.route("**/api/v1/me/first-steps/dismiss", (route) => ((dismissed = true), route.fulfill({ json: steps() })));
  await page.goto("/");
  const card = page.getByRole("region", { name: en["first.title"] });
  await expect(card).toContainText("2 of 5 done");
  await expect(card.getByRole("listitem")).toHaveCount(5);
  await expect(card.getByRole("link", { name: en["first.domain.go"] })).toHaveAttribute("href", "/admin/domains");
  await expect(card.getByRole("listitem").nth(1)).toContainText("Done: 3 people here");
  expect(await axe(page)).toEqual([]);
  await page.screenshot({ path: "test-results/screens/next-ui-first-run.png" });
  await card.getByRole("button", { name: en["first.putAway"] }).click();
  await expect(card).toHaveCount(0);
});
