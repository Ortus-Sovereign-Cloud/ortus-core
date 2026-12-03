import { LitElement, css, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { LocalizeController } from "@lit-material/core/localize.js";
import { ApiError, call } from "../api.js";
import { t } from "../i18n.js";
import type { MessageKey } from "../locales/en.js";
import { controls } from "../ui.js";

interface Billing {
  plan: string;
  seats: number | null;
  seats_used: number;
  seats_bought: number;
  storage_bytes: number | null;
  stored_bytes: number;
  status: string | null;
  interval: string | null;
  period_end: number | null;
  cancel_at: number | null;
  storage_blocks: number;
  can_buy: boolean;
  unlimited: boolean;
}

const GB = 1024 * 1024 * 1024;

/**
 * Plan and billing of a hosted workspace (its owners): what it uses
 * against its plan, buying Team per seat, and Stripe's portal for the
 * card, invoices and cancelling. Billing only sets the plan; nothing is
 * ever deleted or locked.
 */
@customElement("ortus-admin-billing")
export class OrtusAdminBilling extends LitElement {
  static override styles = [
    controls,
    css`
      :host {
        display: block;
        padding: 24px;
        max-inline-size: 720px;
      }
      h1 {
        font-size: 22px;
        margin: 0 0 16px;
      }
      h2 {
        font-size: 17px;
        margin: 24px 0 8px;
      }
      dl {
        display: grid;
        grid-template-columns: max-content 1fr;
        gap: 8px 16px;
        margin: 0;
      }
      dt {
        color: var(--ortus-text-2);
      }
      dd {
        margin: 0;
      }
      .banner {
        padding: 12px 16px;
        border-radius: 12px;
        border: 1px solid var(--ortus-line);
        margin-block-end: 16px;
      }
      form {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
        align-items: end;
      }
      fieldset {
        border: none;
        padding: 0;
        margin: 0;
        display: flex;
        gap: 12px;
      }
      .seats input {
        inline-size: 6em;
      }
    `,
  ];
  private readonly localize = new LocalizeController(this);
  @state() private billing: Billing | undefined;
  @state() private error: MessageKey | undefined;
  @state() private busy = false;
  @state() private saved = false;
  @state() private storageSaved = false;

  override connectedCallback(): void {
    super.connectedCallback();
    void call<Billing>("GET", "/workspace/billing").then(
      (b) => (this.billing = b),
    );
  }

  private async go(path: string, body: unknown): Promise<void> {
    this.error = undefined;
    this.busy = true;
    try {
      const { url } = await call<{ url: string }>("POST", path, body);
      location.assign(url);
    } catch (error) {
      const code = error instanceof ApiError ? error.code : "";
      this.error =
        code === "seats"
          ? "billing.tooFewSeats"
          : code === "billing_off"
            ? "billing.off"
            : "billing.failed";
    } finally {
      this.busy = false;
    }
  }

  /** Seats of a running Team subscription: more at once, fewer from renewal. */
  private async seats(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const seats = Number(
      new FormData(event.target as HTMLFormElement).get("seats"),
    );
    this.error = undefined;
    this.saved = false;
    this.busy = true;
    try {
      await call("POST", "/workspace/billing/seats", { seats });
      this.saved = true;
    } catch (error) {
      const code = error instanceof ApiError ? error.code : "";
      this.error =
        code === "seats"
          ? "billing.tooFewSeats"
          : code === "payment_declined"
            ? "billing.declined"
            : "billing.failed";
    } finally {
      this.busy = false;
    }
  }

  /** Storage on a running subscription: more at once, fewer from the renewal. */
  private async storage(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const blocks = Number(
      new FormData(event.target as HTMLFormElement).get("blocks"),
    );
    this.error = undefined;
    this.storageSaved = false;
    this.busy = true;
    try {
      await call("POST", "/workspace/billing/storage", { blocks });
      this.storageSaved = true;
    } catch (error) {
      const code = error instanceof ApiError ? error.code : "";
      this.error =
        code === "payment_declined" ? "billing.declined" : "billing.failed";
    } finally {
      this.busy = false;
    }
  }

  private buy(event: SubmitEvent): void {
    event.preventDefault();
    const form = new FormData(event.target as HTMLFormElement);
    void this.go("/workspace/billing/checkout", {
      interval: String(form.get("interval")),
      seats: Number(form.get("seats")),
      storage_blocks: Number(form.get("storage") || 0),
    });
  }

  private gb(bytes: number | null): string {
    return bytes === null
      ? "∞"
      : `${(bytes / GB).toFixed(bytes < GB ? 2 : 0)} GB`;
  }

  override render() {
    const b = this.billing;
    if (!b) return nothing;
    const bought = location.search.includes("bought");
    const plan: MessageKey = b.unlimited
      ? "console.unlimited"
      : b.plan === "team"
        ? "console.team"
        : "console.free";
    return html`
      <h1>${t(this.localize, "billing.title")}</h1>
      ${bought ? html`<p class="banner" role="status">${t(this.localize, b.plan === "team" ? "billing.activeNow" : "billing.thanks")}</p>` : nothing}
      ${b.status === "past_due" ? html`<p class="banner" role="alert">${t(this.localize, "billing.pastDue")}</p>` : nothing}
      <dl>
        <dt>${t(this.localize, "console.plan")}</dt>
        <dd>${t(this.localize, plan)}</dd>
        <dt>${t(this.localize, "console.seats")}</dt>
        <dd>
          ${t(this.localize, "billing.seatsUsed", { used: b.seats_used, of: b.seats ?? "∞" })}
        </dd>
        <dt>${t(this.localize, "console.storage")}</dt>
        <dd>${this.gb(b.stored_bytes)} / ${this.gb(b.storage_bytes)}</dd>
        ${
          b.cancel_at || b.period_end
            ? html`<dt>${t(this.localize, b.cancel_at ? "billing.ends" : "billing.renews")}</dt>
                <dd>
                  ${new Date(b.cancel_at ?? b.period_end ?? 0).toLocaleDateString(this.localize.lang)}
                </dd>`
            : nothing
        }
      </dl>
      ${
        b.unlimited
          ? nothing
          : html`
              <h2>
                ${t(this.localize, b.plan === "team" ? "billing.change" : "billing.buyTeam")}
              </h2>
              <p>${t(this.localize, "billing.teamLead")}</p>
              ${
                b.can_buy &&
                b.plan === "team" &&
                b.status &&
                ["active", "trialing", "past_due"].includes(b.status)
                  ? html`<form @submit=${this.seats}>
                        <span class="seats">
                          <label for="billing-seats"
                            >${t(this.localize, "console.seats")}</label
                          >
                          <input
                            id="billing-seats"
                            name="seats"
                            type="number"
                            min=${Math.max(1, b.seats_used)}
                            .value=${String(b.seats_bought)}
                            required
                          />
                        </span>
                        <button class="button primary" ?disabled=${this.busy}>
                          ${t(this.localize, "billing.saveSeats")}
                        </button>
                      </form>
                      ${this.saved ? html`<p class="status" role="status">${t(this.localize, "billing.seatsSaved")}</p>` : nothing}
                      <form @submit=${this.storage}>
                        <span class="seats">
                          <label for="billing-blocks"
                            >${t(this.localize, "billing.storageBlocks")}</label
                          >
                          <input
                            id="billing-blocks"
                            name="blocks"
                            type="number"
                            min="0"
                            max="1000"
                            .value=${String(b.storage_blocks)}
                            required
                          />
                        </span>
                        <button class="button primary" ?disabled=${this.busy}>
                          ${t(this.localize, "billing.saveStorage")}
                        </button>
                      </form>
                      ${this.storageSaved ? html`<p class="status" role="status">${t(this.localize, "billing.storageSaved")}</p>` : nothing}`
                  : b.can_buy
                    ? html`<form @submit=${this.buy}>
                        <fieldset>
                          <legend>
                            ${t(this.localize, "billing.interval")}
                          </legend>
                          <label
                            ><input
                              type="radio"
                              name="interval"
                              value="year"
                              checked
                            />
                            ${t(this.localize, "billing.yearly")}</label
                          >
                          <label
                            ><input
                              type="radio"
                              name="interval"
                              value="month"
                            />
                            ${t(this.localize, "billing.monthly")}</label
                          >
                        </fieldset>
                        <span class="seats">
                          <label for="billing-seats"
                            >${t(this.localize, "console.seats")}</label
                          >
                          <input
                            id="billing-seats"
                            name="seats"
                            type="number"
                            min=${Math.max(1, b.seats_used)}
                            .value=${String(Math.max(b.seats_bought, b.seats_used, 1))}
                            required
                          />
                        </span>
                        <span class="seats">
                          <label for="billing-storage"
                            >${t(this.localize, "billing.storageBlocks")}</label
                          >
                          <input
                            id="billing-storage"
                            name="storage"
                            type="number"
                            min="0"
                            max="1000"
                            value="0"
                          />
                        </span>
                        <button class="button primary" ?disabled=${this.busy}>
                          ${t(this.localize, "billing.checkout")}
                        </button>
                      </form>`
                    : html`<p>${t(this.localize, "billing.off")}</p>`
              }
              ${
                b.status
                  ? html`<p>
                      <button
                        class="button"
                        ?disabled=${this.busy}
                        @click=${() => this.go("/workspace/billing/portal", {})}
                      >
                        ${t(this.localize, "billing.manage")}
                      </button>
                    </p>`
                  : nothing
              }
            `
      }
      ${this.error ? html`<p class="error" role="alert">${t(this.localize, this.error)}</p>` : nothing}
      <p class="note">${t(this.localize, "billing.keeps")}</p>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ortus-admin-billing": OrtusAdminBilling;
  }
}
