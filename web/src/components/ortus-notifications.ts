import { LitElement, css, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { LocalizeController } from "@lit-material/core/localize.js";
import { call } from "../api.js";
import { appName, t } from "../i18n.js";
import en, { type MessageKey } from "../locales/en.js";

interface Item {
  id: string;
  app: string;
  kind: "mention" | "approval" | "alert" | "update";
  title: string;
  detail: string;
  path: string;
  at: number;
  read: boolean;
  key: string | null;
  args: Record<string, unknown> | null;
}

interface Listing {
  items: Item[];
  unread: number;
  counts: Record<string, number>;
  quiet: { from: string | null; to: string | null; dnd: boolean };
  /** What waits until a focus block ends, by app. */
  held?: { from: number; to: number; apps: Record<string, number> } | null;
}

type Tab = "all" | "mention" | "approval" | "alert";

/**
 * The bell in the top bar and the notification centre (WebNotifications
 * board): what apps told the person, newest first, by kind; quiet hours
 * and do not disturb at the foot. Looks again every 30 seconds.
 */
@customElement("ortus-notifications")
export class OrtusNotifications extends LitElement {
  static override styles = css`
    :host {
      display: contents;
    }
    .bell {
      position: relative;
      flex: none;
      inline-size: 40px;
      block-size: 40px;
      border-radius: 10px;
      border: 1px solid var(--ortus-line-strong, #2a2e3a);
      background: transparent;
      color: var(--ortus-text-2);
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
    }
    .bell:hover,
    .bell[aria-expanded="true"] {
      background: var(--ortus-surface-2, #171a23);
      color: var(--ortus-text);
    }
    .dot {
      position: absolute;
      inset-inline-end: 7px;
      inset-block-start: 7px;
      inline-size: 8px;
      block-size: 8px;
      border-radius: 50%;
      background: #ff7a6e;
    }
    #panel {
      position: fixed;
      inset: auto;
      inset-block-start: 80px;
      inset-inline-end: 20px;
      margin: 0;
      inline-size: min(480px, calc(100vw - 48px));
      max-block-size: calc(100vh - 100px);
      padding: 0;
      border-radius: 22px;
      border: 1px solid var(--ortus-line);
      background: #11131a;
      color: var(--ortus-text);
      box-shadow: 0 24px 60px rgb(0 0 0 / 0.5);
      overflow: auto;
    }
    /* A phone: the panel fills the width above the bottom bar. */
    @media (max-width: 720px) {
      #panel {
        inset-block-start: 64px;
        inset-inline: 8px;
        inline-size: auto;
        max-block-size: calc(var(--ortus-screen, 100dvh) - 16px);
      }
    }
    header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding-block: 22px 16px;
      padding-inline: 24px;
      border-block-end: 1px solid var(--ortus-line);
    }
    h2 {
      margin: 0;
      margin-inline-end: auto;
      font-size: 20px;
      font-weight: 600;
    }
    header .mark {
      padding-block: 8px;
      padding-inline: 12px;
      border-radius: 10px;
      border: 1px solid var(--ortus-line-strong, #2a2e3a);
      background: none;
      color: var(--ortus-text);
      font: 500 14px var(--ortus-font);
      cursor: pointer;
    }
    header .mark:disabled {
      color: var(--ortus-text-3);
      cursor: default;
    }
    header .gear {
      inline-size: 36px;
      block-size: 36px;
      padding: 0;
      border: 0;
      border-radius: 10px;
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--ortus-text-2);
    }
    button:focus-visible,
    a:focus-visible {
      outline: 2px solid var(--ortus-accent);
      outline-offset: 2px;
    }
    header a,
    .tabs button {
      padding-block: 8px;
      padding-inline: 14px;
      border-radius: 10px;
      border: 1px solid var(--ortus-line-strong, #2a2e3a);
      background: none;
      color: var(--ortus-text);
      font: inherit;
      font-size: 14px;
      text-decoration: none;
      cursor: pointer;
    }
    .tabs {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      padding-block: 16px 8px;
      padding-inline: 24px;
    }
    .tabs button[aria-pressed="true"] {
      background: var(--ortus-text);
      color: #0a0b10;
      border-color: transparent;
    }
    h3 {
      margin: 0;
      padding-block: 14px 6px;
      padding-inline: 24px;
      font-size: 12px;
      font-weight: 600;
      color: var(--ortus-text-3);
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }
    ul {
      list-style: none;
      margin: 0;
      padding-block: 0 8px;
      padding-inline: 12px;
      display: grid;
      gap: 2px;
    }
    li {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      padding: 12px;
      border-radius: 14px;
    }
    li.unread {
      background: rgba(142, 162, 255, 0.06);
    }
    li:hover {
      background: #1b1f2a;
    }
    .body {
      flex: 1;
      min-inline-size: 0;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .body > a {
      display: flex;
      flex-direction: column;
      gap: 2px;
      color: inherit;
      text-decoration: none;
      border-radius: 6px;
    }
    .line {
      font-size: 14px;
      line-height: 1.4;
      color: var(--ortus-text-2);
    }
    .line .who {
      color: var(--ortus-text);
      font-weight: 600;
    }
    .body small {
      color: var(--ortus-text-3);
      font-size: 13px;
    }
    .unread-dot {
      inline-size: 8px;
      block-size: 8px;
      flex: none;
      margin-block-start: 6px;
      border-radius: 50%;
      background: var(--ortus-accent, #8ea2ff);
    }
    .unread-dot.seen {
      background: transparent;
    }
    .answers {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .answers button,
    .open {
      block-size: 36px;
      padding-inline: 12px;
      border-radius: 8px;
      border: 1px solid var(--ortus-line-input, #333846);
      background: transparent;
      color: var(--ortus-text);
      font: 500 13px var(--ortus-font);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      text-decoration: none;
    }
    .answers button.primary {
      border-color: transparent;
      background: var(--ortus-accent);
      color: var(--ortus-bg);
      font-weight: 600;
    }
    .open {
      flex: none;
    }
    .held {
      display: flex;
      align-items: center;
      gap: 12px;
      margin-block: 12px 0;
      margin-inline: 24px;
      padding: 12px 14px;
      border-radius: 12px;
      background: rgba(198, 240, 107, 0.08);
      border: 1px solid rgba(198, 240, 107, 0.25);
      font-size: 13px;
      color: var(--ortus-text-2);
    }
    .held span {
      flex: 1;
    }
    .held strong {
      color: var(--ortus-text);
    }
    .held button {
      block-size: 32px;
      padding-inline: 12px;
      border-radius: 8px;
      border: 1px solid var(--ortus-line-input, #333846);
      background: transparent;
      color: var(--ortus-text);
      font: 500 13px var(--ortus-font);
      cursor: pointer;
    }
    .said {
      margin: 0;
      font-size: 13px;
      color: var(--ortus-text-2);
    }
    .none {
      padding: 24px;
      color: var(--ortus-text-3);
    }
    footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-block: 16px;
      padding-inline: 24px;
      border-block-start: 1px solid var(--ortus-line);
      font-size: 14px;
    }
    footer label {
      display: flex;
      align-items: center;
      gap: 10px;
      color: var(--ortus-text-3);
      font-size: 13px;
    }
  `;

  private localize = new LocalizeController(this);
  @state() private listing: Listing | null = null;
  @state() private open = false;
  @state() private tab: Tab = "all";
  /** Invitations answered from here, by notification. */
  @state() private answered: Record<string, string> = {};
  private timer = 0;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    this.timer = window.setInterval(() => void this.load(), 30_000);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearInterval(this.timer);
  }

  /** Shown although a focus block holds it (the banner's Show). */
  @state() private showHeld = false;

  private async load(): Promise<void> {
    this.listing = await call<Listing>("GET", this.showHeld ? "/notifications?held=1" : "/notifications").catch(() => this.listing);
  }

  /** "6 messages, 2 mails" for what a focus block holds. */
  private heldWords(apps: Record<string, number>): string {
    return Object.entries(apps)
      .map(([app, count]) => t(this.localize, (app === "chat" ? "notify.held.chat" : app === "mail" ? "notify.held.mail" : "notify.held.other") as MessageKey, { count }))
      .join(", ");
  }

  private async go(item: Item, e: Event): Promise<void> {
    e.preventDefault();
    if (!item.read) await call("POST", "/notifications/read", { ids: [item.id] }).catch(() => undefined);
    location.assign(item.path);
  }

  private async dnd(on: boolean): Promise<void> {
    this.listing = await call<Listing>("PATCH", "/notifications/settings", { dnd: on }).catch(() => this.listing);
  }

  /** The title in the reader's language (a core template), or as given. */
  private titleOf(i: Item): string {
    const key = `notify.t.${i.key ?? ""}`;
    if (!i.key || !(key in en)) return i.title;
    const args: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(i.args ?? {})) if (typeof v === "string" || typeof v === "number") args[k] = v;
    return t(this.localize, key as MessageKey, args);
  }

  private detailOf(i: Item): string {
    const due = i.args?.due;
    if (typeof due === "number") return t(this.localize, "notify.d.due", { time: new Date(due).toLocaleTimeString(document.documentElement.lang || undefined, { hour: "2-digit", minute: "2-digit" }) });
    if (i.kind === "alert" && typeof i.args?.from === "string" && typeof i.args?.where === "string") return t(this.localize, "notify.d.from", { from: i.args.from, where: i.args.where });
    return i.detail || this.ago(i.at);
  }

  private ago(at: number): string {
    const minutes = Math.floor((Date.now() - at) / 60_000);
    if (minutes < 1) return t(this.localize, "notify.now");
    if (minutes < 60) return t(this.localize, "notify.minutes", { count: minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t(this.localize, "notify.hours", { count: hours });
    return new Date(at).toLocaleDateString(document.documentElement.lang || undefined, { day: "numeric", month: "short" });
  }

  /** Everything read at once. */
  private async markAll(): Promise<void> {
    await call("POST", "/notifications/read", { all: true }).catch(() => undefined);
    await this.load();
  }

  /** An invitation answered from here: the event's own answer. */
  private async answer(item: Item, answer: "accepted" | "tentative" | "declined"): Promise<void> {
    const path = item.args?.rsvp;
    if (typeof path !== "string" || !path.startsWith("/calendar/events/")) return;
    try {
      await call("POST", path, { answer });
      this.answered = { ...this.answered, [item.id]: answer };
      if (!item.read) await call("POST", "/notifications/read", { ids: [item.id] }).catch(() => undefined);
      await this.load();
    } catch {
      this.answered = { ...this.answered, [item.id]: "failed" };
    }
  }

  /** The title, with who it is from in bold. */
  private titled(i: Item) {
    const title = this.titleOf(i);
    const who = typeof i.args?.who === "string" ? i.args.who : "";
    const at = who ? title.indexOf(who) : -1;
    if (at < 0) return title;
    return html`${title.slice(0, at)}<strong class="who">${who}</strong>${title.slice(at + who.length)}`;
  }

  /** An invitation's time ("Thursday 10:00 – 11:30"). */
  private span(i: Item): string | undefined {
    const { start, end } = i.args ?? {};
    if (typeof start !== "number" || typeof end !== "number") return undefined;
    const lang = document.documentElement.lang || undefined;
    const day = new Intl.DateTimeFormat(lang, { weekday: "long" }).format(new Date(start));
    const time = (ms: number) => new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms));
    return `${day} ${time(start)} – ${time(end)}`;
  }

  private row(i: Item) {
    const rsvp = typeof i.args?.rsvp === "string";
    const done = this.answered[i.id];
    return html`<li class=${i.read ? "" : "unread"}>
      <span class="unread-dot ${i.read ? "seen" : ""}" role=${i.read ? nothing : "img"} aria-label=${i.read ? nothing : t(this.localize, "notify.unreadOne")}></span>
      <div class="body">
        <a href=${i.path} @click=${(e: Event) => this.go(i, e)}>
          <span class="line">${this.titled(i)}</span>
          <small>${[i.key === "invite" ? t(this.localize, "today.kind.invitation") : t(this.localize, `notify.kind.${i.kind}` as MessageKey), this.span(i) ?? this.detailOf(i)].join(" · ")}</small>
        </a>
        ${rsvp
          ? done === "failed"
            ? html`<p class="said" role="alert">${t(this.localize, "notify.answerFailed")}</p>`
            : done
              ? html`<p class="said" role="status">${t(this.localize, `notify.answered.${done}` as MessageKey)}</p>`
              : html`<div class="answers" role="group" aria-label=${t(this.localize, "notify.answer")}>
                  <button class="primary" @click=${() => this.answer(i, "accepted")}>${t(this.localize, "notify.accept")}</button>
                  <button @click=${() => this.answer(i, "tentative")}>${t(this.localize, "notify.maybe")}</button>
                  <button @click=${() => this.answer(i, "declined")}>${t(this.localize, "notify.decline")}</button>
                </div>`
          : nothing}
      </div>
      ${i.kind === "approval" && !i.read ? html`<a class="open" href=${i.path} @click=${(e: Event) => this.go(i, e)}>${t(this.localize, "notify.openIt")}</a>` : nothing}
    </li>`;
  }

  override render() {
    const l = this.listing;
    const unread = l?.unread ?? 0;
    const counts = l?.counts ?? {};
    const items = (l?.items ?? []).filter((i) => this.tab === "all" || i.kind === this.tab);
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const today = items.filter((i) => i.at >= midnight.getTime());
    const earlier = items.filter((i) => i.at < midnight.getTime());
    const tabs: [Tab, string, number][] = [
      ["all", t(this.localize, "notify.all"), unread],
      ["mention", t(this.localize, "notify.mentions"), counts.mention ?? 0],
      ["approval", t(this.localize, "notify.approvals"), counts.approval ?? 0],
      ["alert", t(this.localize, "notify.alerts"), counts.alert ?? 0],
    ];
    return html`
      <button class="bell" popovertarget="panel" aria-haspopup="dialog" aria-expanded=${this.open ? "true" : "false"} aria-label=${unread ? t(this.localize, "notify.unread", { count: unread }) : t(this.localize, "notify.open")}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 8 3 8H3s3-1 3-8" /><path d="M10 20a2 2 0 0 0 4 0" /></svg>
        ${unread ? html`<span class="dot" aria-hidden="true"></span>` : nothing}
      </button>
      <div id="panel" popover role="dialog" aria-label=${t(this.localize, "notify.title")} @toggle=${(e: ToggleEvent) => ((this.open = e.newState === "open"), this.open && void this.load())}>
        <header>
          <h2>${t(this.localize, "notify.title")}</h2>
          <button class="mark" ?disabled=${!unread} @click=${() => void this.markAll()}>${t(this.localize, "notify.markAll")}</button>
          <a class="gear" href="/settings#notifications" aria-label=${t(this.localize, "notify.settings")}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1" /></svg>
          </a>
        </header>
        ${l?.held
          ? html`<div class="held" role="status">
              <span
                >${t(this.localize, "notify.heldDuring", {
                  from: new Intl.DateTimeFormat(document.documentElement.lang || undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(l.held.from)),
                  to: new Intl.DateTimeFormat(document.documentElement.lang || undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(l.held.to)),
                })}
                <strong>${this.heldWords(l.held.apps)}</strong></span
              >
              <button
                @click=${() => {
                  this.showHeld = true;
                  void this.load();
                }}
              >
                ${t(this.localize, "notify.showHeld")}
              </button>
            </div>`
          : nothing}
        <div class="tabs" role="toolbar" aria-label=${t(this.localize, "notify.filter")}>
          ${tabs.map(([k, label, n]) => html`<button aria-pressed=${this.tab === k ? "true" : "false"} @click=${() => (this.tab = k)}>${label}${n ? ` ${n}` : ""}</button>`)}
        </div>
        ${items.length
          ? html`${today.length
              ? html`<h3 id="n-today">${t(this.localize, "notify.today")}</h3>
                  <ul aria-labelledby="n-today">
                    ${today.map((i) => this.row(i))}
                  </ul>`
              : nothing}
            ${earlier.length
              ? html`<h3 id="n-earlier">${t(this.localize, "notify.earlier")}</h3>
                  <ul aria-labelledby="n-earlier">
                    ${earlier.map((i) => this.row(i))}
                  </ul>`
              : nothing}`
          : html`<p class="none">${t(this.localize, "notify.none")}</p>`}
        <footer>
          <span>${l?.quiet.from && l.quiet.to ? t(this.localize, "notify.quiet", { from: l.quiet.from, to: l.quiet.to }) : t(this.localize, "notify.noQuiet")}</span>
          <label><input type="checkbox" role="switch" .checked=${l?.quiet.dnd ?? false} @change=${(e: Event) => this.dnd((e.target as HTMLInputElement).checked)} />${t(this.localize, "notify.dnd")}</label>
        </footer>
      </div>
    `;
  }
}
