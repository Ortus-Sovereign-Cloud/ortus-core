import { LitElement, css, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { unsafeSVG } from "lit/directives/unsafe-svg.js";
import { LocalizeController } from "@lit-material/core/localize.js";
import { ApiError, homeFor, signInProviders, site, type Provider, signInWithCode, signInWithPassword, signInWithRecoveryCode, type Me } from "../api.js";
import { t } from "../i18n.js";
import { safeReturn } from "../safe-return.js";
import type { MessageKey } from "../locales/en.js";
import { passkeysAvailable, signInWithPasskey } from "../passkeys.js";
import { MARK, controls } from "../ui.js";

type Step = "password" | "code" | "recovery";

const ERRORS: Record<string, MessageKey> = {
  wrong_credentials: "signIn.wrong",
  too_many_requests: "signIn.tooMany",
  second_factor_required: "signIn.needsSecond",
  ticket_expired: "signIn.expired",
  passkey_refused: "signIn.passkeyRefused",
};

const EXTERNAL: Record<string, MessageKey> = {
  unreachable: "signIn.externalUnreachable",
  no_account: "signIn.externalNoAccount",
  seats_full: "signIn.externalSeatsFull",
  refused: "signIn.externalRefused",
  expired: "signIn.expired",
  cancelled: "signIn.externalCancelled",
};

/**
 * Signing in, titled with the organisation and its address: this
 * computer's passkey (the browser offers a phone nearby too), or the
 * address and password, then the one-time code; or a recovery code.
 */
@customElement("ortus-sign-in")
export class OrtusSignIn extends LitElement {
  static override styles = [
    controls,
    css`
      :host {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 24px;
        min-block-size: 100vh;
        padding: 64px 16px;
        box-sizing: border-box;
        background: var(--ortus-bg);
        color: var(--ortus-text);
      }
      header {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 10px;
        text-align: center;
      }
      .mark svg {
        display: block;
        inline-size: 44px;
        block-size: 44px;
      }
      h1 {
        margin: 0;
        font-size: 28px;
        font-weight: 600;
        letter-spacing: -0.02em;
        overflow-wrap: anywhere;
      }
      .address {
        color: var(--ortus-text-3);
        font-size: 14px;
        overflow-wrap: anywhere;
      }
      .tiles {
        display: flex;
        flex-wrap: wrap;
        gap: 16px;
        inline-size: 100%;
        max-inline-size: 760px;
      }
      .tile {
        display: flex;
        flex-direction: column;
        gap: 14px;
        flex: 1 1 300px;
        min-inline-size: 0;
        padding: 28px;
        box-sizing: border-box;
        border-radius: 20px;
        border: 1px solid var(--ortus-line);
        background: var(--ortus-surface);
      }
      .tile h2 {
        margin: 0;
        font-size: 17px;
        font-weight: 600;
      }
      .tile p {
        margin: 0;
        color: var(--ortus-text-2);
        font-size: 14px;
        line-height: 1.5;
      }
      .tile .go {
        margin-block-start: auto;
        block-size: 52px;
        border-radius: 12px;
        font-size: 16px;
      }
      .tile form label:first-child {
        margin-block-start: 0;
      }
      .tile form .button {
        inline-size: 100%;
        block-size: 44px;
        margin-block-start: 16px;
      }
      .tile .error {
        margin: 0;
      }
      .more {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
        inline-size: 100%;
        max-inline-size: 760px;
      }
      .providers {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 8px;
        inline-size: 100%;
      }
      .providers .button {
        block-size: 44px;
      }
      .error.top {
        inline-size: 100%;
        max-inline-size: 760px;
        box-sizing: border-box;
        margin: 0;
      }
      .link {
        display: inline-flex;
        align-items: center;
        min-block-size: 44px;
        padding: 0 4px;
        border: 0;
        background: none;
        color: var(--ortus-accent);
        font: inherit;
        font-size: 14px;
        text-decoration: none;
        cursor: pointer;
      }
      .link:focus-visible {
        outline: 2px solid var(--ortus-accent);
        outline-offset: 2px;
      }
      @media (max-width: 720px) {
        /* Phones: every control a finger's size. */
        .button,
        select,
        input:not([type="checkbox"]):not([type="radio"]) {
          min-block-size: 44px;
        }
        :host {
          padding: 32px 16px;
        }
        .tile {
          padding: 20px;
        }
      }
    `,
  ];
  private readonly localize = new LocalizeController(this);
  @state() private step: Step = "password";
  /** Off when the owner allows passkeys only. */
  @state() private passwordAllowed = true;
  @state() private error: MessageKey | undefined;
  @state() private busy = false;
  @state() private signupOpen = false;
  @state() private providers: Provider[] = [];
  /** The organisation's name, for the title. */
  @state() private organisation = "";
  /** A workspace of hosted Ortus: "Find your workspace" is on its front. */
  @state() private hosted = false;
  private ticket = "";

  override connectedCallback(): void {
    super.connectedCallback();
    void site()
      .then((s) => {
        this.signupOpen = s.signup_open;
        this.organisation = s.name ?? "";
        this.hosted = s.hosted ?? false;
      })
      .catch(() => undefined);
    void signInProviders()
      .then((p) => {
        this.providers = p.providers;
        this.passwordAllowed = p.password;
      })
      .catch(() => undefined);
    // Back from an outside provider that did not let the person in.
    const external = new URLSearchParams(location.search).get("external");
    if (external) this.error = EXTERNAL[external] ?? "signIn.failed";
  }

  private go(me: Me): void {
    // Back to where sign-in was asked for (an application signing in with
    // Ortus), but only to a path on this site.
    const back = new URLSearchParams(location.search).get("return");
    location.assign(back && safeReturn(back) ? back : homeFor(me));
  }

  private async submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const form = new FormData(event.target as HTMLFormElement);
    const value = (name: string) => String(form.get(name) ?? "");
    this.busy = true;
    this.error = undefined;
    try {
      if (this.step === "password") {
        const next = await signInWithPassword(value("email"), value("password"));
        this.ticket = next.ticket;
        this.step = "code";
      } else if (this.step === "code") {
        this.go(await signInWithCode(this.ticket, value("code")));
      } else {
        this.go(await signInWithRecoveryCode(value("email"), value("code")));
      }
    } catch (error) {
      const code = error instanceof ApiError ? error.code : "";
      this.error = ERRORS[code] ?? "signIn.failed";
      if (code === "ticket_expired" || (this.step === "code" && code === "wrong_credentials")) {
        this.step = "password";
      }
    } finally {
      this.busy = false;
    }
  }

  private async passkey(): Promise<void> {
    this.busy = true;
    this.error = undefined;
    try {
      this.go(await signInWithPasskey<Me>());
    } catch (error) {
      const code = error instanceof ApiError ? error.code : "";
      // Closing the browser's dialog is not an error to show.
      this.error = code ? (ERRORS[code] ?? "signIn.failed") : undefined;
    } finally {
      this.busy = false;
    }
  }

  private show(step: Step): void {
    this.step = step;
    this.error = undefined;
  }

  private fields() {
    switch (this.step) {
      case "password":
        return html`
          <label for="email">${t(this.localize, "signIn.email")}</label>
          <input id="email" name="email" type="email" autocomplete="username" required />
          <label for="password">${t(this.localize, "signIn.password")}</label>
          <input id="password" name="password" type="password" autocomplete="current-password" required />
        `;
      case "code":
        return html`
          <label for="code">${t(this.localize, "signIn.code")}</label>
          <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" required autofocus />
        `;
      case "recovery":
        return html`
          <label for="email">${t(this.localize, "signIn.email")}</label>
          <input id="email" name="email" type="email" autocomplete="username" required />
          <label for="code">${t(this.localize, "signIn.recoveryCode")}</label>
          <input id="code" name="code" autocomplete="off" required />
        `;
    }
  }

  /** The hosted front's "Find your workspace": app.<domain>/?find. */
  private findHref(): string {
    const domain = location.host.slice(location.host.indexOf(".") + 1);
    return `${location.protocol}//app.${domain}/?find`;
  }

  /** The password, its code, or a recovery code: the second tile. */
  private formTile() {
    const step = this.step;
    const heading: MessageKey = step === "recovery" ? "signIn.recoveryCode" : "signIn.passwordTile";
    const lead: MessageKey = step === "code" ? "signIn.codeLead" : step === "recovery" ? "signIn.recoveryLead" : "signIn.lead";
    return html`<section class="tile">
      <h2 id="form-title">${t(this.localize, heading)}</h2>
      <p>${t(this.localize, lead)}</p>
      <form @submit=${this.submit}>
        ${this.fields()}
        <button class="button ${step === "password" && passkeysAvailable() ? "" : "primary"}" ?disabled=${this.busy}>
          ${t(this.localize, step === "code" ? "signIn.confirm" : "signIn.submit")}
        </button>
      </form>
    </section>`;
  }

  override render() {
    const passkey = this.step === "password" && passkeysAvailable();
    const form = this.step !== "password" || this.passwordAllowed;
    return html`
      <header>
        <span class="mark">${unsafeSVG(MARK)}</span>
        <h1>${this.organisation ? t(this.localize, "signIn.titleTo", { name: this.organisation }) : t(this.localize, "signIn.title")}</h1>
        <span class="address">${location.host}</span>
      </header>
      ${this.error ? html`<p class="error top" role="alert">${t(this.localize, this.error)}</p>` : nothing}
      <main class="tiles">
        ${passkey
          ? html`<section class="tile">
              <h2 id="passkey-title">${t(this.localize, "signIn.thisComputer")}</h2>
              <p>${t(this.localize, "signIn.passkeyLead")}</p>
              <button class="button primary go" ?disabled=${this.busy} @click=${this.passkey}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4"></circle><path d="m11 12 9-9M17 6l3 3M15 8l2 2"></path></svg>
                ${t(this.localize, "signIn.withPasskey")}
              </button>
            </section>`
          : nothing}
        ${form ? this.formTile() : nothing}
      </main>
      <div class="more">
        ${this.step === "password" && this.providers.length
          ? html`<div class="providers">
              ${this.providers.map((p) => {
                const back = new URLSearchParams(location.search).get("return");
                const href = back ? `${p.start}?return=${encodeURIComponent(back)}` : p.start;
                return html`<a class="button" href=${href}>${t(this.localize, "signIn.withProvider", { name: p.name })}</a>`;
              })}
            </div>`
          : nothing}
        ${this.step === "recovery" || this.step === "code"
          ? html`<button class="link" @click=${() => this.show("password")}>${t(this.localize, this.passwordAllowed ? "signIn.withPassword" : "signIn.back")}</button>`
          : html`<button class="link" @click=${() => this.show("recovery")}>${t(this.localize, "signIn.withRecovery")}</button>`}
        ${this.signupOpen ? html`<a class="link" href="/sign-up">${t(this.localize, "signIn.createAccount")}</a>` : nothing}
        ${this.hosted ? html`<a class="link" href=${this.findHref()}>${t(this.localize, "signIn.findWorkspace")}</a>` : nothing}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ortus-sign-in": OrtusSignIn;
  }
}
