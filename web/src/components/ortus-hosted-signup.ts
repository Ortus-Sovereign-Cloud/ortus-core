import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { unsafeSVG } from "lit/directives/unsafe-svg.js";
import { LocalizeController } from "@lit-material/core/localize.js";
import {
  ApiError,
  call,
  hostedAbout,
  hostedChallenge,
  hostedNameFree,
  hostedSignUp,
  hostedVerify,
  type HostedSignUp,
} from "../api.js";
import { t } from "../i18n.js";
import type { MessageKey } from "../locales/en.js";
import { solve } from "../pow.js";
import { MARK, controls } from "../ui.js";

const ERRORS: Record<string, MessageKey> = {
  signup_closed: "hosted.closed",
  challenge_failed: "hosted.challengeFailed",
  bad_email: "signUp.badEmail",
  bad_name: "signUp.badName",
  terms_not_accepted: "signUp.acceptTerms",
  bad_workspace_name: "hosted.badWorkspace",
  bad_mailbox: "hosted.badMailbox",
  name_taken: "hosted.nameTaken",
  too_many_signups: "hosted.tooMany",
  signup_mail_off: "hosted.mailOff",
  signup_mail_failed: "hosted.mailFailed",
  wrong_code: "signUp.wrongCode",
  signup_expired: "hosted.expired",
};

/** The plans beside the form: the website's own pricing texts. */
const PLANS: [MessageKey, MessageKey, MessageKey][] = [
  ["pricing.free", "pricing.freePrice", "pricing.freeText"],
  ["pricing.team", "pricing.teamPrice", "pricing.teamText"],
];

/**
 * The mailbox part of what was typed: an address pasted or filled in by the
 * browser ("olena@example.org") keeps only the part before the @.
 */
function localPart(value: string): string {
  return (value.trim().split("@")[0] ?? "").toLowerCase();
}

/** A mailbox name from a person's name: "Olena Bondar" → "olena". */
function mailboxFrom(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)[0]
      ?.normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, "")
      .slice(0, 40) ?? ""
  );
}

/**
 * The front of hosted Ortus (app.<domain>). At `/`: signing up for a
 * workspace, the form beside the plans: your name and own address, the
 * workspace's name and your mailbox there; a short check that you are a
 * person; then the code sent to your address (or a new one). At
 * `/?find`: "Find your workspace", a mail to the address listing the
 * workspaces it made.
 */
@customElement("ortus-hosted-signup")
export class OrtusHostedSignup extends LitElement {
  static override styles = [
    controls,
    css`
      :host {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 32px;
        min-block-size: 100vh;
        padding: 48px 32px;
        box-sizing: border-box;
        background: var(--ortus-bg);
        color: var(--ortus-text);
      }
      .top {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 10px;
        inline-size: 100%;
        max-inline-size: 1120px;
      }
      .top svg {
        display: block;
        inline-size: 30px;
        block-size: 30px;
      }
      .top strong {
        font-size: 17px;
        font-weight: 600;
      }
      .top a {
        display: inline-flex;
        align-items: center;
        min-block-size: 44px;
        margin-inline-start: auto;
        font-size: 14px;
      }
      .body {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 32px;
        inline-size: 100%;
      }
      .body > .narrow {
        box-sizing: border-box;
      }
      .columns {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        gap: 24px;
        inline-size: 100%;
        max-inline-size: 1120px;
      }
      .card {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-inline-size: 0;
        padding: 32px;
        box-sizing: border-box;
        border-radius: 20px;
        border: 1px solid var(--ortus-line);
        background: var(--ortus-surface);
      }
      .columns > form {
        flex: 999 1 460px;
      }
      .narrow {
        inline-size: 100%;
        max-inline-size: 560px;
      }
      h1 {
        margin: 0;
        font-size: 30px;
        font-weight: 600;
        letter-spacing: -0.02em;
        line-height: 1.2;
      }
      h2 {
        margin: 0;
        font-size: 22px;
        font-weight: 600;
        overflow-wrap: anywhere;
      }
      .lead {
        margin: 8px 0 0;
        color: var(--ortus-text-2);
        font-size: 15px;
        line-height: 1.5;
      }
      .step {
        color: var(--ortus-text-3);
        font-size: 12px;
        font-weight: 600;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }
      input:not([type="checkbox"]) {
        background: var(--ortus-field);
      }
      #code {
        block-size: 56px;
        font-size: 24px;
        font-weight: 600;
        letter-spacing: 0.3em;
      }
      .check {
        display: flex;
        gap: 10px;
        align-items: flex-start;
        margin-block-start: 16px;
        color: var(--ortus-text-2);
        font-size: 14px;
        font-weight: 400;
        line-height: 1.45;
      }
      .check input {
        inline-size: 20px;
        block-size: 20px;
        margin: 0;
        flex: none;
      }
      .with-suffix {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .with-suffix input {
        flex: 1;
        min-inline-size: 0;
      }
      .suffix {
        color: var(--ortus-text-2);
        font-size: 15px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-inline-size: 55%;
      }
      .hint {
        margin: 6px 0 0;
        font-size: 13px;
        color: var(--ortus-text-3);
      }
      .hint.ok {
        color: var(--ortus-teal);
      }
      .submit {
        inline-size: 100%;
        block-size: 48px;
        margin-block-start: 20px;
        border-radius: 12px;
        font-size: 16px;
      }
      a {
        color: var(--ortus-accent);
      }
      .resend {
        min-block-size: 24px;
        padding: 0;
        border: 0;
        background: none;
        color: var(--ortus-accent);
        font: inherit;
        text-decoration: underline;
        cursor: pointer;
      }
      .resend:disabled {
        opacity: 0.6;
        cursor: default;
      }
      .resend:focus-visible {
        outline: 2px solid var(--ortus-accent);
        outline-offset: 2px;
      }
      .status {
        margin: 12px 0 0;
        color: var(--ortus-teal);
        font-size: 14px;
      }
      aside {
        display: flex;
        flex-direction: column;
        gap: 16px;
        flex: 1 1 320px;
        min-inline-size: 0;
      }
      aside .card {
        gap: 8px;
        padding: 24px;
      }
      aside .team {
        border-color: rgba(142, 162, 255, 0.32);
      }
      aside h2 {
        color: var(--ortus-text-3);
        font-size: 13px;
        font-weight: 600;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }
      .price {
        margin: 0;
        font-size: 17px;
        font-weight: 600;
      }
      aside p {
        margin: 0;
        color: var(--ortus-text-2);
        font-size: 14px;
        line-height: 1.5;
      }
      aside .note {
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      @media (max-width: 720px) {
        /* Phones: every control a finger's size. */
        .button,
        select,
        input:not([type="checkbox"]):not([type="radio"]) {
          min-block-size: 44px;
        }
        :host {
          gap: 24px;
          padding: 24px 16px;
        }
        .card {
          padding: 20px;
        }
        h1 {
          font-size: 24px;
        }
      }
    `,
  ];
  private readonly localize = new LocalizeController(this);
  /** "signup" (the front's page) or "find" (its /?find). */
  @property() mode: "signup" | "find" = "signup";
  @state() private domain = "";
  @state() private open = true;
  @state() private ticket = "";
  @state() private email = "";
  @state() private retryName = false;
  @state() private nameState: "unknown" | "free" | "taken" | "invalid" =
    "unknown";
  @state() private error: MessageKey | undefined;
  @state() private busy: "" | "checking" | "sending" | "verifying" = "";
  /** Said after a new code went, or after "Find your workspace". */
  @state() private said: MessageKey | undefined;
  private mailboxTouched = false;
  /** The workspace name as typed: the mailbox's address shows it. */
  @state() private workspaceName = "";
  private nameCheck = 0;
  /** The sign-up as sent: "Send a new code" sends it again. */
  private sent: Omit<HostedSignUp, "challenge" | "nonce"> | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    void hostedAbout()
      .then((about) => {
        this.domain = about.domain;
        this.open = about.signup_open;
      })
      .catch(() => (this.open = false));
  }

  private async checkName(event: Event): Promise<void> {
    const name = (event.target as HTMLInputElement).value.trim().toLowerCase();
    this.workspaceName = name;
    const mine = ++this.nameCheck;
    if (!name) {
      this.nameState = "unknown";
      return;
    }
    const answer = await hostedNameFree(name).catch(() => undefined);
    if (mine !== this.nameCheck || !answer) return;
    this.nameState = !answer.valid
      ? "invalid"
      : answer.available
        ? "free"
        : "taken";
  }

  private suggestMailbox(event: Event): void {
    if (this.mailboxTouched) return;
    const mailbox = this.renderRoot.querySelector<HTMLInputElement>("#mailbox");
    if (mailbox)
      mailbox.value = mailboxFrom((event.target as HTMLInputElement).value);
  }

  /** Typed by the person: no longer suggested; an address keeps its mailbox part. */
  private mailboxInput(event: Event): void {
    this.mailboxTouched = true;
    const input = event.target as HTMLInputElement;
    if (input.value.includes("@")) input.value = localPart(input.value);
  }

  /** The check that one is a person, then the sign-up: a code goes out. */
  private async send(form: Omit<HostedSignUp, "challenge" | "nonce">): Promise<void> {
    this.busy = "checking";
    const challenge = await hostedChallenge();
    const nonce = await solve(challenge.salt, challenge.bits);
    this.busy = "sending";
    this.ticket = await hostedSignUp({
      ...form,
      challenge: challenge.id,
      nonce,
    });
    this.sent = form;
    this.email = form.email;
    this.retryName = false;
  }

  private failed(error: unknown): void {
    const code = error instanceof ApiError ? error.code : "";
    // Taken while the code was on its way: the code stays good.
    if (this.ticket && code === "name_taken") this.retryName = true;
    if (code === "signup_expired") this.ticket = "";
    this.error = ERRORS[code] ?? "signUp.failed";
  }

  private async submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const form = new FormData(event.target as HTMLFormElement);
    const value = (name: string) => String(form.get(name) ?? "").trim();
    this.error = undefined;
    this.said = undefined;
    try {
      await this.send({
        email: value("email"),
        name: value("name"),
        workspace: value("workspace").toLowerCase(),
        mailbox: localPart(value("mailbox")),
        language: this.localize.lang,
        accept_terms: form.get("terms") === "on",
      });
      await this.updateComplete;
      this.renderRoot.querySelector<HTMLInputElement>("#code")?.focus();
    } catch (error) {
      this.failed(error);
    } finally {
      this.busy = "";
    }
  }

  /** The same sign-up again: a new code (the last one stops working). */
  private async resend(): Promise<void> {
    if (!this.sent) return;
    this.error = undefined;
    this.said = undefined;
    try {
      await this.send(this.sent);
      this.said = "hosted.resent";
    } catch (error) {
      this.failed(error);
    } finally {
      this.busy = "";
    }
  }

  private async verify(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const form = new FormData(event.target as HTMLFormElement);
    const value = (name: string) => String(form.get(name) ?? "").trim();
    this.error = undefined;
    this.said = undefined;
    this.busy = "verifying";
    try {
      const made = await hostedVerify(
        this.ticket,
        value("code"),
        this.retryName ? value("retry-workspace").toLowerCase() : undefined,
      );
      location.assign(made.url);
    } catch (error) {
      this.failed(error);
    } finally {
      this.busy = "";
    }
  }

  /** "Find your workspace": the same answer whether there are any. */
  private async find(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const email = String(
      new FormData(event.target as HTMLFormElement).get("email") ?? "",
    ).trim();
    this.error = undefined;
    this.said = undefined;
    this.busy = "sending";
    try {
      await call("POST", "/hosted/find", {
        email,
        language: this.localize.lang,
      });
      this.said = "hosted.findSent";
    } catch (error) {
      const code = error instanceof ApiError ? error.code : "";
      this.error =
        code === "too_many_signups"
          ? "hosted.findTooMany"
          : (ERRORS[code] ?? "signUp.failed");
    } finally {
      this.busy = "";
    }
  }

  private nameHint(id: string) {
    const key: MessageKey | undefined =
      this.nameState === "free"
        ? "hosted.nameFree"
        : this.nameState === "taken"
          ? "hosted.nameTaken"
          : this.nameState === "invalid"
            ? "hosted.badWorkspace"
            : undefined;
    return html`<p
      id=${id}
      class="hint ${this.nameState === "free" ? "ok" : ""}"
      aria-live="polite"
    >
      ${t(this.localize, key ?? "hosted.workspaceHint")}
    </p>`;
  }

  private workspaceField(id: string) {
    return html`<label for=${id}>${t(this.localize, "hosted.workspace")}</label>
      <div class="with-suffix">
        <input
          id=${id}
          name=${id}
          required
          minlength="3"
          maxlength="30"
          pattern="[a-z0-9](?:[a-z0-9-]*[a-z0-9])?"
          autocapitalize="none"
          spellcheck="false"
          aria-describedby=${`${id}-hint`}
          @input=${this.checkName}
        />
        <span class="suffix" aria-hidden="true">.${this.domain}</span>
      </div>
      ${this.nameHint(`${id}-hint`)}`;
  }

  private topBar() {
    return html`<div class="top">
      ${unsafeSVG(MARK)}
      <strong>Ortus</strong>
      ${this.mode === "find"
        ? html`<a href="/">${t(this.localize, "hosted.newWorkspace")}</a>`
        : html`<a href="/?find">${t(this.localize, "hosted.haveWorkspace")}</a>`}
    </div>`;
  }

  private plans() {
    return html`<aside aria-label=${t(this.localize, "hosted.plans")}>
      ${PLANS.map(
        ([name, price, text], i) => html`<section
          class="card ${i ? "team" : ""}"
          aria-labelledby=${`plan-${i}`}
        >
          <h2 id=${`plan-${i}`}>${t(this.localize, name)}</h2>
          <p class="price">${t(this.localize, price)}</p>
          <p>${t(this.localize, text)}</p>
        </section>`,
      )}
      <p class="note">${t(this.localize, "pricing.storage")}</p>
    </aside>`;
  }

  private findPage() {
    return html`${this.topBar()}
      <main class="card narrow">
        <h1>${t(this.localize, "hosted.findTitle")}</h1>
        <p class="lead">${t(this.localize, "hosted.findLead")}</p>
        <form @submit=${this.find}>
          <label for="find-email">${t(this.localize, "hosted.findEmail")}</label>
          <input
            id="find-email"
            name="email"
            type="email"
            autocomplete="email"
            required
          />
          ${this.error ? html`<p class="error" role="alert">${t(this.localize, this.error)}</p>` : nothing}
          ${this.said ? html`<p class="status" role="status">${t(this.localize, this.said)}</p>` : nothing}
          <button class="button primary submit" ?disabled=${this.busy !== ""}>
            ${t(this.localize, "hosted.findSubmit")}
          </button>
        </form>
      </main>`;
  }

  private codeCard() {
    return html`<section class="card narrow">
      <span class="step">${t(this.localize, "hosted.nextStep")}</span>
      <h2 id="code-title">
        ${t(this.localize, "hosted.codeTitle", { email: this.email })}
      </h2>
      <form @submit=${this.verify}>
        <label for="code">${t(this.localize, "signUp.code")}</label>
        <input
          id="code"
          name="code"
          inputmode="numeric"
          autocomplete="one-time-code"
          required
        />
        <p class="hint">
          ${t(this.localize, "hosted.spamFolder")}
          <button
            type="button"
            class="resend"
            ?disabled=${this.busy !== ""}
            @click=${this.resend}
          >
            ${t(this.localize, "hosted.resend")}
          </button>
        </p>
        ${this.retryName ? this.workspaceField("retry-workspace") : nothing}
        ${this.said ? html`<p class="status" role="status">${t(this.localize, this.said)}</p>` : nothing}
        <button class="button primary submit" ?disabled=${this.busy !== ""}>
          ${t(this.localize, "hosted.create")}
        </button>
      </form>
    </section>`;
  }

  override render() {
    if (this.mode === "find") return this.findPage();
    if (!this.open) {
      return html`${this.topBar()}
        <main class="card narrow">
          <h1>${t(this.localize, "hosted.title")}</h1>
          <p class="lead" role="status">${t(this.localize, "hosted.closed")}</p>
        </main>`;
    }
    const status =
      this.busy === "checking"
        ? t(this.localize, "hosted.checking")
        : this.busy === "sending"
          ? t(this.localize, "hosted.sending")
          : "";
    return html`
      ${this.topBar()}
      <main class="body">
      <div class="columns">
        <form class="card" @submit=${this.submit}>
          <h1>${t(this.localize, "hosted.title")}</h1>
          <p class="lead">${t(this.localize, "hosted.lead")}</p>
          <label for="name">${t(this.localize, "signUp.name")}</label>
          <input
            id="name"
            name="name"
            autocomplete="name"
            required
            maxlength="100"
            @input=${this.suggestMailbox}
          />
          <label for="email">${t(this.localize, "hosted.email")}</label>
          <input id="email" name="email" type="email" autocomplete="email" required />
          ${this.workspaceField("workspace")}
          <label for="mailbox">${t(this.localize, "hosted.mailbox")}</label>
          <div class="with-suffix">
            <input
              id="mailbox"
              name="mailbox"
              required
              maxlength="40"
              autocomplete="off"
              autocapitalize="none"
              spellcheck="false"
              data-1p-ignore
              data-lpignore="true"
              @input=${this.mailboxInput}
            />
            <span class="suffix" aria-hidden="true"
              >@${this.workspaceName || "…"}.${this.domain}</span
            >
          </div>
          <label class="check"
            ><input type="checkbox" name="terms" required />
            <span
              >${t(this.localize, "signUp.terms")}
              <a href="/terms" target="_blank">${t(this.localize, "hosted.termsLink")}</a>
              ${t(this.localize, "hosted.privacyJoin")}
              <a href="/privacy" target="_blank">${t(this.localize, "hosted.privacyLink")}</a></span
            ></label
          >
          ${this.error && !this.ticket ? html`<p class="error" role="alert">${t(this.localize, this.error)}</p>` : nothing}
          ${status && !this.ticket ? html`<p class="hint" role="status">${status}</p>` : nothing}
          <button class="button primary submit" ?disabled=${this.busy !== ""}>
            ${t(this.localize, "signUp.submit")}
          </button>
        </form>
        ${this.plans()}
      </div>
      ${this.ticket ? this.codeCard() : nothing}
      ${this.ticket && this.error ? html`<p class="error narrow" role="alert">${t(this.localize, this.error)}</p>` : nothing}
      ${this.ticket && status ? html`<p class="hint narrow" role="status">${status}</p>` : nothing}
      </main>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ortus-hosted-signup": OrtusHostedSignup;
  }
}
