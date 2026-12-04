// Admin › Plan and billing of a hosted workspace, as its owner. The e2e
// servers have no Stripe, so the billing API is answered here: a Team
// workspace on a yearly plan, its prices and invoices.
import { expect, test, type Page } from "@playwright/test";
import en from "../src/locales/en.js";
import { axe } from "./axe.js";
import { smallTargets } from "./targets.js";

const BILLING = {
  plan: "team",
  unlimited: false,
  seats: 15,
  seats_used: 14,
  seats_bought: 15,
  storage_bytes: 300 * 1024 ** 3,
  stored_bytes: 38 * 1024 ** 3,
  status: "active" as string | null,
  interval: "year" as string | null,
  period_end: Date.UTC(2027, 11, 2, 12) as number | null,
  cancel_at: null as number | null,
  storage_blocks: 0,
  can_buy: true,
};

const PRICES = {
  team_month: { amount: 600, currency: "eur", tax: "exclusive" },
  team_year: { amount: 6000, currency: "eur", tax: "exclusive" },
  storage_month: { amount: 500, currency: "eur", tax: "exclusive" },
};

const INVOICES = {
  invoices: [
    {
      at: Date.UTC(2026, 11, 2, 12),
      for: "15 × Ortus Team (yearly)",
      amount: 110700,
      currency: "eur",
      status: "paid",
      pdf: "https://pay.stripe.test/i/1.pdf",
    },
    {
      at: Date.UTC(2026, 8, 14, 12),
      for: "2 seats added",
      amount: 3280,
      currency: "eur",
      status: "paid",
      pdf: "https://pay.stripe.test/i/2.pdf",
    },
  ],
};

/** A hosted workspace with Stripe, answered here; what was posted is kept. */
async function hosted(
  page: Page,
  billing = BILLING,
  answers: Record<string, { status: number; json: unknown }> = {},
): Promise<{ path: string; body: unknown }[]> {
  const posted: { path: string; body: unknown }[] = [];
  await page.route("**/api/v1/site", async (route) =>
    route.fulfill({
      json: { ...(await (await route.fetch()).json()), hosted: true },
    }),
  );
  await page.route("**/api/v1/workspace/billing**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/v1/workspace/billing", "");
    if (route.request().method() === "POST") {
      posted.push({ path, body: route.request().postDataJSON() });
      const answer = answers[path];
      if (answer) return route.fulfill({ status: answer.status, json: answer.json });
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/prices") return route.fulfill({ json: PRICES });
    if (path === "/invoices") return route.fulfill({ json: INVOICES });
    return route.fulfill({ json: billing });
  });
  return posted;
}

test("the owner sees the plan, changes seats and storage, and finds the invoices", async ({
  page,
}) => {
  const posted = await hosted(page);
  await page.goto("/admin/billing");
  await expect(
    page.getByRole("heading", { level: 1, name: en["billing.title"] }),
  ).toBeVisible();
  // The plan with its price per seat from Stripe, VAT on top, and its renewal.
  await expect(
    page.getByRole("heading", { name: en["billing.planTeamYear"] }),
  ).toBeVisible();
  await expect(page.getByText("€60 a seat a year, plus VAT · renews")).toBeVisible();
  await expect(
    page.getByRole("button", { name: en["billing.manage"] }),
  ).toBeVisible();

  // Seats: a meter, steppers, and what a change means before saving.
  const seats = page.getByRole("region", { name: en["console.seats"] });
  await expect(seats).toContainText("14 of 15 used");
  await expect(seats.getByRole("progressbar", { name: en["billing.seatsMeter"] })).toBeVisible();
  const more = seats.getByRole("button", { name: en["billing.seatMore"] });
  const fewer = seats.getByRole("button", { name: en["billing.seatFewer"] });
  await more.click();
  await more.click();
  await expect(seats.getByRole("spinbutton")).toHaveValue("17");
  await expect(seats).toContainText(
    "2 more seats: €120 a year, invoiced now for the rest of the period.",
  );
  await fewer.click();
  await fewer.click();
  await fewer.click();
  await expect(seats).toContainText(
    "1 seat fewer from the next renewal; until then nothing changes.",
  );
  // Not below the seats in use.
  await expect(fewer).toBeDisabled();
  await more.click();
  await more.click();
  await seats.getByRole("button", { name: en["billing.saveSeats"] }).click();
  await expect(seats.getByRole("status")).toHaveText(en["billing.seatsSaved"]);
  expect(posted).toContainEqual({ path: "/seats", body: { seats: 16 } });

  // Storage: used of total, blocks of 50 GB at Stripe's price.
  const storage = page.getByRole("region", { name: en["console.storage"] });
  await expect(storage).toContainText("38 GB of 300 GB");
  await expect(storage).toContainText(
    "20 GB a seat included. Extra: blocks of 50 GB, €5 a month each.",
  );
  await storage.getByRole("button", { name: en["billing.blockMore"] }).click();
  await expect(storage).toContainText(
    "1 more block: €5 a month, invoiced now for the rest of the period.",
  );
  await storage.getByRole("button", { name: en["billing.saveStorage"] }).click();
  await expect(storage.getByRole("status")).toHaveText(en["billing.storageSaved"]);
  expect(posted).toContainEqual({ path: "/storage", body: { blocks: 1 } });

  // The invoices, each with its PDF.
  const invoices = page.getByRole("region", { name: en["billing.invoices"] });
  const first = invoices.getByRole("row").filter({ hasText: "15 × Ortus Team (yearly)" });
  await expect(first).toContainText("€1,107");
  await expect(first).toContainText(en["billing.status.paid"]);
  await expect(first.getByRole("link")).toHaveAttribute(
    "href",
    "https://pay.stripe.test/i/1.pdf",
  );
  await expect(page.getByText(en["billing.keeps"])).toBeVisible();
});

test("a declined card says so, and a plan that ends says when", async ({
  page,
}) => {
  await hosted(
    page,
    { ...BILLING, cancel_at: Date.UTC(2027, 11, 2, 12) },
    {
      "/seats": {
        status: 402,
        json: {
          error: {
            code: "payment_declined",
            message: "declined",
            request_id: "",
          },
        },
      },
    },
  );
  await page.goto("/admin/billing");
  await expect(page.getByText(/€60 a seat a year, plus VAT · Ends/)).toBeVisible();
  await expect(page.getByText(en["billing.endsNote"])).toBeVisible();
  const seats = page.getByRole("region", { name: en["console.seats"] });
  await seats.getByRole("button", { name: en["billing.seatMore"] }).click();
  await seats.getByRole("button", { name: en["billing.saveSeats"] }).click();
  await expect(page.getByRole("alert")).toHaveText(en["billing.declined"]);
});

test("a failed payment is said at the top", async ({ page }) => {
  await hosted(page, { ...BILLING, status: "past_due" });
  await page.goto("/admin/billing");
  await expect(page.getByRole("alert")).toHaveText(en["billing.pastDue"]);
});

test("a Free workspace can buy Team at checkout", async ({ page }) => {
  const posted = await hosted(
    page,
    {
      ...BILLING,
      plan: "free",
      seats: 5,
      seats_used: 3,
      seats_bought: 0,
      status: null,
      interval: null,
      period_end: null,
      storage_bytes: 5 * 1024 ** 3,
      stored_bytes: 1024 ** 3,
    },
    {
      "/checkout": {
        status: 200,
        json: { url: "/admin/billing?bought" },
      },
    },
  );
  await page.goto("/admin/billing");
  await expect(
    page.getByRole("heading", { name: en["console.free"] }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: en["console.seats"] })).toContainText("3 of 5 used");
  await page.getByLabel(en["billing.monthly"]).check();
  await page.getByRole("button", { name: en["billing.checkout"] }).click();
  await expect(page).toHaveURL(/bought/);
  expect(posted).toContainEqual({
    path: "/checkout",
    body: { interval: "month", seats: 3, storage_blocks: 0 },
  });
});

test("the billing page passes axe and fits a phone", async ({ browser }) => {
  const context = await browser.newContext({
    storageState: "test-results/owner.json",
    bypassCSP: true,
  });
  const page = await context.newPage();
  await hosted(page);
  await page.goto("/admin/billing");
  await expect(
    page.getByRole("region", { name: en["billing.invoices"] }),
  ).toBeVisible();
  expect(await axe(page)).toEqual([]);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForTimeout(200);
    const over = await page.evaluate(() => {
      const main = document
        .querySelector("ortus-root")
        ?.shadowRoot?.querySelector("ortus-shell")
        ?.shadowRoot?.querySelector("main");
      return {
        doc: document.documentElement.scrollWidth,
        main: main ? main.scrollWidth - main.clientWidth : 0,
      };
    });
    expect(over.doc).toBeLessThanOrEqual(width);
    expect(over.main).toBeLessThanOrEqual(0);
    expect(await smallTargets(page, "ortus-admin-billing")).toEqual([]);
  }
  await context.close();
});

test("screenshot for comparing with the board", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-04T14:52:00"));
  await hosted(page);
  await page.goto("/admin/billing");
  const seats = page.getByRole("region", { name: en["console.seats"] });
  await seats.getByRole("button", { name: en["billing.seatMore"] }).click();
  await seats.getByRole("button", { name: en["billing.seatMore"] }).click();
  await expect(
    page.getByRole("region", { name: en["billing.invoices"] }),
  ).toBeVisible();
  await page.screenshot({
    path: "test-results/screens/next-ui-admin-billing.png",
  });
});
