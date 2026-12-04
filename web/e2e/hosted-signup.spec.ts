// Hosted Ortus: someone signs up for a workspace at app.<domain>, gets a
// code at their own address (read from Mailpit, a test mail server),
// and lands in their new workspace, signed in as its owner.
import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import en from "../src/locales/en.js";
import { hostedPort } from "../playwright.config.js";
import { axe } from "./axe.js";

const MAILPIT = process.env.ORTUS_TEST_MAILPIT;
const FRONT = `http://app.localhost:${hostedPort}/`;

async function code(email: string): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const found = (await (
      await fetch(
        `${MAILPIT}/api/v1/search?query=to:${encodeURIComponent(email)}`,
      )
    ).json()) as { messages: { ID: string }[] };
    const id = found.messages[0]?.ID;
    if (id) {
      const message = (await (
        await fetch(`${MAILPIT}/api/v1/message/${id}`)
      ).json()) as { Text: string };
      const match = /\b(\d{6})\b/.exec(message.Text);
      if (match) return match[1]!;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`no code for ${email}`);
}

test.use({ storageState: { cookies: [], origins: [] } });

test("the sign-up page passes the accessibility checks", async ({
  browser,
}) => {
  // axe is injected as a script: only this check lifts the page's policy.
  const page = await (
    await browser.newContext({
      storageState: { cookies: [], origins: [] },
      bypassCSP: true,
    })
  ).newPage();
  await page.goto(FRONT);
  await expect(
    page.getByRole("heading", { name: en["hosted.title"] }),
  ).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.context().close();
});

test("someone signs up for a workspace and lands in it as its owner", async ({
  page,
}) => {
  test.skip(
    !process.env.ORTUS_TEST_SMTP,
    "needs a test mail server (ORTUS_TEST_SMTP, ORTUS_TEST_MAILPIT)",
  );
  const tag = Math.random().toString(36).slice(2, 8);
  const email = `olena-${tag}@outside.example`;
  const workspace = `flood-${tag}`;
  await page.goto(FRONT);
  await page.getByLabel(en["signUp.name"]).fill("Olena Bondar");
  await page.getByLabel(en["hosted.email"]).fill(email);
  await page.getByLabel(en["hosted.workspace"]).fill(workspace);
  await expect(page.getByText(en["hosted.nameFree"])).toBeVisible();
  // The mailbox follows the name until it is typed in.
  await expect(page.getByLabel(en["hosted.mailbox"])).toHaveValue("olena");
  // Its address shows the workspace; an address pasted (or filled in by the
  // browser) keeps only its mailbox part.
  await expect(page.getByText(`@${workspace}.`)).toBeVisible();
  await page.getByLabel(en["hosted.mailbox"]).fill(email);
  await expect(page.getByLabel(en["hosted.mailbox"])).toHaveValue(`olena-${tag}`);
  await page.getByLabel(en["hosted.mailbox"]).fill("olena");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: en["signUp.submit"] }).click();

  await expect(page.getByLabel(en["signUp.code"])).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText(en["hosted.spamFolder"])).toBeVisible();
  await page.getByLabel(en["signUp.code"]).fill(await code(email));
  await page.getByRole("button", { name: en["hosted.create"] }).click();

  // The one-time link: the new workspace's own address, then a yes.
  await expect(page).toHaveURL(
    new RegExp(`^http://${workspace}\\.localhost:${hostedPort}/session/web`),
  );
  await page.getByRole("button", { name: en["webTicket.continue"] }).click();
  await expect(
    page.getByRole("navigation", { name: en["shell.apps"] }),
  ).toBeVisible();
  const me = (await (
    await page.request.get(
      `http://${workspace}.localhost:${hostedPort}/api/v1/me`,
    )
  ).json()) as { email: string; role: string };
  expect(me).toMatchObject({
    email: `olena@${workspace}.localhost`,
    role: "owner",
  });

  // Its owner can leave, and delete the whole workspace (hosted only).
  await page.goto(`http://${workspace}.localhost:${hostedPort}/settings`);
  await expect(
    page.getByRole("heading", { name: en["leave.title"] }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: en["leave.workspaceTitle"] }),
  ).toBeVisible();
});

test("the operators' own workspace has the owner console", async ({
  browser,
}) => {
  // axe below: this context lifts the page's script policy.
  const page = await (
    await browser.newContext({
      storageState: { cookies: [], origins: [] },
      bypassCSP: true,
    })
  ).newPage();
  // Sign-up refuses the console's name: only the operators make it.
  const asked = await page.request.get(`${FRONT}api/v1/hosted/names/ops`);
  expect((await asked.json()).available).toBe(false);
  const made = execFileSync(
    process.env.ORTUS_E2E_BINARY ?? "../target/debug/ortus-core",
    ["hosted-create", "ops"],
    {
      env: {
        ...process.env,
        ORTUS_DATA_DIR: "test-results/hosted",
        ORTUS_HOSTED_DOMAIN: `localhost:${hostedPort}`,
        ORTUS_HOSTED_SCHEME: "http",
        ORTUS_HOSTED_CONSOLE: "ops",
      },
      encoding: "utf8",
    },
  );
  const link = /(http:\/\/\S+\/setup#\S+)/.exec(made)?.[1];
  expect(link, made).toBeTruthy();
  await page.goto(link!);
  await page.getByLabel("Your name").fill("Bohdan");
  await page.getByLabel("Work email").fill("bohdan@ops.example");
  await page.getByRole("button", { name: "Create the owner" }).click();
  await expect(
    page.getByRole("navigation", { name: en["shell.apps"] }),
  ).toBeVisible();

  // Plan and billing: Free, buying not open here (no Stripe).
  await page.goto(`http://ops.localhost:${hostedPort}/admin/billing`);
  await expect(
    page.getByRole("heading", { name: en["billing.title"] }),
  ).toBeVisible();
  await expect(page.getByText(en["billing.off"])).toBeVisible();
  expect(await axe(page)).toEqual([]);

  await page.goto(`http://ops.localhost:${hostedPort}/admin/workspaces`);
  await expect(
    page.getByRole("heading", { name: en["console.title"] }),
  ).toBeVisible();
  await expect(page.getByRole("rowheader", { name: /^ops/ })).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.context().close();
});
