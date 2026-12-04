// The Search page (Next UI, Search results board) at /search?q=: every
// result for the words, with a tab per kind and its count, When and From,
// a few of each kind under All with "Show all", a page at a time under a
// kind, and a preview of the chosen result beside the list.
import { LitElement, css, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { LocalizeController } from "@lit-material/core/localize.js";
import { call } from "../api.js";
import { t } from "../i18n.js";
import { LINE_ICONS } from "../icons.js";
import type { MessageKey } from "../locales/en.js";
import { unsafeSVG } from "lit/directives/unsafe-svg.js";
import { kindKey, pathOf, type Hit } from "./ortus-search.js";

/** The kinds, in the order of their tabs. */
const KINDS = ["mail", "chat", "drive", "people", "calendar", "docs", "tasks"];
/** Under All, this many of each kind. */
const EACH = 3;
/** Under a kind, a page of this many. */
const PAGE = 30;
const DAY = 86_400_000;

interface Answer {
  results: Hit[];
  words: string[];
  counts?: Record<string, number>;
  total?: number;
  more?: boolean;
}

function lang(): string {
  return document.documentElement.lang || "en";
}

@customElement("ortus-search-page")
export class OrtusSearchPage extends LitElement {
  static override styles = css`
    :host {
      display: block;
      padding-block: 24px 48px;
      padding-inline: 20px;
      box-sizing: border-box;
    }
    form {
      display: flex;
      align-items: center;
      gap: 10px;
      max-inline-size: 760px;
      block-size: 48px;
      padding-inline: 14px;
      box-sizing: border-box;
      border-radius: 12px;
      border: 1px solid var(--ortus-line-strong);
      background: var(--ortus-field);
      color: var(--ortus-text-3);
    }
    form:focus-within {
      border-color: var(--ortus-accent);
    }
    input {
      flex: 1;
      min-inline-size: 0;
      border: 0;
      outline: none;
      background: transparent;
      color: var(--ortus-text);
      font: 500 16px var(--ortus-font);
    }
    button.clear {
      inline-size: 32px;
      block-size: 32px;
      border: 0;
      border-radius: 8px;
      background: none;
      color: var(--ortus-text-3);
      cursor: pointer;
    }
    h1 {
      margin-block: 20px 12px;
      font-size: 22px;
      font-weight: 600;
    }
    .bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
      border-block-end: 1px solid var(--ortus-line);
      margin-block-end: 16px;
    }
    [role="tablist"] {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      flex: 1;
    }
    [role="tab"] {
      block-size: 44px;
      padding-inline: 12px;
      border: 0;
      border-block-end: 2px solid transparent;
      background: none;
      color: var(--ortus-text-3);
      font: 500 14px var(--ortus-font);
      cursor: pointer;
    }
    [role="tab"][aria-selected="true"] {
      color: var(--ortus-text);
      border-block-end-color: var(--ortus-accent);
      font-weight: 600;
    }
    label {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      color: var(--ortus-text-3);
    }
    select {
      block-size: 36px;
      padding-inline: 8px;
      border-radius: 8px;
      border: 1px solid var(--ortus-line-input);
      background: var(--ortus-field);
      color: var(--ortus-text);
      font: 14px var(--ortus-font);
    }
    .panes {
      display: flex;
      flex-wrap: wrap;
      gap: 20px;
      align-items: flex-start;
    }
    .list {
      flex: 999 1 520px;
      min-inline-size: 0;
      display: flex;
      flex-direction: column;
      gap: 20px;
    }
    section {
      background: var(--ortus-surface);
      border: 1px solid var(--ortus-line);
      border-radius: 16px;
      padding: 8px;
    }
    h2 {
      margin: 0;
      padding-block: 10px 6px;
      padding-inline: 12px;
      font-size: 12px;
      font-weight: 600;
      color: var(--ortus-text-3);
      text-transform: uppercase;
      letter-spacing: 0.06em;
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    a.row {
      display: flex;
      align-items: center;
      gap: 12px;
      padding-block: 12px;
      padding-inline: 12px;
      border-radius: 12px;
      color: inherit;
      text-decoration: none;
    }
    a.row:hover {
      background: var(--ortus-hover);
    }
    a.row[aria-current="true"] {
      background: var(--ortus-current);
    }
    a:focus-visible,
    button:focus-visible,
    select:focus-visible {
      outline: 2px solid var(--ortus-accent);
      outline-offset: 2px;
    }
    .badge {
      inline-size: 36px;
      block-size: 36px;
      flex: none;
      border-radius: 10px;
      background: #1d2130;
      color: var(--ortus-accent);
      display: flex;
      align-items: center;
      justify-content: center;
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
    time {
      font-size: 13px;
      color: var(--ortus-text-3);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    mark {
      background: rgba(79, 209, 197, 0.2);
      color: var(--ortus-text);
      border-radius: 3px;
    }
    .all {
      display: inline-block;
      margin-block: 4px 6px;
      margin-inline: 12px;
      padding: 6px 0;
      border: 0;
      background: none;
      color: var(--ortus-accent);
      font: 500 14px var(--ortus-font);
      cursor: pointer;
    }
    aside {
      flex: 1 1 340px;
      min-inline-size: 0;
      position: sticky;
      inset-block-start: 16px;
      background: var(--ortus-surface);
      border: 1px solid var(--ortus-line);
      border-radius: 16px;
      padding: 20px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    aside h2 {
      padding: 0;
    }
    aside h3 {
      margin: 0;
      font-size: 18px;
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    aside p {
      margin: 0;
      color: var(--ortus-text-2);
      font-size: 14px;
      line-height: 1.5;
      overflow-wrap: anywhere;
    }
    aside .open {
      align-self: flex-start;
      display: inline-flex;
      align-items: center;
      block-size: 40px;
      padding-inline: 16px;
      border-radius: 10px;
      background: var(--ortus-accent);
      color: var(--ortus-bg);
      font-weight: 600;
      font-size: 14px;
      text-decoration: none;
    }
    .none {
      margin: 0;
      padding: 16px;
      color: var(--ortus-text-3);
    }
    @media (max-width: 720px) {
      :host {
        padding-block: 16px 32px;
        padding-inline: 16px;
      }
      aside {
        position: static;
      }
      time {
        display: none;
      }
    }
  `;

  private readonly localize = new LocalizeController(this);
  @state() private text = new URLSearchParams(location.search).get("q") ?? "";
  @state() private kind = new URLSearchParams(location.search).get("kind") ?? "";
  @state() private when = new URLSearchParams(location.search).get("when") ?? "";
  @state() private from = "";
  @state() private answer: Answer | undefined;
  @state() private failed = false;
  @state() private chosen: Hit | undefined;
  @state() private loadingMore = false;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.run();
  }

  private since(): number | undefined {
    return this.when === "week" ? Date.now() - 7 * DAY : this.when === "month" ? Date.now() - 31 * DAY : undefined;
  }

  private query(): string {
    return [this.text.trim(), this.from ? `from:${this.from.split(/\s+/)[0]}` : ""].filter(Boolean).join(" ");
  }

  private url(offset = 0): string {
    const since = this.since();
    const limit = this.kind ? PAGE : 100;
    return `/search?q=${encodeURIComponent(this.query())}&counts=1&limit=${limit}${this.kind ? `&app=${this.kind}` : ""}${since ? `&since=${since}` : ""}${offset ? `&offset=${offset}` : ""}`;
  }

  private async run(): Promise<void> {
    const params = new URLSearchParams();
    if (this.text.trim()) params.set("q", this.text.trim());
    if (this.kind) params.set("kind", this.kind);
    if (this.when) params.set("when", this.when);
    history.replaceState(null, "", `/search${params.size ? `?${params}` : ""}`);
    this.failed = false;
    if (!this.text.trim()) {
      this.answer = undefined;
      return;
    }
    try {
      this.answer = await call<Answer>("GET", this.url());
      this.chosen = undefined;
    } catch {
      this.failed = true;
    }
  }

  private async more(): Promise<void> {
    if (!this.answer) return;
    this.loadingMore = true;
    try {
      const next = await call<Answer>("GET", this.url(this.answer.results.length));
      this.answer = { ...this.answer, results: [...this.answer.results, ...next.results] };
    } finally {
      this.loadingMore = false;
    }
  }

  private marked(text: string) {
    const words = this.answer?.words ?? [];
    if (!words.length) return text;
    const pattern = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "giu");
    return text.split(pattern).map((part, i) => (i % 2 ? html`<mark>${part}</mark>` : part));
  }

  private when_(ms: number): string {
    if (!ms) return "";
    return new Intl.DateTimeFormat(lang(), { day: "numeric", month: "short", year: new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : "numeric" }).format(new Date(ms));
  }

  private row(h: Hit) {
    const icon = LINE_ICONS[h.app] ?? LINE_ICONS.search!;
    const chosen = this.chosen === h;
    return html`<li>
      <a
        class="row"
        href=${pathOf(h)}
        aria-current=${chosen ? "true" : "false"}
        @click=${(e: MouseEvent) => {
          // A plain click shows it beside the list; with a key held it opens.
          if (e.metaKey || e.ctrlKey || e.shiftKey) return;
          e.preventDefault();
          this.chosen = h;
        }}
        @dblclick=${() => location.assign(pathOf(h))}
      >
        <span class="badge" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${unsafeSVG(icon)}</svg></span>
        <span class="text">
          <strong>${this.marked(h.title || h.snippet)}</strong>
          <small>${t(this.localize, kindKey(h))}${h.meta.from ? html` · ${this.marked(h.meta.from)}` : nothing}${h.title && h.snippet ? html` · ${this.marked(h.snippet)}` : nothing}</small>
        </span>
        <time>${this.when_(h.at)}</time>
      </a>
    </li>`;
  }

  private choose(kind: string): void {
    this.kind = kind;
    void this.run();
  }

  override render() {
    const a = this.answer;
    const counts = a?.counts ?? {};
    const kinds = KINDS.filter((k) => counts[k]);
    const total = a?.total ?? 0;
    const senders = [...new Set((a?.results ?? []).map((h) => h.meta.from).filter((f): f is string => !!f))].slice(0, 20);
    return html`
      <form
        role="search"
        @submit=${(e: Event) => {
          e.preventDefault();
          void this.run();
        }}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">${unsafeSVG(LINE_ICONS.search!)}</svg>
        <input type="search" .value=${this.text} aria-label=${t(this.localize, "search.title")} placeholder=${t(this.localize, "search.placeholder")} @input=${(e: Event) => (this.text = (e.target as HTMLInputElement).value)} />
        ${this.text
          ? html`<button
              type="button"
              class="clear"
              aria-label=${t(this.localize, "search.clear")}
              @click=${() => {
                this.text = "";
                void this.run();
                this.renderRoot.querySelector("input")?.focus();
              }}
            >
              ✕
            </button>`
          : nothing}
      </form>
      ${!this.text.trim()
        ? html`<p class="none">${t(this.localize, "search.pageHint")}</p>`
        : this.failed
          ? html`<p class="none" role="alert">${t(this.localize, "search.failed")}</p>`
          : !a
            ? html`<p class="none" role="status" aria-busy="true"></p>`
            : html`
                <h1>${a.more ? t(this.localize, "search.resultsFor", { count: total, what: this.text.trim() }).replace(String(total), `${total}+`) : t(this.localize, "search.resultsFor", { count: total, what: this.text.trim() })}</h1>
                <div class="bar">
                  <div role="tablist" aria-label=${t(this.localize, "search.kinds")}>
                    <button role="tab" aria-selected=${this.kind ? "false" : "true"} @click=${() => this.choose("")}>${t(this.localize, "search.all")} ${total}</button>
                    ${kinds.map((k) => html`<button role="tab" aria-selected=${this.kind === k ? "true" : "false"} @click=${() => this.choose(k)}>${t(this.localize, `search.tab.${k}` as MessageKey)} ${counts[k]}</button>`)}
                  </div>
                  <label
                    >${t(this.localize, "search.when")}
                    <select
                      @change=${(e: Event) => {
                        this.when = (e.target as HTMLSelectElement).value;
                        void this.run();
                      }}
                    >
                      <option value="" ?selected=${!this.when}>${t(this.localize, "search.anyTime")}</option>
                      <option value="week" ?selected=${this.when === "week"}>${t(this.localize, "search.pastWeek")}</option>
                      <option value="month" ?selected=${this.when === "month"}>${t(this.localize, "search.pastMonth")}</option>
                    </select>
                  </label>
                  ${senders.length || this.from
                    ? html`<label
                        >${t(this.localize, "search.from")}
                        <select
                          @change=${(e: Event) => {
                            this.from = (e.target as HTMLSelectElement).value;
                            void this.run();
                          }}
                        >
                          <option value="" ?selected=${!this.from}>${t(this.localize, "search.anyone")}</option>
                          ${(this.from && !senders.includes(this.from) ? [this.from, ...senders] : senders).map((s) => html`<option value=${s} ?selected=${this.from === s}>${s}</option>`)}
                        </select>
                      </label>`
                    : nothing}
                </div>
                <div class="panes">
                  <div class="list">
                    ${!a.results.length
                      ? html`<p class="none" role="status">${t(this.localize, "search.nothing")}</p>`
                      : this.kind
                        ? html`<section aria-label=${t(this.localize, `search.tab.${this.kind}` as MessageKey)}>
                            <ul>
                              ${a.results.map((h) => this.row(h))}
                            </ul>
                            ${a.results.length < (counts[this.kind] ?? 0)
                              ? html`<button class="all" ?disabled=${this.loadingMore} @click=${() => void this.more()}>${t(this.localize, "search.showMore")}</button>`
                              : nothing}
                          </section>`
                        : kinds.map((k) => {
                            const hits = a.results.filter((h) => h.app === k);
                            if (!hits.length) return nothing;
                            return html`<section aria-labelledby=${`kind-${k}`}>
                              <h2 id=${`kind-${k}`}>${t(this.localize, `search.tab.${k}` as MessageKey)}</h2>
                              <ul>
                                ${hits.slice(0, EACH).map((h) => this.row(h))}
                              </ul>
                              ${(counts[k] ?? 0) > EACH ? html`<button class="all" @click=${() => this.choose(k)}>${t(this.localize, "search.showAll", { count: counts[k] ?? 0 })}</button>` : nothing}
                            </section>`;
                          })}
                  </div>
                  <aside aria-labelledby="preview">
                    <h2 id="preview">${t(this.localize, "search.preview")}</h2>
                    ${this.chosen
                      ? html`<h3>${this.chosen.title || this.chosen.snippet}</h3>
                          <p>${t(this.localize, kindKey(this.chosen))}${this.chosen.meta.from ? ` · ${this.chosen.meta.from}` : ""}${this.chosen.at ? ` · ${this.when_(this.chosen.at)}` : ""}</p>
                          ${this.chosen.snippet && this.chosen.title ? html`<p>${this.marked(this.chosen.snippet)}</p>` : nothing}
                          <a class="open" href=${pathOf(this.chosen)}>${t(this.localize, "search.openIt")}</a>`
                      : html`<p>${t(this.localize, "search.choose")}</p>`}
                  </aside>
                </div>
              `}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ortus-search-page": OrtusSearchPage;
  }
}
