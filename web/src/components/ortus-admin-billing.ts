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

/** A price as Stripe has it: cents, the currency, VAT on top or inside. */
interface Price {
  amount: number | null;
  currency: string | null;
  tax: string | null;
}

interface Prices {
  team_month?: Price;
  team_year?: Price;
  storage_month?: Price;
}

interface Invoice {
  at: number | null;
  for: string | null;
  amount: number | null;
  currency: string | null;
  status: string | null;
  pdf: string | null;
}

const GB = 1024 * 1024 * 1024;
const STATUSES = ["paid", "open", "void", "uncollectible"];

/**
 * Plan and billing of a hosted workspace (its owners): the plan and its
 * price, seats and storage against what is bought with steppers to
 * change them, the invoices with their PDFs, and Stripe's portal for the
 * card and cancelling. Billing only sets the plan; nothing is ever
 * deleted or locked.
 */
@customElement("ortus-admin-billing")
export class OrtusAdminBilling extends LitElement {
  static override styles = [
    controls,
    css`
      :host {
        display: flex;
        flex-direction: column;
        gap: 20px;
        max-inline-size: 960px;
        padding: 28px 32px 40px;
        box-sizing: border-box;
      }
      h1 {
        margin: 0;
        font-size: 30px;
        font-weight: 600;
        letter-spacing: -0.02em;
      }
      .card {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 14px;
        padding: 20px;
        border-radius: 16px;
        border: 1px solid var(--ortus-line);
        background: var(--ortus-surface);
        min-inline-size: 0;
      }
      .plan {
        flex-direction: row;
        flex-wrap: wrap;
        align-items: center;
        gap: 20px;
        padding: 22px;
      }
      .plan > div {
        flex: 1 1 260px;
      }
      .plan h2 {
        margin: 0;
        font-size: 20px;
        font-weight: 600;
      }
      .plan .price {
        display: block;
        color: var(--ortus-text-2);
        font-size: 14px;
      }
      .plan .note {
        display: block;
        margin-block-start: 6px;
      }
      .label {
        margin: 0;
        color: var(--ortus-text-3);
        font-size: 13px;
        font-weight: 600;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }
      .cards {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 16px;
      }
      .big {
        font-size: 22px;
        font-weight: 600;
      }
      progress {
        appearance: none;
        -webkit-appearance: none;
        inline-size: 100%;
        block-size: 8px;
        border: 0;
        border-radius: 4px;
        background: var(--ortus-line-strong);
        overflow: hidden;
      }
      progress::-webkit-progress-bar {
        background: var(--ortus-line-strong);
        border-radius: 4px;
      }
      progress::-webkit-progress-value {
        background: var(--ortus-teal);
        border-radius: 4px;
      }
      progress::-moz-progress-bar {
        background: var(--ortus-teal);
        border-radius: 4px;
      }
      progress.full::-webkit-progress-value {
        background: var(--ortus-orange);
      }
      progress.full::-moz-progress-bar {
        background: var(--ortus-orange);
      }
      .stepper {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 10px;
      }
      .stepper .step {
        inline-size: 44px;
        block-size: 44px;
        padding: 0;
        font-size: 18px;
      }
      .stepper input {
        inline-size: 72px;
        block-size: 44px;
        padding-inline: 4px;
        background: var(--ortus-field);
        font-weight: 600;
        font-size: 16px;
        text-align: center;
      }
      .stepper .save {
        block-size: 44px;
        margin-inline-start: auto;
      }
      .sr {
        position: absolute;
        inline-size: 1px;
        block-size: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
        margin: 0;
      }
      .note {
        margin: 0;
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .status {
        margin: 0;
        color: var(--ortus-teal);
        font-size: 14px;
      }
      .banner {
        margin: 0;
        padding: 12px 16px;
        border-radius: 12px;
        border: 1px solid var(--ortus-line);
      }
      .manage {
        block-size: 44px;
      }
      .invoices {
        padding: 8px 0;
        gap: 0;
        overflow-x: auto;
      }
      .invoices h2 {
        margin: 12px 20px 8px;
      }
      table {
        inline-size: 100%;
        min-inline-size: 520px;
        border-collapse: collapse;
        font-size: 14px;
      }
      th {
        padding: 8px 20px;
        color: var(--ortus-text-3);
        font-size: 12px;
        font-weight: 500;
        text-align: start;
      }
      td {
        padding: 12px 20px;
        border-block-start: 1px solid var(--ortus-line);
      }
      .amount {
        text-align: end;
        font-variant-numeric: tabular-nums;
      }
      .paid {
        color: var(--ortus-lime);
      }
      .open,
      .uncollectible {
        color: var(--ortus-orange);
      }
      a {
        color: var(--ortus-accent);
      }
      .keeps {
        margin: 0;
        color: var(--ortus-text-2);
        font-size: 14px;
      }
      form.buy {
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
        align-items: end;
      }
      fieldset {
        display: flex;
        gap: 12px;
        margin: 0;
        padding: 0;
        border: none;
      }
      .buy .field input {
        inline-size: 6em;
      }
      @media (max-width: 900px) {
        .cards {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      @media (max-width: 720px) {
        /* Phones: every control a finger's size. */
        .button,
        select,
        input:not([type="checkbox"]):not([type="radio"]) {
          min-block-size: 44px;
        }
        td a {
          display: inline-flex;
          align-items: center;
          min-block-size: 44px;
        }
        :host {
          padding: 20px 16px 32px;
        }
        h1 {
          font-size: 24px;
        }
      }
    `,
  ];
  private readonly localize = new LocalizeController(this);
  @state() private billing: Billing | undefined;
  @state() private prices: Prices = {};
  @state() private invoices: Invoice[] = [];
  @state() private error: MessageKey | undefined;
  @state() private busy = false;
  @state() private saved = false;
  @state() private storageSaved = false;
  /** The seats and blocks as the steppers have them (not saved yet). */
  @state() private seatsWanted = 0;
  @state() private blocksWanted = 0;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    // Without Stripe (or before the first buy) there are none: the page
    // shows what it has.
    void call<Prices>("GET", "/workspace/billing/prices")
      .then((p) => (this.prices = p))
      .catch(() => undefined);
    void call<{ invoices: Invoice[] }>("GET", "/workspace/billing/invoices")
      .then((i) => (this.invoices = i.invoices))
      .catch(() => undefined);
  }

  private async load(): Promise<void> {
    const b = await call<Billing>("GET", "/workspace/billing");
    this.billing = b;
    this.seatsWanted = b.seats_bought;
    this.blocksWanted = b.storage_blocks;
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
    this.storageSaved = false;
    this.busy = true;
    try {
      await call("POST", "/workspace/billing/seats", { seats });
      this.saved = true;
      await this.load().catch(() => undefined);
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
    this.saved = false;
    this.storageSaved = false;
    this.busy = true;
    try {
      await call("POST", "/workspace/billing/storage", { blocks });
      this.storageSaved = true;
      await this.load().catch(() => undefined);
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

  /** An amount in cents, in the person's language ("€60", "60,00 €"). */
  private money(cents: number | null, currency: string | null): string {
    if (cents === null || !currency) return "";
    try {
      return new Intl.NumberFormat(this.localize.lang, {
        style: "currency",
        currency: currency.toUpperCase(),
        minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
        maximumFractionDigits: 2,
      }).format(cents / 100);
    } catch {
      return `${(cents / 100).toFixed(2)} ${currency.toUpperCase()}`;
    }
  }

  private day(ms: number): string {
    return new Date(ms).toLocaleDateString(this.localize.lang, {
      dateStyle: "long",
    } as Intl.DateTimeFormatOptions);
  }

  /** The seat price of this subscription's interval. */
  private seatPrice(): Price | undefined {
    return this.billing?.interval === "month"
      ? this.prices.team_month
      : this.prices.team_year;
  }

  /** "Team, yearly", "€60 a seat a year, plus VAT · renews 2 December 2027". */
  private planCard(b: Billing) {
    const team = b.plan === "team";
    const name: MessageKey = b.unlimited
      ? "console.unlimited"
      : team
        ? b.interval === "month"
          ? "billing.planTeamMonth"
          : b.interval === "year"
            ? "billing.planTeamYear"
            : "console.team"
        : "console.free";
    const price = team ? this.seatPrice() : undefined;
    const parts: string[] = [];
    if (price?.amount != null && price.currency) {
      parts.push(
        t(
          this.localize,
          b.interval === "month" ? "billing.perSeatMonth" : "billing.perSeatYear",
          { price: this.money(price.amount, price.currency) },
        ) +
          (price.tax === "exclusive"
            ? `, ${t(this.localize, "billing.plusVat")}`
            : ""),
      );
    }
    if (b.cancel_at) {
      parts.push(t(this.localize, "billing.endsOn", { date: this.day(b.cancel_at) }));
    } else if (b.period_end) {
      parts.push(t(this.localize, "billing.renewsOn", { date: this.day(b.period_end) }));
    }
    return html`<section class="card plan" aria-labelledby="plan">
      <div>
        <h2 id="plan">${t(this.localize, name)}</h2>
        ${parts.length ? html`<span class="price">${parts.join(" · ")}</span>` : nothing}
        ${b.cancel_at && team
          ? html`<span class="note">${t(this.localize, "billing.endsNote")}</span>`
          : nothing}
      </div>
      ${b.status
        ? html`<button
            class="button manage"
            ?disabled=${this.busy}
            @click=${() => this.go("/workspace/billing/portal", {})}
          >
            ${t(this.localize, "billing.manage")}
          </button>`
        : nothing}
    </section>`;
  }

  /** What saving the steppers' number would mean. */
  private changeLine(
    delta: number,
    price: Price | undefined,
    more: MessageKey,
    fewer: MessageKey,
  ) {
    if (delta > 0 && price?.amount != null && price.currency) {
      return t(this.localize, more, {
        count: delta,
        price: this.money(delta * price.amount, price.currency),
      });
    }
    if (delta < 0) return t(this.localize, fewer, { count: -delta });
    return t(this.localize, "billing.changeNote");
  }

  private stepper(
    id: string,
    name: string,
    label: MessageKey,
    value: number,
    min: number,
    max: number,
    fewer: MessageKey,
    more: MessageKey,
    set: (n: number) => void,
  ) {
    const clamp = (n: number) => Math.min(max, Math.max(min, n));
    return html`<button
        type="button"
        class="button step"
        aria-label=${t(this.localize, fewer)}
        ?disabled=${value <= min}
        @click=${() => set(clamp(value - 1))}
      >
        −
      </button>
      <label class="sr" for=${id}>${t(this.localize, label)}</label>
      <input
        id=${id}
        name=${name}
        type="number"
        min=${min}
        max=${max}
        required
        .value=${String(value)}
        @input=${(e: Event) => {
          const n = Number((e.target as HTMLInputElement).value);
          if (Number.isFinite(n)) set(n);
        }}
      />
      <button
        type="button"
        class="button step"
        aria-label=${t(this.localize, more)}
        ?disabled=${value >= max}
        @click=${() => set(clamp(value + 1))}
      >
        +
      </button>`;
  }

  private usage(b: Billing, running: boolean) {
    const seatsOf = b.seats ?? 0;
    const storagePercent =
      b.storage_bytes && b.storage_bytes > 0
        ? Math.min(100, Math.round((b.stored_bytes / b.storage_bytes) * 100))
        : 0;
    const storagePrice = this.prices.storage_month;
    const minSeats = Math.max(1, b.seats_used);
    return html`<div class="cards">
      <section class="card" aria-labelledby="seats-title">
        <h2 id="seats-title" class="label">${t(this.localize, "console.seats")}</h2>
        <span class="big"
          >${t(this.localize, "billing.seatsOf", { used: b.seats_used, of: b.seats ?? "∞" })}</span
        >
        ${b.seats
          ? html`<progress
              class=${b.seats_used >= seatsOf ? "full" : ""}
              max=${seatsOf}
              .value=${Math.min(b.seats_used, seatsOf)}
              aria-label=${t(this.localize, "billing.seatsMeter")}
            ></progress>`
          : nothing}
        ${running
          ? html`<form class="stepper" @submit=${this.seats}>
                ${this.stepper(
                  "billing-seats",
                  "seats",
                  "console.seats",
                  this.seatsWanted,
                  minSeats,
                  10000,
                  "billing.seatFewer",
                  "billing.seatMore",
                  (n) => {
                    this.seatsWanted = n;
                    this.saved = false;
                  },
                )}
                <button class="button primary save" ?disabled=${this.busy}>
                  ${t(this.localize, "billing.saveSeats")}
                </button>
              </form>
              <p class="note" aria-live="polite">
                ${this.changeLine(
                  this.seatsWanted - b.seats_bought,
                  this.seatPrice(),
                  b.interval === "month" ? "billing.seatsMoreMonth" : "billing.seatsMoreYear",
                  "billing.seatsFewer",
                )}
              </p>
              ${this.saved ? html`<p class="status" role="status">${t(this.localize, "billing.seatsSaved")}</p>` : nothing}`
          : nothing}
      </section>
      <section class="card" aria-labelledby="storage-title">
        <h2 id="storage-title" class="label">${t(this.localize, "console.storage")}</h2>
        <span class="big"
          >${t(this.localize, "billing.storageOf", { used: this.gb(b.stored_bytes), of: this.gb(b.storage_bytes) })}</span
        >
        ${b.storage_bytes
          ? html`<progress
              class=${storagePercent >= 100 ? "full" : ""}
              max="100"
              .value=${storagePercent}
              aria-label=${t(this.localize, "billing.storageMeter", { percent: storagePercent })}
            ></progress>`
          : nothing}
        ${running
          ? html`<form class="stepper" @submit=${this.storage}>
                ${this.stepper(
                  "billing-blocks",
                  "blocks",
                  "billing.extraBlocks",
                  this.blocksWanted,
                  0,
                  1000,
                  "billing.blockFewer",
                  "billing.blockMore",
                  (n) => {
                    this.blocksWanted = n;
                    this.storageSaved = false;
                  },
                )}
                <button class="button save" ?disabled=${this.busy}>
                  ${t(this.localize, "billing.saveStorage")}
                </button>
              </form>
              <p class="note" aria-live="polite">
                ${this.changeLine(
                  this.blocksWanted - b.storage_blocks,
                  storagePrice,
                  "billing.blocksMore",
                  "billing.blocksFewer",
                )}
              </p>
              ${this.storageSaved ? html`<p class="status" role="status">${t(this.localize, "billing.storageSaved")}</p>` : nothing}`
          : nothing}
        ${b.plan === "team"
          ? html`<p class="note">
              ${storagePrice?.amount != null && storagePrice.currency
                ? t(this.localize, "billing.storageNote", { price: this.money(storagePrice.amount, storagePrice.currency) })
                : t(this.localize, "billing.storageNoteBlocks")}
            </p>`
          : nothing}
      </section>
    </div>`;
  }

  private checkout(b: Billing) {
    return html`<section class="card" aria-labelledby="buy-title">
      <h2 id="buy-title" class="label">${t(this.localize, "billing.buyTeam")}</h2>
      <p class="keeps">${t(this.localize, "billing.teamLead")}</p>
      <form class="buy" @submit=${this.buy}>
        <fieldset>
          <legend>${t(this.localize, "billing.interval")}</legend>
          <label
            ><input type="radio" name="interval" value="year" checked />
            ${t(this.localize, "billing.yearly")}</label
          >
          <label
            ><input type="radio" name="interval" value="month" />
            ${t(this.localize, "billing.monthly")}</label
          >
        </fieldset>
        <span class="field">
          <label for="billing-seats">${t(this.localize, "console.seats")}</label>
          <input
            id="billing-seats"
            name="seats"
            type="number"
            min=${Math.max(1, b.seats_used)}
            .value=${String(Math.max(b.seats_bought, b.seats_used, 1))}
            required
          />
        </span>
        <span class="field">
          <label for="billing-storage">${t(this.localize, "billing.storageBlocks")}</label>
          <input id="billing-storage" name="storage" type="number" min="0" max="1000" value="0" />
        </span>
        <button class="button primary" ?disabled=${this.busy}>
          ${t(this.localize, "billing.checkout")}
        </button>
      </form>
    </section>`;
  }

  private invoiceTable() {
    if (!this.invoices.length) return nothing;
    return html`<section class="card invoices" aria-labelledby="invoices-title">
      <h2 id="invoices-title" class="label">${t(this.localize, "billing.invoices")}</h2>
      <table>
        <thead>
          <tr>
            <th scope="col">${t(this.localize, "billing.date")}</th>
            <th scope="col">${t(this.localize, "billing.for")}</th>
            <th scope="col" class="amount">${t(this.localize, "billing.amount")}</th>
            <th scope="col">${t(this.localize, "billing.status")}</th>
            <th scope="col"><span class="sr">${t(this.localize, "billing.download")}</span></th>
          </tr>
        </thead>
        <tbody>
          ${this.invoices.map((i) => {
            const date = i.at
              ? new Date(i.at).toLocaleDateString(this.localize.lang, { dateStyle: "medium" } as Intl.DateTimeFormatOptions)
              : "";
            const status = i.status && STATUSES.includes(i.status) ? i.status : "";
            return html`<tr>
              <td>${date}</td>
              <td>${i.for ?? ""}</td>
              <td class="amount">${this.money(i.amount, i.currency)}</td>
              <td class=${status}>${status ? t(this.localize, `billing.status.${status}` as MessageKey) : (i.status ?? "")}</td>
              <td>
                ${i.pdf
                  ? html`<a href=${i.pdf} target="_blank" rel="noopener noreferrer" aria-label=${t(this.localize, "billing.pdfOf", { date })}>PDF</a>`
                  : nothing}
              </td>
            </tr>`;
          })}
        </tbody>
      </table>
    </section>`;
  }

  override render() {
    const b = this.billing;
    if (!b) return nothing;
    const bought = location.search.includes("bought");
    const running =
      b.can_buy &&
      b.plan === "team" &&
      !!b.status &&
      ["active", "trialing", "past_due"].includes(b.status);
    return html`
      <h1>${t(this.localize, "billing.title")}</h1>
      ${bought ? html`<p class="banner" role="status">${t(this.localize, b.plan === "team" ? "billing.activeNow" : "billing.thanks")}</p>` : nothing}
      ${b.status === "past_due" ? html`<p class="banner" role="alert">${t(this.localize, "billing.pastDue")}</p>` : nothing}
      ${this.planCard(b)}
      ${this.usage(b, running)}
      ${b.unlimited || running
        ? nothing
        : b.can_buy
          ? this.checkout(b)
          : html`<p class="keeps">${t(this.localize, "billing.off")}</p>`}
      ${this.error ? html`<p class="error" role="alert">${t(this.localize, this.error)}</p>` : nothing}
      ${this.invoiceTable()}
      <p class="keeps">${t(this.localize, "billing.keeps")}</p>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ortus-admin-billing": OrtusAdminBilling;
  }
}
