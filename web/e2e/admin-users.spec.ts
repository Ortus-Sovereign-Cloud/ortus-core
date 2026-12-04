// Admin › Users & groups, as the owner.
import { expect, test, type Page } from "@playwright/test";
import { smallTargets } from "./targets.js";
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

test.describe.configure({ mode: "serial" });

test("the owner invites someone, imports a list and suspends a person", async ({ page }) => {
  await page.goto("/admin/users");
  await expect(page.getByRole("heading", { level: 1, name: en["admin.users"] })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "taras@ministry.example" })).toBeVisible();

  await page.getByRole("button", { name: en["people.invite"] }).click();
  await page.getByLabel(en["people.name"], { exact: true }).fill("Iryna Savchenko");
  await page.getByLabel(en["people.email"], { exact: true }).fill("iryna@ministry.example");
  await page.getByLabel(en["people.groupsField"]).fill("Procurement");
  await page.getByRole("button", { name: en["people.send"] }).click();
  const sent = page.getByRole("dialog", { name: en["people.invitationFor"].replace("{name}", "Iryna Savchenko") });
  // With a test mail server the letter goes; without one, the link is the way.
  const said = process.env.ORTUS_TEST_SMTP ? en["people.sentTo"].replace("{address}", "iryna@ministry.example") : en["people.notSent.no_mail"];
  await expect(sent.getByRole("status")).toHaveText(said);
  await expect(sent.getByLabel(en["people.link"], { exact: true })).toHaveValue(/\/welcome\/accept#/);
  await sent.getByRole("button", { name: en["people.done"] }).click();
  const iryna = page.getByRole("row").filter({ hasText: "iryna@ministry.example" });
  await expect(iryna).toContainText(en["people.state.invited"]);

  await page.locator("#csv").setInputFiles({
    name: "people.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("email,name,role,groups\njonas@ministry.example,Jonas Berg,member,Procurement\nbroken line\n"),
  });
  await expect(page.getByRole("alert")).toHaveText(en["people.imported"].replace("{added}", "1").replace("{failed}", "1"));
  await expect(page.getByRole("row").filter({ hasText: "jonas@ministry.example" })).toBeVisible();

  await page.getByLabel(en["people.filter"]).fill("procurement");
  await expect(page.getByRole("row")).toHaveCount(3); // the header and two people
  await page.getByLabel(en["people.filter"]).fill("");
  await expect(page.getByRole("row").filter({ hasText: "taras@ministry.example" })).toBeVisible();

  await page.getByRole("row").filter({ hasText: "jonas@ministry.example" }).click();
  await expect(page.getByRole("complementary", { name: "Jonas Berg" })).toBeVisible();
  await page.getByRole("button", { name: en["people.suspend"], exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(en["people.suspended"]);
  await expect(page.getByRole("row").filter({ hasText: "jonas@ministry.example" })).toContainText(en["people.state.suspended"]);

  // The owner removes Jonas: the address typed again, then he is gone.
  await page.getByRole("button", { name: en["people.remove"], exact: true }).click();
  const dialog = page.getByRole("dialog", { name: en["people.removeTitle"].replace("{name}", "Jonas Berg") });
  const confirm = dialog.getByRole("button", { name: en["people.removeConfirm"] });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(en["people.removeType"].replace("{email}", "jonas@ministry.example")).fill("jonas@ministry.example");
  await confirm.click();
  await expect(page.getByRole("status")).toHaveText(en["people.removed"]);
  await expect(page.getByRole("row").filter({ hasText: "jonas@ministry.example" })).toHaveCount(0);
});

test("the rail has the admin console for administrators", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("navigation").getByRole("link", { name: en["app.admin"] }).click();
  await expect(page).toHaveURL(/\/admin$/);
});

for (const locale of LOCALES) {
  const catalog = CATALOGS[locale.code as Code];
  test(`the users page is in ${locale.name}`, async ({ page }) => {
    await page.addInitScript((code) => localStorage.setItem("ortus.locale", code), locale.code);
    await page.goto("/admin/users");
    await expect(page.getByRole("heading", { level: 1, name: catalog["admin.users"] as string })).toBeVisible();
    await expect(page.getByRole("button", { name: catalog["people.invite"] as string })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("dir", locale.dir);
  });
}

async function invite(page: Page, name: string, email: string): Promise<void> {
  const r = await page.request.post("/api/v1/admin/users", { headers: { "X-Requested-With": "ortus" }, data: { email, name } });
  expect(r.status(), await r.text()).toBe(200);
}

test("the owner ticks people and acts on them together", async ({ page }) => {
  const tag = Math.random().toString(36).slice(2, 7);
  const anna = `Anna Bulk ${tag}`;
  const borys = `Borys Bulk ${tag}`;
  await invite(page, anna, `anna-${tag}@ministry.example`);
  await invite(page, borys, `borys-${tag}@ministry.example`);
  await page.goto("/admin/users");

  // A group made by hand, from the Groups panel.
  const groups = page.getByRole("complementary", { name: en["people.groupsTitle"] });
  await groups.getByRole("button", { name: en["people.newGroup"] }).click();
  await page.getByRole("dialog", { name: en["people.newGroup"] }).getByLabel(en["people.groupName"]).fill(`Field ${tag}`);
  await page.getByRole("button", { name: en["people.makeGroup"] }).click();
  await expect(page.getByRole("status")).toHaveText(en["people.groupMade"]);
  await expect(groups.getByRole("button", { name: `Field ${tag}, 0 people` })).toBeVisible();

  // Ticking a box does not open the person; the bar says how many.
  await page.getByRole("checkbox", { name: en["people.select"].replace("{name}", anna) }).check();
  await page.getByRole("checkbox", { name: en["people.select"].replace("{name}", borys) }).check();
  await expect(page.getByRole("complementary", { name: anna })).toHaveCount(0);
  const bar = page.getByRole("region", { name: "2 selected" });
  await expect(bar).toBeVisible();

  // Add to group: each person with the group's own endpoint.
  await bar.getByRole("button", { name: en["people.addToGroup"] }).click();
  const toGroup = page.getByRole("dialog", { name: "Add 2 people to a group" });
  await toGroup.getByLabel(en["people.group"]).selectOption({ label: `Field ${tag}` });
  await toGroup.getByRole("button", { name: en["people.addToGroup"] }).click();
  await expect(page.getByRole("status")).toContainText(en["people.bulkDone"].replace("{done}", "2").replace("{total}", "2"));
  await expect(groups.getByRole("button", { name: `Field ${tag}, 2 people` })).toBeVisible();
  await expect(page.getByRole("region", { name: /selected$/ })).toHaveCount(0);

  // A group's people: one out, back in, then the group goes (its people stay).
  await groups.getByRole("button", { name: `Field ${tag}, 2 people` }).click();
  const group = page.getByRole("dialog", { name: `Field ${tag}` });
  await expect(group.getByRole("listitem")).toHaveCount(2);
  await group.getByRole("button", { name: en["people.removeFrom"].replace("{name}", borys).replace("{group}", `Field ${tag}`) }).click();
  await expect(group.getByRole("listitem")).toHaveCount(1);
  await group.getByLabel(en["people.addPerson"]).selectOption({ label: `${borys} · borys-${tag}@ministry.example` });
  await group.getByRole("button", { name: en["people.add"], exact: true }).click();
  await expect(group.getByRole("listitem")).toHaveCount(2);
  await group.getByRole("button", { name: en["people.done"] }).click();

  // Change role for both.
  await page.getByRole("checkbox", { name: en["people.select"].replace("{name}", anna) }).check();
  await page.getByRole("checkbox", { name: en["people.select"].replace("{name}", borys) }).check();
  await bar.getByRole("button", { name: en["people.changeRole"] }).click();
  const role = page.getByRole("dialog", { name: "Change the role of 2 people" });
  await role.getByLabel(en["people.role"]).selectOption("admin");
  await role.getByRole("button", { name: en["people.changeRole"] }).click();
  await expect(page.getByRole("status")).toContainText(en["people.bulkDone"].replace("{done}", "2").replace("{total}", "2"));
  await expect(page.getByRole("row").filter({ hasText: anna })).toContainText(en["people.admin"]);

  // Suspend, with oneself among them: the others are suspended, oneself is listed as not done.
  await page.getByRole("checkbox", { name: en["people.select"].replace("{name}", anna) }).check();
  await page.getByRole("checkbox", { name: en["people.select"].replace("{name}", borys) }).check();
  await page.getByRole("checkbox", { name: en["people.select"].replace("{name}", "Taras Bondar") }).check();
  await page.getByRole("region", { name: "3 selected" }).getByRole("button", { name: en["people.suspend"] }).click();
  const suspend = page.getByRole("dialog", { name: "Suspend 3 people?" });
  await expect(suspend).toContainText(en["people.suspendLead"]);
  await suspend.getByRole("button", { name: en["people.suspend"] }).click();
  const said = page.getByRole("status");
  await expect(said).toContainText(en["people.bulkDone"].replace("{done}", "2").replace("{total}", "3"));
  await expect(said).toContainText(`Taras Bondar: ${en["people.notYourself"]}`);
  await expect(page.getByRole("row").filter({ hasText: anna })).toContainText(en["people.state.suspended"]);

  // Set up sign-in again: new links, to hand out as a list.
  await page.getByRole("checkbox", { name: en["people.select"].replace("{name}", anna) }).check();
  await page.getByRole("region", { name: "1 selected" }).getByRole("button", { name: en["people.resetBulk"] }).click();
  await page.getByRole("dialog", { name: "Set up sign-in again for 1 person?" }).getByRole("button", { name: en["people.resetBulk"] }).click();
  await expect(page.getByRole("status")).toContainText(en["people.bulkDone"].replace("{done}", "1").replace("{total}", "1"));
  await expect(page.getByRole("button", { name: en["people.downloadLinks"] })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: anna })).toContainText(en["people.state.invited"]);

  // The group goes; its people stay.
  await groups.getByRole("button", { name: `Field ${tag}, 2 people` }).click();
  await group.getByRole("button", { name: en["people.deleteGroup"] }).click();
  await group.getByRole("button", { name: en["people.deleteGroupYes"], exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(en["people.groupDeleted"]);
  await expect(groups.getByRole("button", { name: new RegExp(`^Field ${tag},`) })).toHaveCount(0);
  await expect(page.getByRole("row").filter({ hasText: borys })).toBeVisible();
});

test("in hosted Ortus the owner sees the seats and each person's", async ({ page }) => {
  await page.route("**/api/v1/site", async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), hosted: true } }));
  await page.route("**/api/v1/workspace/billing", (route) =>
    route.fulfill({ json: { plan: "team", unlimited: false, seats: 15, seats_used: 14, seats_bought: 15, storage_bytes: null, stored_bytes: 0, status: "active", interval: "year", period_end: null, cancel_at: null, storage_blocks: 0, can_buy: true } }),
  );
  await page.goto("/admin/users");
  await expect(page.getByText(en["people.seatsUsed"].replace("{used}", "14").replace("{of}", "15"))).toBeVisible();
  await expect(page.getByRole("columnheader", { name: en["people.seat"] })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "taras@ministry.example" }).getByRole("cell").last()).toHaveText(en["console.team"]);
});

test("the people page fits a phone at 390 and 320, its list scrolling inside its card", async ({ page }) => {
  await page.goto("/admin/users");
  await expect(page.getByRole("heading", { level: 1, name: en["admin.users"] })).toBeVisible();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForTimeout(200);
    const over = await page.evaluate(() => {
      const main = document.querySelector("ortus-root")?.shadowRoot?.querySelector("ortus-shell")?.shadowRoot?.querySelector("main");
      return { doc: document.documentElement.scrollWidth, main: main ? main.scrollWidth - main.clientWidth : 0 };
    });
    expect(over.doc).toBeLessThanOrEqual(width);
    expect(over.main).toBeLessThanOrEqual(0);
    // Ticking a person is a target big enough for a finger.
    const box = (await page.getByRole("checkbox", { name: en["people.select"].replace("{name}", "Taras Bondar") }).locator("..").boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    expect(await smallTargets(page, "ortus-admin-users")).toEqual([]);
  }
  // With the bar, a person open and a bulk dialog, still a finger's size.
  await page.getByRole("checkbox", { name: en["people.select"].replace("{name}", "Taras Bondar") }).check();
  await page.getByRole("row").filter({ hasText: "taras@ministry.example" }).getByRole("cell").nth(2).click();
  expect(await smallTargets(page, "ortus-admin-users")).toEqual([]);
  await page.getByRole("region", { name: "1 selected" }).getByRole("button", { name: en["people.changeRole"] }).click();
  await expect(page.getByRole("dialog", { name: "Change the role of 1 person" })).toBeVisible();
  expect(await smallTargets(page, "ortus-admin-users")).toEqual([]);
});

test("the bulk bar stays in view while the list scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 500 });
  await page.goto("/admin/users");
  await page.getByRole("checkbox", { name: en["people.select"].replace("{name}", "Taras Bondar") }).check();
  const bar = page.getByRole("region", { name: "1 selected" });
  await page.getByRole("paragraph").filter({ hasText: en["people.footnote"] }).scrollIntoViewIfNeeded();
  await expect(bar).toBeInViewport();
});

test("screenshot for comparing with the board", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-04T14:52:00"));
  await page.goto("/admin/users");
  await page.getByRole("row").filter({ hasText: "iryna@ministry.example" }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: "test-results/admin-users.png" });
  // As the board: two people ticked, the bar and the groups beside.
  await page.getByRole("row").filter({ hasText: "iryna@ministry.example" }).click();
  await page.goto("/admin/users");
  await page.getByRole("row").filter({ hasText: "iryna@ministry.example" }).getByRole("checkbox").check();
  await page.getByRole("row").filter({ hasNotText: "Taras" }).filter({ hasNotText: "iryna@ministry.example" }).nth(1).getByRole("checkbox").check();
  await page.waitForTimeout(300);
  await page.screenshot({ path: "test-results/screens/next-ui-admin-users.png" });
});

test("the owner connects the directory and brings people in", async ({ page }) => {
  test.skip(!process.env.ORTUS_TEST_LDAP, "needs a test directory (ORTUS_TEST_LDAP)");
  await page.goto("/admin/users");
  await page.getByRole("button", { name: en["people.connectDirectory"] }).click();
  await page.getByLabel(en["people.directoryUrl"]).fill(process.env.ORTUS_TEST_LDAP!);
  await page.getByLabel(en["people.directoryBind"]).fill("cn=admin,dc=ministry,dc=example");
  await page.getByLabel(en["people.directoryPassword"]).fill("adminpass");
  await page.getByLabel(en["people.directoryBase"]).fill("dc=ministry,dc=example");
  await page.getByRole("button", { name: en["people.connect"], exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(en["people.directoryConnected"]);
  await page.getByRole("button", { name: en["people.syncDirectory"] }).click();
  await expect(page.getByRole("status")).toHaveText(en["people.directorySynced"].replace("{created}", "2").replace("{updated}", "0").replace("{groups}", "1"));
  await expect(page.getByRole("row").filter({ hasText: "olena@ministry.example" })).toBeVisible();
});
