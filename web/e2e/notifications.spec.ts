// The bell and the notification centre (WebNotifications board) in six
// languages: the panel opens from the rail with its tabs and quiet
// hours; do not disturb is kept.
import { expect, test } from "@playwright/test";
import ar from "../src/locales/ar.js";
import de from "../src/locales/de.js";
import en from "../src/locales/en.js";
import es from "../src/locales/es.js";
import fr from "../src/locales/fr.js";
import it from "../src/locales/it.js";
import pl from "../src/locales/pl.js";
import uk from "../src/locales/uk.js";

for (const [code, texts, dir] of [["en", en, "ltr"], ["pl", pl, "ltr"], ["uk", uk, "ltr"], ["de", de, "ltr"], ["fr", fr, "ltr"], ["es", es, "ltr"], ["it", it, "ltr"], ["ar", ar, "rtl"]] as const) {
  test(`the notification centre opens in ${code}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.addInitScript((c) => localStorage.setItem("ortus.locale", c), code);
    await page.goto("/settings");
    await page.getByRole("button", { name: texts["notify.open"] as string }).click();
    const panel = page.getByRole("dialog", { name: texts["notify.title"] as string });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("button", { name: texts["notify.alerts"] as string })).toBeVisible();
    await expect(panel.getByText(texts["notify.none"] as string)).toBeVisible();
    await expect(panel.getByText(texts["notify.noQuiet"] as string)).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("dir", dir);
    expect(errors).toEqual([]);
  });
}

test("do not disturb is kept", async ({ page }) => {
  await page.goto("/settings");
  await page.getByRole("button", { name: en["notify.open"] }).click();
  const panel = page.getByRole("dialog", { name: en["notify.title"] });
  const toggle = panel.getByRole("switch", { name: en["notify.dnd"] });
  const was = await toggle.isChecked();
  await toggle.click();
  await expect(toggle).toBeChecked({ checked: !was });
  await page.reload();
  await page.getByRole("button", { name: en["notify.open"] }).click();
  await expect(page.getByRole("dialog", { name: en["notify.title"] }).getByRole("switch", { name: en["notify.dnd"] })).toBeChecked({ checked: !was });
});

// The board's panel: grouped by day, who in bold, answers at hand for an
// invitation, Open for an approval, and Mark all read.
test("the panel groups by day, answers an invitation and marks everything read", async ({ page }) => {
  const now = Date.now();
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  let unread = 3;
  const answered: unknown[] = [];
  const read: unknown[] = [];
  const items = () => [
    { id: "n1", app: "chat", kind: "mention", title: "Daniel Okafor mentioned you in #harbour-library", detail: "", path: "/chat?room=r1", at: now - 60_000, read: unread === 0, key: "mention", args: { who: "Daniel Okafor", where: "#harbour-library" } },
    { id: "n2", app: "calendar", kind: "update", title: "Daniel Okafor invited you to Site visit", detail: "", path: "/calendar?event=e1", at: now - 120_000, read: unread === 0, key: "invite", args: { who: "Daniel Okafor", what: "Site visit", start: midnight.getTime() + 86_400_000 * 2 + 10 * 3_600_000, end: midnight.getTime() + 86_400_000 * 2 + 11.5 * 3_600_000, rsvp: "/calendar/events/e1/rsvp" } },
    { id: "n3", app: "docs", kind: "approval", title: "Review: Harbour Library drawings", detail: "", path: "/docs?review=rv1", at: now - 180_000, read: unread === 0, key: "review", args: { what: "Harbour Library drawings" } },
    { id: "n4", app: "drive", kind: "update", title: "Jonas Berg shared Level 2 slab, rev D with you", detail: "", path: "/drive?file=f1", at: midnight.getTime() - 86_400_000, read: true, key: "share", args: { who: "Jonas Berg", what: "Level 2 slab, rev D" } },
  ];
  await page.route("**/api/v1/notifications", (route) => route.fulfill({ json: { items: items(), unread, counts: { mention: unread ? 1 : 0, approval: unread ? 1 : 0, alert: 0 }, quiet: { from: null, to: null, dnd: false } } }));
  await page.route("**/api/v1/notifications/read", async (route) => {
    read.push(route.request().postDataJSON());
    if (route.request().postDataJSON().all) unread = 0;
    await route.fulfill({ json: {} });
  });
  await page.route("**/api/v1/calendar/events/e1/rsvp", async (route) => {
    answered.push(route.request().postDataJSON());
    await route.fulfill({ json: {} });
  });
  await page.goto("/settings");
  await page.getByRole("button", { name: /^Notifications/ }).click();
  const panel = page.getByRole("dialog", { name: en["notify.title"] });
  await expect(panel.getByRole("list", { name: en["notify.today"] }).getByRole("listitem")).toHaveCount(3);
  await expect(panel.getByRole("list", { name: en["notify.earlier"] })).toContainText("Jonas Berg shared Level 2 slab, rev D with you");
  await expect(panel.locator("strong.who").first()).toHaveText("Daniel Okafor");
  await expect(panel.getByRole("link", { name: en["notify.openIt"] })).toHaveAttribute("href", "/docs?review=rv1");
  await expect(panel.getByRole("listitem").nth(1)).toContainText(/10:00 – 11:30/);
  await page.screenshot({ path: "test-results/screens/next-ui-notifications.png" });
  await panel.getByRole("group", { name: en["notify.answer"] }).getByRole("button", { name: en["notify.accept"] }).click();
  await expect(panel.getByRole("status")).toHaveText(en["notify.answered.accepted"]);
  expect(answered).toEqual([{ answer: "accepted" }]);
  await panel.getByRole("button", { name: en["notify.markAll"] }).click();
  await expect.poll(() => read.some((r) => (r as { all?: boolean }).all === true)).toBe(true);
  await expect(panel.getByRole("button", { name: en["notify.markAll"] })).toBeDisabled();
});

test("a focus block holds what came in it, and Show shows it", async ({ page }) => {
  const from = new Date();
  from.setHours(9, 0, 0, 0);
  const to = new Date(from.getTime() + 3_600_000);
  const asked: string[] = [];
  await page.route("**/api/v1/notifications**", (route) => {
    const url = route.request().url();
    if (!url.includes("/notifications?") && !url.endsWith("/notifications")) return route.fallback();
    asked.push(url);
    const shown = url.includes("held=1");
    return route.fulfill({
      json: {
        items: shown ? [{ id: "h1", app: "chat", kind: "mention", title: "Held one", detail: "", path: "/chat", at: Date.now(), read: false, key: null, args: null }] : [],
        unread: shown ? 1 : 0,
        counts: {},
        quiet: { from: null, to: null, dnd: false },
        held: shown ? null : { from: from.getTime(), to: to.getTime(), apps: { chat: 6, mail: 2 } },
      },
    });
  });
  await page.goto("/settings");
  await page.getByRole("button", { name: /^Notifications/ }).click();
  const panel = page.getByRole("dialog", { name: en["notify.title"] });
  await expect(panel.getByRole("status")).toContainText("Held during your focus block, 09:00 – 10:00:");
  await expect(panel.getByRole("status")).toContainText("6 messages, 2 mails");
  await panel.getByRole("button", { name: en["notify.showHeld"] }).click();
  await expect(panel).toContainText("Held one");
  expect(asked.some((u) => u.includes("held=1"))).toBe(true);
});
