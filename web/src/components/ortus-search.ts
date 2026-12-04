// The command bar (Next UI, ⌘K board): Ctrl K or ⌘K anywhere in the shell
// (unless the open app uses it itself), or the top bar's button. Actions
// first (what can be done with what was typed: a call in a room found,
// a mail or a meeting with a person found, a mail about the words), then
// what was found across mail, chat, files, people, events, documents and
// tasks, newest first. ⌘↵ (Ctrl Enter) opens every result on the Search
// page. The keyboard moves through both lists.
import { LitElement, css, html, nothing } from "lit";
import { customElement, query, state } from "lit/decorators.js";
import { LocalizeController } from "@lit-material/core/localize.js";
import { call } from "../api.js";
import { t } from "../i18n.js";
import { LINE_ICONS } from "../icons.js";
import type { MessageKey } from "../locales/en.js";
import { unsafeSVG } from "lit/directives/unsafe-svg.js";

export interface Hit {
  app: string;
  id: string;
  title: string;
  snippet: string;
  meta: { path?: string; from?: string; size?: number; mime?: string; start?: number; kind?: string; email?: string; due?: number };
  at: number;
}

interface Action {
  key: MessageKey;
  args?: Record<string, string>;
  detail?: string;
  icon: string;
  path: string;
}

/** How many results the bar shows; the rest are on the Search page. */
const FOUND = 8;

function lang(): string {
  return document.documentElement.lang || "en";
}

/** Where a result opens. */
export function pathOf(h: Hit): string {
  return h.meta.path ?? `/${h.app}`;
}

/** A chat result's room, from its path. */
function roomOf(h: Hit): string | undefined {
  return h.app === "chat" ? (new URLSearchParams(pathOf(h).split("?")[1] ?? "").get("room") ?? undefined) : undefined;
}

/** The kind's word for a result: a sheet among files, a document. */
export function kindKey(h: Hit): MessageKey {
  return `search.kind.${h.app}` as MessageKey;
}

@customElement("ortus-search")
export class OrtusSearch extends LitElement {
  static override styles = css`
    dialog {
      inline-size: min(680px, calc(100vw - 32px));
      max-block-size: calc(100dvh - 160px);
      margin-block-start: 120px;
      padding: 0;
      border-radius: 20px;
      border: 1px solid rgba(255, 255, 255, 0.09);
      background: rgba(24, 27, 39, 0.92);
      box-shadow:
        inset 0 1px 0 rgba(255, 255, 255, 0.07),
        0 30px 80px rgba(0, 0, 0, 0.55);
      backdrop-filter: blur(20px);
      color: var(--ortus-text);
      overflow: hidden;
    }
    dialog[open] {
      display: flex;
      flex-direction: column;
    }
    dialog::backdrop {
      background: rgba(5, 6, 10, 0.55);
      backdrop-filter: blur(2px);
    }
    @media (prefers-reduced-transparency: reduce) {
      dialog {
        background: #181b27;
        backdrop-filter: none;
      }
      dialog::backdrop {
        backdrop-filter: none;
      }
    }
    @media (max-width: 720px) {
      dialog {
        margin-block-start: 16px;
        max-block-size: calc(100dvh - 32px);
      }
    }
    .q {
      display: flex;
      align-items: center;
      gap: 12px;
      padding-block: 16px;
      padding-inline: 20px;
      border-block-end: 1px solid rgba(255, 255, 255, 0.07);
      color: var(--ortus-text-3);
    }
    input {
      flex: 1;
      min-inline-size: 0;
      background: transparent;
      border: 0;
      outline: none;
      color: var(--ortus-text);
      font: 500 18px var(--ortus-font);
    }
    input::placeholder {
      color: var(--ortus-text-3);
    }
    kbd {
      font: 12px var(--ortus-font);
      color: var(--ortus-text-2);
      border: 1px solid var(--ortus-line-input);
      border-radius: 6px;
      padding: 2px 6px;
    }
    .results {
      flex: 1;
      overflow: auto;
      padding-block: 8px 12px;
      padding-inline: 8px;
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
      display: grid;
      gap: 2px;
    }
    a {
      display: flex;
      align-items: center;
      gap: 12px;
      padding-block: 10px;
      padding-inline: 12px;
      border-radius: 12px;
      color: var(--ortus-text);
      text-decoration: none;
    }
    a.action {
      padding-block: 12px;
    }
    a:hover {
      background: rgba(255, 255, 255, 0.04);
    }
    a[aria-current="true"] {
      background: var(--ortus-accent-soft);
    }
    a:focus-visible {
      outline: 2px solid var(--ortus-accent);
      outline-offset: -2px;
    }
    .icon {
      inline-size: 32px;
      block-size: 32px;
      flex: none;
      border-radius: 9px;
      background: #1d2130;
      color: var(--ortus-accent);
      display: flex;
      align-items: center;
      justify-content: center;
    }
    a[aria-current="true"] .icon {
      background: var(--ortus-accent);
      color: var(--ortus-bg);
    }
    .text {
      flex: 1;
      min-inline-size: 0;
      display: flex;
      flex-direction: column;
    }
    .text strong {
      font-size: 15px;
      font-weight: 500;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .text small,
    .side {
      font-size: 13px;
      color: var(--ortus-text-3);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    a[aria-current="true"] .text small {
      color: #b8c2e8;
    }
    .kind {
      inline-size: 72px;
      flex: none;
      font-size: 12px;
      color: var(--ortus-text-2);
    }
    .kind[data-app="mail"],
    .kind[data-app="calendar"] {
      color: var(--ortus-accent);
    }
    .kind[data-app="chat"] {
      color: var(--ortus-lime);
    }
    .kind[data-app="drive"],
    .kind[data-app="docs"] {
      color: var(--ortus-teal);
    }
    .kind[data-app="tasks"] {
      color: var(--ortus-orange);
    }
    .side {
      max-inline-size: 40%;
      flex: none;
    }
    mark {
      background: rgba(79, 209, 197, 0.2);
      color: var(--ortus-text);
      border-radius: 3px;
    }
    footer {
      display: flex;
      flex-wrap: wrap;
      gap: 16px;
      padding-block: 10px;
      padding-inline: 20px;
      border-block-start: 1px solid rgba(255, 255, 255, 0.07);
      font-size: 12px;
      color: var(--ortus-text-3);
    }
    footer kbd {
      border: 0;
      padding: 0;
    }
    footer a.all {
      display: inline;
      padding: 0;
      border-radius: 4px;
      color: var(--ortus-text-2);
    }
    footer .scope {
      margin-inline-start: auto;
    }
    .none {
      margin: 0;
      padding-block: 16px;
      padding-inline: 12px;
      color: var(--ortus-text-3);
      font-size: 14px;
    }
    @media (max-width: 720px) {
      .kind,
      .side,
      footer .scope {
        display: none;
      }
    }
  `;

  private readonly localize = new LocalizeController(this);
  @state() private text = "";
  @state() private hits: Hit[] = [];
  @state() private searched = false;
  @state() private at = 0;
  @state() private words: string[] = [];
  @query("dialog") private dialog!: HTMLDialogElement;
  @query("input") private input!: HTMLInputElement;
  private timer = 0;
  private asked = 0;

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", this.onKey);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.onKey);
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    if (!((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k")) return;
    // After the app's own handlers: an app that uses Ctrl K keeps it.
    queueMicrotask(() => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      this.show();
    });
  };

  /** Opens the command bar (also from the top bar's button). */
  show(): void {
    if (this.dialog.open) return;
    this.dialog.showModal();
    this.input.focus();
    this.input.select();
  }

  private ask(): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.run(), 150);
  }

  private async run(): Promise<void> {
    const q = this.text.trim();
    const ticket = ++this.asked;
    if (!q) {
      this.hits = [];
      this.words = [];
      this.searched = false;
      return;
    }
    try {
      const r = await call<{ results: Hit[]; words: string[] }>("GET", `/search?q=${encodeURIComponent(q)}&limit=24`);
      if (ticket !== this.asked) return;
      this.hits = r.results;
      this.words = r.words ?? [];
    } catch {
      if (ticket === this.asked) this.hits = [];
    }
    if (ticket === this.asked) {
      this.searched = true;
      this.at = 0;
    }
  }

  /** What can be done with what was typed and found, best first. */
  private actions(): Action[] {
    const q = this.text.trim();
    if (!q) return [];
    const out: Action[] = [];
    const seen = new Set<string>();
    for (const h of this.hits) {
      const room = roomOf(h);
      if (room && h.title && !seen.has(`room:${room}`)) {
        seen.add(`room:${room}`);
        out.push({ key: "search.callIn", args: { room: h.title }, icon: "calls", path: `/calls?room=${encodeURIComponent(room)}` });
        out.push({ key: "search.openRoom", args: { room: h.title }, icon: "chat", path: `/chat?room=${encodeURIComponent(room)}` });
      }
      if (h.app === "people" && h.meta.email && !seen.has(`person:${h.meta.email}`)) {
        seen.add(`person:${h.meta.email}`);
        out.push({ key: "search.writeTo", args: { name: h.title }, icon: "mail", path: `/mail/compose?to=${encodeURIComponent(h.meta.email)}` });
        out.push({ key: "search.bookWith", args: { name: h.title }, icon: "calendar", path: `/calendar?new=1&with=${encodeURIComponent(h.meta.email)}` });
      }
    }
    const from = /from:(\S+)/i.exec(q)?.[1];
    if (from && !out.some((a) => a.key === "search.bookWith")) {
      out.push({ key: "search.bookWith", args: { name: from.charAt(0).toUpperCase() + from.slice(1) }, icon: "calendar", path: "/calendar" });
    }
    const plain = q.replace(/\S+:\S+/g, "").trim();
    out.push({ key: "search.writeAbout", args: { what: plain || q }, icon: "mail", path: `/mail/compose?subject=${encodeURIComponent(plain)}` });
    return out.slice(0, 4);
  }

  private everything(): string {
    return `/search?q=${encodeURIComponent(this.text.trim())}`;
  }

  /** Everything the keyboard moves through, in order. */
  private targets(): string[] {
    return [...this.actions().map((a) => a.path), ...this.hits.slice(0, FOUND).map(pathOf)];
  }

  private go(path: string): void {
    this.dialog.close();
    const app = (p: string) => p.split(/[/?#]/)[1] ?? "";
    // Within the open app it moves itself; another app is a new page.
    if (app(path) !== app(location.pathname) || app(path) === "search") {
      location.assign(path);
      return;
    }
    history.pushState(null, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }

  private onInputKey(e: KeyboardEvent): void {
    const all = this.targets();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      this.at = Math.min(all.length - 1, this.at + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      this.at = Math.max(0, this.at - 1);
    } else if (e.key === "Escape") {
      // One press closes, rather than first emptying the field.
      e.preventDefault();
      this.dialog.close();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if ((e.metaKey || e.ctrlKey) && this.text.trim()) {
        this.go(this.everything());
        return;
      }
      const target = all[this.at];
      if (target) this.go(target);
    }
  }

  /** The words found, marked. */
  private marked(text: string) {
    if (!this.words.length) return text;
    const pattern = new RegExp(`(${this.words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "giu");
    return text.split(pattern).map((part, i) => (i % 2 ? html`<mark>${part}</mark>` : part));
  }

  private side(h: Hit): string {
    const d = new Date(h.at);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const when = !h.at
      ? ""
      : h.at >= today.getTime()
        ? new Intl.DateTimeFormat(lang(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d)
        : new Intl.DateTimeFormat(lang(), { day: "numeric", month: "short" }).format(d);
    if (h.app === "people") return h.meta.email ?? "";
    return [h.meta.from, when].filter(Boolean).join(" · ");
  }

  override render() {
    const actions = this.actions();
    const found = this.hits.slice(0, FOUND);
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    let index = -1;
    const next = () => ++index;
    const icon = (id: string) => html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${unsafeSVG(LINE_ICONS[id] ?? "")}</svg>`;
    return html`<dialog aria-label=${t(this.localize, "search.title")} @close=${() => (this.at = 0)}>
      <div class="q">
        ${icon("search")}
        <input type="search" .value=${this.text} placeholder=${t(this.localize, "search.placeholder")} aria-label=${t(this.localize, "search.title")} @input=${(e: Event) => ((this.text = (e.target as HTMLInputElement).value), this.ask())} @keydown=${this.onInputKey} />
        <kbd>esc</kbd>
      </div>
      <div class="results">
        ${!this.text.trim() ? html`<p class="none">${t(this.localize, "search.hint")}</p>` : nothing}
        ${actions.length
          ? html`<h2 id="actions">${t(this.localize, "search.actions")}</h2>
              <ul aria-labelledby="actions">
                ${actions.map((a) => {
                  const i = next();
                  return html`<li>
                    <a class="action" href=${a.path} aria-current=${i === this.at ? "true" : "false"} @click=${(e: Event) => (e.preventDefault(), this.go(a.path))}>
                      <span class="icon">${icon(a.icon)}</span>
                      <span class="text"><strong>${t(this.localize, a.key, a.args)}</strong></span>
                      ${i === this.at ? html`<kbd aria-hidden="true">↵</kbd>` : nothing}
                    </a>
                  </li>`;
                })}
              </ul>`
          : nothing}
        ${this.text.trim() && this.searched && !found.length ? html`<p class="none" role="status">${t(this.localize, "search.nothing")}</p>` : nothing}
        ${found.length
          ? html`<h2 id="found">${t(this.localize, "search.found")}</h2>
              <ul aria-labelledby="found">
                ${found.map((h) => {
                  const i = next();
                  return html`<li>
                    <a href=${pathOf(h)} aria-current=${i === this.at ? "true" : "false"} @click=${(e: Event) => (e.preventDefault(), this.go(pathOf(h)))}>
                      <span class="kind" data-app=${h.app}>${t(this.localize, kindKey(h))}</span>
                      <span class="text"><strong>${this.marked(h.title || h.snippet)}</strong>${h.title && h.snippet ? html`<small>${this.marked(h.snippet)}</small>` : nothing}</span>
                      <span class="side">${this.side(h)}</span>
                    </a>
                  </li>`;
                })}
              </ul>`
          : nothing}
      </div>
      <footer>
        <span>${t(this.localize, "search.move")}</span>
        <span>${t(this.localize, "search.open")}</span>
        ${this.text.trim()
          ? html`<a class="all" href=${this.everything()} @click=${(e: Event) => (e.preventDefault(), this.go(this.everything()))}><kbd>${mac ? "⌘↵" : "Ctrl ↵"}</kbd> ${t(this.localize, "search.allHint")}</a>`
          : nothing}
        <span class="scope">${t(this.localize, "search.scope")}</span>
      </footer>
    </dialog>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ortus-search": OrtusSearch;
  }
}
