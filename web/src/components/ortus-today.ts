import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { LocalizeController } from "@lit-material/core/localize.js";
import { call, today, type InstalledApp, type Me, type Today, type TodayItem } from "../api.js";
import "./ortus-phone-link.js";
import { appName, t } from "../i18n.js";
import en, { type MessageKey } from "../locales/en.js";

/**
 * The start page (Next UI, Today board): a greeting and a line on what
 * waits; "Needs you", one list across apps (`GET /today`, which each app
 * answers for itself); "Next", what comes up with its call; and "Picked
 * up where you left off". An app may also give a card of its own as the
 * element ortus-<app>-today in /assets/apps/<app>/today.js: those follow
 * under "From your apps".
 */
@customElement("ortus-today")
export class OrtusToday extends LitElement {
  static override styles = css`
    :host {
      display: block;
      padding-block: 28px 56px;
      padding-inline: 20px;
      box-sizing: border-box;
      max-inline-size: 1240px;
    }
    h1 {
      margin: 0;
      font-size: 30px;
      font-weight: 600;
      letter-spacing: -0.02em;
    }
    .summary {
      margin-block: 6px 24px;
      color: var(--ortus-text-2);
      font-size: 15px;
    }
    .grid {
      display: grid;
      grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
      gap: 16px;
      align-items: start;
    }
    section.panel {
      background: var(--ortus-surface);
      border: 1px solid var(--ortus-line);
      border-radius: 16px;
      padding: 20px;
      min-inline-size: 0;
    }
    h2 {
      margin-block: 0 12px;
      font-size: 13px;
      font-weight: 600;
      color: var(--ortus-text-3);
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }
    .need {
      display: flex;
      align-items: center;
      gap: 14px;
      padding-block: 14px;
      padding-inline: 12px;
      border-radius: 12px;
      color: inherit;
      text-decoration: none;
    }
    .need + .need {
      border-block-start: 1px solid var(--ortus-line);
    }
    .need:hover {
      background: var(--ortus-hover);
    }
    .dot {
      inline-size: 10px;
      block-size: 10px;
      flex: none;
      border-radius: 50%;
      background: var(--ortus-accent);
    }
    .dot.approval,
    .dot.review {
      background: var(--ortus-orange);
    }
    .dot.mention,
    .dot.room {
      background: var(--ortus-teal);
    }
    .dot.comments,
    .dot.document,
    .dot.task {
      background: var(--ortus-lime);
    }
    .text {
      flex: 1;
      min-inline-size: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .text strong {
      font-size: 15px;
      font-weight: 500;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .text small,
    .when {
      font-size: 13px;
      color: var(--ortus-text-3);
    }
    .when.soon {
      color: var(--ortus-orange);
    }
    .first {
      border-radius: 14px;
      padding: 16px;
      background: var(--ortus-accent-soft);
      border: 1px solid rgba(142, 162, 255, 0.3);
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin-block-end: 12px;
    }
    .first .time {
      font-size: 13px;
      color: #a9b8ff;
    }
    .first strong {
      font-size: 16px;
    }
    .plain {
      color: inherit;
      text-decoration: none;
    }
    .first small {
      font-size: 13px;
      color: var(--ortus-text-2);
    }
    .join {
      align-self: flex-start;
      margin-block-start: 10px;
      display: inline-flex;
      align-items: center;
      block-size: 40px;
      padding-inline: 14px;
      border-radius: 10px;
      background: var(--ortus-accent);
      color: var(--ortus-bg);
      font-size: 14px;
      font-weight: 600;
      text-decoration: none;
    }
    .later {
      display: flex;
      gap: 12px;
      padding-block: 10px;
      padding-inline: 4px;
      color: inherit;
      text-decoration: none;
      font-size: 14px;
    }
    .later span:first-child {
      color: var(--ortus-text-3);
      inline-size: 48px;
      flex: none;
    }
    .recent {
      margin-block-start: 16px;
    }
    .steps {
      margin-block: 16px;
    }
    .steps-head {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 12px;
    }
    .steps-head h2 {
      margin: 0;
    }
    .steps-head span {
      font-size: 13px;
      color: var(--ortus-text-2);
    }
    .put-away {
      margin-inline-start: auto;
      padding: 6px 10px;
      border: 0;
      border-radius: 8px;
      background: none;
      color: var(--ortus-text-2);
      font: 500 13px var(--ortus-font);
      cursor: pointer;
    }
    .meter {
      display: flex;
      gap: 4px;
      block-size: 8px;
      margin-block: 12px;
    }
    .meter span {
      flex: 1;
      border-radius: 4px;
      background: #262a36;
    }
    .meter span.on {
      background: var(--ortus-lime);
    }
    .steps ol {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 4px;
    }
    .steps li {
      display: flex;
      align-items: center;
      gap: 14px;
      padding-block: 10px;
      padding-inline: 4px;
    }
    .tick {
      inline-size: 24px;
      block-size: 24px;
      flex: none;
      border-radius: 50%;
      border: 2px solid var(--ortus-line-input);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      box-sizing: border-box;
    }
    .steps li.done .tick {
      border-color: transparent;
      background: var(--ortus-lime);
      color: var(--ortus-bg);
    }
    .step-go {
      display: inline-flex;
      align-items: center;
      block-size: 40px;
      padding-inline: 14px;
      border-radius: 10px;
      border: 1px solid var(--ortus-line-input);
      background: transparent;
      color: var(--ortus-text);
      font: 500 14px var(--ortus-font);
      text-decoration: none;
      cursor: pointer;
      flex: none;
    }
    .tiles {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
      gap: 12px;
    }
    .tile {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 16px;
      border-radius: 14px;
      background: var(--ortus-surface);
      border: 1px solid var(--ortus-line);
      color: inherit;
      text-decoration: none;
      min-inline-size: 0;
    }
    .tile:hover {
      background: var(--ortus-hover);
    }
    .tile .kind {
      font-size: 12px;
      color: var(--ortus-text-3);
    }
    .tile strong {
      font-size: 15px;
      font-weight: 500;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .tile small {
      font-size: 13px;
      color: var(--ortus-text-3);
    }
    .none {
      margin: 0;
      color: var(--ortus-text-2);
      font-size: 14px;
    }
    .cards {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
      gap: 16px;
      align-items: start;
    }
    .cards > * {
      display: block;
      min-inline-size: 0;
    }
    .from {
      margin-block-start: 24px;
    }
    a:focus-visible {
      outline: 2px solid var(--ortus-accent);
      outline-offset: 2px;
    }
    .all {
      display: inline-block;
      margin-block-start: 24px;
      font-size: 14px;
      color: var(--ortus-accent);
    }
    @media (max-width: 900px) {
      .grid {
        grid-template-columns: minmax(0, 1fr);
      }
    }
    @media (max-width: 720px) {
      :host {
        padding-block: 20px 32px;
        padding-inline: 16px;
      }
      h1 {
        font-size: 24px;
      }
    }
  `;

  private readonly localize = new LocalizeController(this);
  @property({ attribute: false }) me: Me | undefined;
  @property({ attribute: false }) apps: InstalledApp[] = [];
  /** The owner's first steps, while they are not put away. */
  @state() private steps: { steps: { id: string; done: boolean; count?: number; domain?: string | null }[]; done: number; dismissed: boolean } | undefined;
  /** What `GET /today` answered; null when it failed. */
  @state() private feed: Today | null | undefined;
  /** The apps whose card is loaded (or tried). */
  @state() private ready = false;
  private tried = new Set<string>();
  private timer: number | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    // Due times and what is next move on: look again every minute.
    this.timer = window.setInterval(() => void this.load(), 60_000);
  }

  override disconnectedCallback(): void {
    window.clearInterval(this.timer);
    super.disconnectedCallback();
  }

  private async load(): Promise<void> {
    if (this.me?.role === "owner" && !this.steps?.dismissed) {
      this.steps = await call<NonNullable<OrtusToday["steps"]>>("GET", "/me/first-steps").catch(() => this.steps);
    }
    try {
      this.feed = await today();
    } catch {
      this.feed = null;
    }
  }

  private async putAway(): Promise<void> {
    this.steps = await call<NonNullable<OrtusToday["steps"]>>("POST", "/me/first-steps/dismiss").catch(() => this.steps);
  }

  /** The owner's first steps, as on the First run board. */
  private renderSteps() {
    const s = this.steps;
    if (!s || s.dismissed || s.done >= s.steps.length) return nothing;
    const action = (id: string) =>
      id === "passkey"
        ? html`<a class="step-go" href="/settings/security">${t(this.localize, "first.passkey.go")}</a>`
        : id === "people"
          ? html`<a class="step-go" href="/admin/users">${t(this.localize, "first.people.go")}</a>`
          : id === "domain"
            ? html`<a class="step-go" href="/admin/domains">${t(this.localize, "first.domain.go")}</a>`
            : id === "mail"
              ? html`<a class="step-go" href="/admin/migrations">${t(this.localize, "first.mail.go")}</a>`
              : html`<button class="step-go" @click=${() => void this.renderRoot.querySelector("ortus-phone-link")?.open()}>${t(this.localize, "first.phone.go")}</button>`;
    const detail = (step: { id: string; done: boolean; count?: number; domain?: string | null }) =>
      step.done
        ? step.id === "people"
          ? t(this.localize, "first.people.done", { count: step.count ?? 0 })
          : step.id === "passkey"
            ? t(this.localize, "first.passkey.done", { count: step.count ?? 1 })
            : step.id === "domain" && step.domain
              ? t(this.localize, "first.domain.done", { domain: step.domain })
              : t(this.localize, "first.done")
        : t(this.localize, `first.${step.id}.what` as MessageKey);
    return html`<section class="panel steps" aria-labelledby="setup">
      <div class="steps-head">
        <h2 id="setup">${t(this.localize, "first.title")}</h2>
        <span>${t(this.localize, "first.count", { done: s.done, count: s.steps.length })}</span>
        <button class="put-away" @click=${() => void this.putAway()}>${t(this.localize, "first.putAway")}</button>
      </div>
      <div class="meter" role="img" aria-label=${t(this.localize, "first.count", { done: s.done, count: s.steps.length })}>${s.steps.map((step) => html`<span class=${step.done ? "on" : ""}></span>`)}</div>
      <ol>
        ${s.steps.map(
          (step) => html`<li class=${step.done ? "done" : ""}>
            <span class="tick" aria-hidden="true">${step.done ? "✓" : ""}</span>
            <span class="text"><strong>${t(this.localize, `first.${step.id}.title` as MessageKey)}</strong><small>${detail(step)}</small></span>
            ${step.done ? nothing : action(step.id)}
          </li>`,
        )}
      </ol>
      <ortus-phone-link></ortus-phone-link>
    </section>`;
  }

  override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("apps")) void this.loadCards();
  }

  private async loadCards(): Promise<void> {
    const fresh = this.apps.filter((a) => a.today && !this.tried.has(a.id));
    fresh.forEach((a) => this.tried.add(a.id));
    await Promise.all(fresh.map((a) => import(/* @vite-ignore */ `/assets/apps/${a.id}/today.js`).catch(() => undefined)));
    this.ready = true;
  }

  private greeting(): MessageKey {
    const hour = new Date().getHours();
    return hour < 5 ? "today.evening" : hour < 12 ? "today.morning" : hour < 18 ? "today.afternoon" : "today.evening";
  }

  private card(app: InstalledApp) {
    const name = `ortus-${app.id}-today`;
    if (!customElements.get(name)) return nothing;
    const element = document.createElement(name) as HTMLElement & { me?: Me };
    element.me = this.me;
    return element;
  }

  /** Cards are made once and kept, so each keeps its own state. */
  private cards = new Map<string, unknown>();

  private time(ms: number): string {
    return new Intl.DateTimeFormat(this.localize.lang, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
  }

  /** "in 1 h" for what is due within a day; else the time, or the day. */
  private when(item: TodayItem): { text: string; soon: boolean } {
    const now = Date.now();
    const relative = new Intl.RelativeTimeFormat(this.localize.lang, { numeric: "auto", style: "short" });
    if (item.due !== undefined && item.due - now < 24 * 3_600_000) {
      const minutes = Math.round((item.due - now) / 60_000);
      const text = Math.abs(minutes) < 60 ? relative.format(minutes, "minute") : relative.format(Math.round(minutes / 60), "hour");
      return { text, soon: true };
    }
    return { text: this.day(item.at), soon: false };
  }

  /** The time for today, "yesterday", else the date. */
  private day(ms: number): string {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    if (ms >= start.getTime()) return this.time(ms);
    if (ms >= start.getTime() - 86_400_000) {
      const word = new Intl.RelativeTimeFormat(this.localize.lang, { numeric: "auto" }).format(-1, "day");
      return word.charAt(0).toLocaleUpperCase(this.localize.lang) + word.slice(1);
    }
    return new Intl.DateTimeFormat(this.localize.lang, { day: "numeric", month: "short" }).format(new Date(ms));
  }

  private kind(item: TodayItem, app?: string): string {
    const key = `today.kind.${item.kind}` as MessageKey;
    return key in en ? t(this.localize, key) : app ? appName(this.localize, app) : item.kind;
  }

  /** The words for an item's number, by its kind ("2 attachments",
   *  "6 unread", "48 files"), and "Edited 20 min ago" for what was open. */
  private note(item: TodayItem, recent = false): string {
    const parts = item.detail ? [item.detail] : [];
    const count = item.count;
    const key = (
      { mail: "today.count.mail", comments: "today.count.comments", mention: "today.count.unread", room: "today.count.unread", folder: "today.count.files" } as Record<string, MessageKey>
    )[item.kind];
    if (count !== undefined && key) parts.push(t(this.localize, key, { count }));
    else if (recent && ["document", "sheet", "file"].includes(item.kind)) parts.push(t(this.localize, "today.edited", { when: this.ago(item.at) }));
    return parts.join(" · ");
  }

  /** "20 min ago", "yesterday". */
  private ago(ms: number): string {
    const minutes = Math.round((ms - Date.now()) / 60_000);
    const relative = new Intl.RelativeTimeFormat(this.localize.lang, { numeric: "auto", style: "short" });
    return Math.abs(minutes) < 60 ? relative.format(minutes, "minute") : Math.abs(minutes) < 1440 ? relative.format(Math.round(minutes / 60), "hour") : relative.format(Math.round(minutes / 1440), "day");
  }

  private summary(feed: Today): string {
    const count = feed.needs.length;
    if (!count) return t(this.localize, "today.empty");
    const first = feed.next[0];
    const end = new Date();
    end.setHours(23, 59, 59, 999);
    return first && first.start > Date.now() && first.start <= end.getTime()
      ? t(this.localize, "today.summaryBefore", { count, title: first.title, time: this.time(first.start) })
      : t(this.localize, "today.summary", { count });
  }

  override render() {
    const first = (this.me?.name ?? "").split(/\s+/)[0] ?? "";
    const feed = this.feed;
    const shown = this.ready
      ? this.apps
          .map((app) => {
            if (!this.cards.has(app.id)) this.cards.set(app.id, this.card(app));
            return this.cards.get(app.id);
          })
          .filter((c) => c !== nothing)
      : [];
    return html`
      <h1>${t(this.localize, this.greeting(), { name: first })}</h1>
      ${feed === undefined
        ? html`<p class="summary" role="status" aria-busy="true"></p>`
        : feed === null
          ? html`<p class="summary" role="alert">${t(this.localize, "today.loadFailed")}</p>`
          : html`<p class="summary">${this.summary(feed)}</p>
              ${this.renderSteps()}
              <div class="grid">
                <section class="panel" aria-labelledby="needs">
                  <h2 id="needs">${t(this.localize, "today.needs")}</h2>
                  ${feed.needs.length
                    ? feed.needs.map((item) => {
                        const when = this.when(item);
                        return html`<a class="need" href=${item.path}>
                          <span class="dot ${item.kind}" aria-hidden="true"></span>
                          <span class="text"><strong>${item.title}</strong><small>${[this.kind(item), this.note(item)].filter(Boolean).join(" · ")}</small></span>
                          <span class="when ${when.soon ? "soon" : ""}">${when.text}</span>
                        </a>`;
                      })
                    : html`<p class="none">${t(this.localize, "today.empty")}</p>`}
                </section>
                <section class="panel" aria-labelledby="next">
                  <h2 id="next">${t(this.localize, "today.next")}</h2>
                  ${feed.next.length
                    ? html`${feed.next.slice(0, 1).map(
                        (n) => html`<div class="first">
                          <span class="time">${this.time(n.start)} – ${this.time(n.end)}${n.call ? ` · ${t(this.localize, "today.call")}` : ""}</span>
                          <strong><a class="plain" href=${n.path}>${n.title}</a></strong>
                          <small>${t(this.localize, "today.people", { count: n.people })}${n.place ? ` · ${n.place}` : ""}</small>
                          ${n.call ? html`<a class="join" href=${n.call}>${t(this.localize, "today.join")}</a>` : nothing}
                        </div>`,
                      )}
                      ${feed.next.slice(1).map((n) => html`<a class="later" href=${n.path}><span>${this.time(n.start)}</span><span>${n.title}</span></a>`)}`
                    : html`<p class="none">${t(this.localize, "today.nothingNext")}</p>`}
                </section>
              </div>
              ${feed.recent.length
                ? html`<section class="recent" aria-labelledby="recent">
                    <h2 id="recent">${t(this.localize, "today.recent")}</h2>
                    <div class="tiles">
                      ${feed.recent.map(
                        (item) => html`<a class="tile" href=${item.path}>
                          <span class="kind">${this.kind(item)}</span>
                          <strong>${item.title}</strong>
                          ${this.note(item, true) ? html`<small>${this.note(item, true)}</small>` : nothing}
                        </a>`,
                      )}
                    </div>
                  </section>`
                : nothing}`}
      ${shown.length
        ? html`<section class="from" aria-labelledby="from">
            <h2 id="from">${t(this.localize, "today.fromApps")}</h2>
            <div class="cards">${shown}</div>
          </section>`
        : nothing}
      <a class="all" href="/apps">${t(this.localize, "today.allApps")}</a>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ortus-today": OrtusToday;
  }
}
