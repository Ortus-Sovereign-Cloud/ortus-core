import { LitElement, css, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { unsafeSVG } from "lit/directives/unsafe-svg.js";
import { LocalizeController } from "@lit-material/core/localize.js";
import {
  ApiError,
  hostedAbout,
  hostedChallenge,
  hostedNameFree,
  hostedSignUp,
  hostedVerify,
} from "../api.js";
import { t } from "../i18n.js";
import type { MessageKey } from "../locales/en.js";
import { solve } from "../pow.js";
import { MARK, controls, page } from "../ui.js";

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
 * Signing up for a workspace of hosted Ortus (at app.<domain>): your name
 * and own address, the workspace's name and your mailbox there; a short
 * check that you are a person; then the code sent to your address.
 */
@customElement("ortus-hosted-signup")
export class OrtusHostedSignup extends LitElement {
  static override styles = [
    page,
    controls,
    css`
      .check {
        display: flex;
        gap: 10px;
        align-items: flex-start;
        margin-block-start: 16px;
        color: var(--ortus-text-2);
        font-size: 14px;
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
        gap: 6px;
      }
      .with-suffix input {
        flex: 1;
        min-inline-size: 0;
      }
      .suffix {
        color: var(--ortus-text-2);
        font-size: 14px;
        white-space: nowrap;
      }
      .hint {
        margin: 6px 0 0;
        font-size: 14px;
        color: var(--ortus-text-2);
      }
      .hint.ok {
        color: var(--ortus-accent);
      }
      a {
        color: var(--ortus-accent);
      }
    `,
  ];
  private readonly localize = new LocalizeController(this);
  @state() private domain = "";
  @state() private open = true;
  @state() private ticket = "";
  @state() private email = "";
  @state() private retryName = false;
  @state() private nameState: "unknown" | "free" | "taken" | "invalid" =
    "unknown";
  @state() private error: MessageKey | undefined;
  @state() private busy: "" | "checking" | "sending" | "verifying" = "";
  private mailboxTouched = false;
  /** The workspace name as typed: the mailbox's address shows it. */
  @state() private workspaceName = "";
  private nameCheck = 0;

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

  private async submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const form = new FormData(event.target as HTMLFormElement);
    const value = (name: string) => String(form.get(name) ?? "").trim();
    this.error = undefined;
    try {
      if (!this.ticket) {
        this.busy = "checking";
        const challenge = await hostedChallenge();
        const nonce = await solve(challenge.salt, challenge.bits);
        this.busy = "sending";
        this.email = value("email");
        this.ticket = await hostedSignUp({
          challenge: challenge.id,
          nonce,
          email: this.email,
          name: value("name"),
          workspace: value("workspace").toLowerCase(),
          mailbox: localPart(value("mailbox")),
          language: this.localize.lang,
          accept_terms: form.get("terms") === "on",
        });
      } else {
        this.busy = "verifying";
        const made = await hostedVerify(
          this.ticket,
          value("code"),
          this.retryName ? value("workspace").toLowerCase() : undefined,
        );
        location.assign(made.url);
      }
    } catch (error) {
      const code = error instanceof ApiError ? error.code : "";
      // Taken while the code was on its way: the code stays good.
      if (this.ticket && code === "name_taken") this.retryName = true;
      if (code === "signup_expired") this.ticket = "";
      this.error = ERRORS[code] ?? "signUp.failed";
    } finally {
      this.busy = "";
    }
  }

  private nameHint() {
    const key: MessageKey | undefined =
      this.nameState === "free"
        ? "hosted.nameFree"
        : this.nameState === "taken"
          ? "hosted.nameTaken"
          : this.nameState === "invalid"
            ? "hosted.badWorkspace"
            : undefined;
    return key
      ? html`<p
          id="workspace-hint"
          class="hint ${this.nameState === "free" ? "ok" : ""}"
          aria-live="polite"
        >
          ${t(this.localize, key)}
        </p>`
      : html`<p id="workspace-hint" class="hint" aria-live="polite">
          ${t(this.localize, "hosted.workspaceHint")}
        </p>`;
  }

  private workspaceField() {
    return html`<label for="workspace"
        >${t(this.localize, "hosted.workspace")}</label
      >
      <div class="with-suffix">
        <input
          id="workspace"
          name="workspace"
          required
          minlength="3"
          maxlength="30"
          pattern="[a-z0-9](?:[a-z0-9-]*[a-z0-9])?"
          autocapitalize="none"
          spellcheck="false"
          aria-describedby="workspace-hint"
          @input=${this.checkName}
        />
        <span class="suffix" aria-hidden="true">.${this.domain}</span>
      </div>
      ${this.nameHint()}`;
  }

  override render() {
    if (!this.open) {
      return html`<main class="card">
        <span class="mark">${unsafeSVG(MARK)}</span>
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
      <main class="card">
        <span class="mark">${unsafeSVG(MARK)}</span>
        <h1>${t(this.localize, "hosted.title")}</h1>
        <p class="lead">
          ${
            this.ticket
              ? t(this.localize, "signUp.codeLead", { email: this.email })
              : t(this.localize, "hosted.lead")
          }
        </p>
        ${this.ticket ? html`<p class="hint">${t(this.localize, "hosted.spamFolder")}</p>` : nothing}
        <form @submit=${this.submit}>
          ${
            this.ticket
              ? html`<label for="code"
                    >${t(this.localize, "signUp.code")}</label
                  >
                  <input
                    id="code"
                    name="code"
                    inputmode="numeric"
                    autocomplete="one-time-code"
                    required
                  />
                  ${this.retryName ? this.workspaceField() : nothing}`
              : html`<label for="name"
                    >${t(this.localize, "signUp.name")}</label
                  >
                  <input
                    id="name"
                    name="name"
                    autocomplete="name"
                    required
                    maxlength="100"
                    @input=${this.suggestMailbox}
                  />
                  <label for="email">${t(this.localize, "hosted.email")}</label>
                  <input
                    id="email"
                    name="email"
                    type="email"
                    autocomplete="email"
                    required
                  />
                  ${this.workspaceField()}
                  <label for="mailbox"
                    >${t(this.localize, "hosted.mailbox")}</label
                  >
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
                      <a href="/terms" target="_blank"
                        >${t(this.localize, "signUp.termsLink")}</a
                      ></span
                    ></label
                  >`
          }
          ${this.error ? html`<p class="error" role="alert">${t(this.localize, this.error)}</p>` : nothing}
          ${status ? html`<p class="hint" role="status">${status}</p>` : nothing}
          <div class="actions">
            <button class="button primary" ?disabled=${this.busy !== ""}>
              ${t(this.localize, this.ticket ? "hosted.create" : "signUp.submit")}
            </button>
          </div>
        </form>
      </main>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ortus-hosted-signup": OrtusHostedSignup;
  }
}
