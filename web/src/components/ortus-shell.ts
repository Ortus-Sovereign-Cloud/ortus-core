import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { unsafeSVG } from "lit/directives/unsafe-svg.js";
import { LocalizeController } from "@lit-material/core/localize.js";
import { installedApps, setPlace, signOut, site, type InstalledApp, type Me, type Site } from "../api.js";
import { LOCALES, setLocale, appName, t } from "../i18n.js";
import { LINE_ICONS } from "../icons.js";
import type { MessageKey } from "../locales/en.js";
import "./ortus-app-switcher.js";
import "./ortus-admin.js";
import "./ortus-search.js";
import "./ortus-search-page.js";
import "./ortus-settings.js";
import "./ortus-welcome.js";
import "./ortus-security.js";
import "./ortus-notifications.js";
import "./ortus-avatar.js";
import "./ortus-today.js";
import "./ortus-phone-link.js";
import "./ortus-step-up.js";

/** How many apps the rail shows before "All apps". */
const RAIL_APPS = 8;
/** How many apps a phone's bar shows besides Today and All apps. */
const BAR_APPS = 3;

/**
 * The frame every Ortus screen sits in (Next UI): the rail of icons along
 * the inline start edge, the glass top bar (the organisation, the command
 * bar, the bell, the language, the account) and the current screen under
 * it. Under 720 px wide (a phone) the rail floats along the bottom as a
 * glass bar, and an app gets the height between the bars as
 * --ortus-screen.
 */

@customElement("ortus-shell")
export class OrtusShell extends LitElement {
  static override styles = [
    css`
      .disconnected {
        margin: 0;
        padding: 8px 16px;
        background: var(--ortus-surface);
        color: var(--ortus-text-2);
        border-block-end: 1px solid var(--ortus-line-strong);
        font-size: 14px;
      }
    :host {
      --ortus-top: 74px;
      --ortus-screen: calc(100dvh - var(--ortus-top));
      display: flex;
      block-size: 100dvh;
      background: var(--ortus-bg);
      color: var(--ortus-text);
    }
    .skip {
      position: absolute;
      inset-inline-start: 80px;
      inset-block-start: -48px;
      z-index: 10;
      padding: 10px 14px;
      border-radius: 10px;
      background: var(--ortus-accent);
      color: var(--ortus-bg);
      font-weight: 600;
      text-decoration: none;
    }
    .skip:focus {
      inset-block-start: 8px;
    }
    /* The rail: the logo, Today and the apps as icons, Admin and All
       apps at its foot. Each name shows beside its icon on hover and
       focus, and is the link's accessible name. */
    nav {
      flex: 0 0 72px;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6px;
      padding-block: 16px;
      box-sizing: border-box;
      background: var(--ortus-bg-rail);
      border-inline-end: 1px solid var(--ortus-line);
    }
    .home {
      inline-size: 40px;
      block-size: 40px;
      margin-block-end: 14px;
      border-radius: 10px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .item {
      position: relative;
      inline-size: 44px;
      block-size: 44px;
      flex: none;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 2px;
      border-radius: 12px;
      border: 0;
      background: none;
      color: var(--ortus-text-4, #6b7182);
      font: inherit;
      font-size: 11px;
      text-decoration: none;
      cursor: pointer;
    }
    .item:hover {
      background: var(--ortus-hover);
      color: var(--ortus-text);
    }
    .item[aria-current="page"] {
      background: var(--ortus-current, #1a1d29);
      color: var(--ortus-text);
    }
    .letter {
      font-size: 15px;
      font-weight: 600;
    }
    /* The name: a tooltip beside the rail on a computer, a caption under
       the icon on a phone's bar. */
    .item .label {
      position: absolute;
      inset-inline-start: calc(100% + 10px);
      inset-block-start: 50%;
      translate: 0 -50%;
      z-index: 20;
      padding: 6px 10px;
      border-radius: 8px;
      background: var(--ortus-surface-raised, #1c1f2c);
      border: 1px solid var(--ortus-glass-line);
      color: var(--ortus-text);
      font-size: 13px;
      font-weight: 500;
      white-space: nowrap;
      pointer-events: none;
      opacity: 0;
      transition: opacity calc(120ms * var(--ortus-motion, 1));
    }
    .item:hover .label,
    .item:focus-visible .label {
      opacity: 1;
    }
    a:focus-visible,
    button:focus-visible {
      outline: 2px solid var(--ortus-accent);
      outline-offset: 2px;
    }
    .spacer {
      flex: 1;
    }
    .column {
      flex: 1;
      min-inline-size: 0;
      display: flex;
      flex-direction: column;
    }
    /* The top bar: the organisation, the command bar's button, the bell,
       the language and the account. */
    .top {
      flex: none;
      margin-block: 14px 0;
      margin-inline: 20px;
      padding-block: 10px;
      padding-inline: 14px;
      min-block-size: 60px;
      box-sizing: border-box;
      border-radius: 16px;
      background: var(--ortus-glass);
      border: 1px solid var(--ortus-glass-line);
      box-shadow: var(--ortus-glass-shadow);
      backdrop-filter: blur(16px);
      display: flex;
      align-items: center;
      gap: 12px;
      position: relative;
      z-index: 5;
    }
    .org {
      font-size: 15px;
      font-weight: 600;
      letter-spacing: -0.01em;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      min-inline-size: 0;
    }
    .date {
      font-size: 13px;
      color: var(--ortus-text-3);
      white-space: nowrap;
    }
    .find {
      margin-inline-start: auto;
      flex: 0 1 420px;
      min-inline-size: 220px;
      display: flex;
      align-items: center;
      gap: 10px;
      block-size: 40px;
      padding-inline: 12px;
      box-sizing: border-box;
      border-radius: 10px;
      border: 1px solid var(--ortus-line-strong);
      background: var(--ortus-field, #0e1016);
      color: var(--ortus-text-3);
      font: inherit;
      font-size: 14px;
      text-align: start;
      cursor: text;
    }
    .find:hover {
      border-color: var(--ortus-line-input);
      color: var(--ortus-text-2);
    }
    .find span {
      flex: 1;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    kbd {
      font: 12px var(--ortus-font);
      color: var(--ortus-text-2);
      border: 1px solid var(--ortus-line-input);
      border-radius: 6px;
      padding: 2px 6px;
    }
    .round {
      inline-size: 40px;
      block-size: 40px;
      flex: none;
      border-radius: 10px;
      border: 1px solid var(--ortus-line-strong);
      background: transparent;
      color: var(--ortus-text-2);
      font: inherit;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
    }
    .round:hover,
    .round[aria-expanded="true"] {
      background: var(--ortus-hover);
      color: var(--ortus-text);
    }
    .code {
      font-size: 12px;
      font-weight: 600;
      text-transform: uppercase;
    }
    .me {
      inline-size: 40px;
      block-size: 40px;
      flex: none;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: none;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
    }
    [popover] {
      position: fixed;
      inset: auto;
      inset-block-start: 80px;
      inset-inline-end: 20px;
      margin: 0;
      min-inline-size: 180px;
      padding: 6px;
      border-radius: 14px;
      border: 1px solid var(--ortus-line-strong);
      background: var(--ortus-surface);
      color: var(--ortus-text);
      box-shadow: 0 30px 80px rgba(0, 0, 0, 0.6);
    }
    #account {
      min-inline-size: 260px;
    }
    .who {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 10px 12px 14px;
      border-block-end: 1px solid var(--ortus-line);
      margin-block-end: 6px;
    }
    .who div {
      display: flex;
      flex-direction: column;
      min-inline-size: 0;
    }
    .who strong {
      font-size: 15px;
    }
    .who small {
      color: var(--ortus-text-2);
      font-size: 13px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .who .role {
      color: var(--ortus-text-3);
      font-size: 12px;
    }
    [role="menuitem"] {
      display: flex;
      align-items: center;
      inline-size: 100%;
      block-size: 40px;
      padding-inline: 12px;
      box-sizing: border-box;
      border: 0;
      border-radius: 10px;
      background: none;
      color: inherit;
      font: inherit;
      font-size: 14px;
      text-align: start;
      text-decoration: none;
      cursor: pointer;
    }
    [role="menuitem"]:hover,
    [role="menuitem"]:focus-visible {
      background: var(--ortus-hover);
    }
    [role="menuitem"].out {
      color: var(--ortus-red);
    }
    [role="menuitemradio"] {
      display: flex;
      align-items: center;
      gap: 10px;
      inline-size: 100%;
      block-size: 40px;
      padding-inline: 12px;
      box-sizing: border-box;
      border: 0;
      border-radius: 10px;
      background: none;
      color: inherit;
      font: inherit;
      font-size: 14px;
      text-align: start;
      cursor: pointer;
    }
    [role="menuitemradio"]:hover {
      background: var(--ortus-hover);
    }
    [role="menuitemradio"][aria-checked="true"] {
      color: var(--ortus-accent);
      font-weight: 600;
    }
    main {
      flex: 1;
      min-block-size: 0;
      overflow: auto;
    }
    /* A phone: the rail floats along the bottom as a glass bar with
       Today, the first apps and All apps, each with its name under it;
       the top bar keeps the organisation, a search button, the bell and
       the account. */
    @media (max-width: 720px) {
      :host {
        --ortus-top: 60px;
        --ortus-bar: calc(96px + env(safe-area-inset-bottom, 0px));
        --ortus-screen: calc(100dvh - var(--ortus-top) - var(--ortus-bar));
      }
      nav {
        position: fixed;
        z-index: 6;
        inset-inline: 12px;
        inset-block-end: calc(12px + env(safe-area-inset-bottom, 0px));
        block-size: 72px;
        flex-direction: row;
        justify-content: space-around;
        gap: 0;
        padding-block: 0;
        padding-inline: 6px;
        border: 1px solid var(--ortus-glass-line);
        border-radius: 26px;
        background: var(--ortus-glass-strong);
        box-shadow: var(--ortus-glass-shadow);
        backdrop-filter: blur(16px);
      }
      main {
        padding-block-end: var(--ortus-bar);
      }
      .home,
      .spacer,
      .item.extra {
        display: none;
      }
      .item {
        flex: 1 1 0;
        inline-size: auto;
        min-inline-size: 44px;
        max-inline-size: 76px;
        block-size: 60px;
        border-radius: 16px;
        color: var(--ortus-text-3);
      }
      .item[aria-current="page"] {
        background: var(--ortus-accent-soft);
        color: var(--ortus-accent-text, #dfe5ff);
      }
      .item .label {
        position: static;
        translate: none;
        padding: 0;
        border: 0;
        background: none;
        color: inherit;
        font-size: 11px;
        font-weight: 600;
        opacity: 1;
        max-inline-size: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .top {
        margin-block-start: 8px;
        margin-inline: 8px;
        padding-block: 6px;
        padding-inline: 12px;
        min-block-size: 52px;
        gap: 8px;
      }
      .date,
      .find span,
      .find kbd {
        display: none;
      }
      .find {
        flex: none;
        min-inline-size: 0;
        inline-size: 40px;
        justify-content: center;
        padding: 0;
        cursor: pointer;
      }
      [popover] {
        inset-inline: 8px;
        inset-block-start: 64px;
        max-inline-size: calc(100vw - 16px);
        box-sizing: border-box;
      }
      .skip {
        inset-inline-start: 8px;
      }
    }
    /* 320 px (a small phone, or 200% zoom): five places still fit. */
    @media (max-width: 359px) {
      .item {
        min-inline-size: 36px;
      }
      .org {
        font-size: 14px;
      }
    }
    .missing {
      max-inline-size: 520px;
      margin-block: 120px;
      margin-inline: auto;
      padding-inline: 24px;
    }
    .missing h1 {
      font-size: 22px;
      font-weight: 600;
      margin-block: 0 8px;
    }
    .missing p {
      color: var(--ortus-text-2);
      font-size: 15px;
      line-height: 1.5;
      margin-block: 0 20px;
    }
    .missing a {
      display: inline-flex;
      align-items: center;
      block-size: 40px;
      padding-inline: 16px;
      border-radius: 10px;
      background: var(--ortus-accent);
      color: var(--ortus-bg);
      font-weight: 600;
      text-decoration: none;
    }
  `,
  ];

  private readonly localize = new LocalizeController(this);

  @property({ attribute: false }) me: Me | undefined;
  private readonly appElements = new Map<string, HTMLElement>();
  private readonly appsTried = new Set<string>();
  @state() private apps: InstalledApp[] | undefined;
  /** The organisation's name and what the installation offers. */
  @state() private site: Site | undefined;
  @state() private failed = false;
  /** The browser has no connection: what is on screen may be out of date. */
  @state() private disconnected = typeof navigator !== "undefined" && navigator.onLine === false;
  private readonly connection = () => {
    this.disconnected = navigator.onLine === false;
  };
  @state() private languageOpen = false;
  @state() private accountOpen = false;

  /** A menu that opens puts focus on its first item (or the checked one). */
  private menuToggle(event: ToggleEvent, open: (value: boolean) => void): void {
    open(event.newState === "open");
    const menu = event.target as HTMLElement;
    if (event.newState !== "open") {
      // Closed with focus inside it (Escape): focus goes back to its button.
      requestAnimationFrame(() => {
        let a = document.activeElement;
        while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
        if (!a || a === document.body || menu.contains(a)) this.renderRoot.querySelector<HTMLElement>(`[popovertarget="${menu.id}"]`)?.focus();
      });
      return;
    }
    const items = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
    requestAnimationFrame(() => (items.find((i) => i.getAttribute("aria-checked") === "true") ?? items[0])?.focus());
  }

  /** Arrow keys, Home and End move between a menu's items. */
  private menuKeys(event: KeyboardEvent): void {
    const items = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role^="menuitem"]')].filter((i) => i.offsetParent !== null);
    const at = items.indexOf(event.composedPath()[0] as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key];
    if (to === undefined || !items.length) return;
    event.preventDefault();
    items[(to + items.length) % items.length]?.focus();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("online", this.connection);
    window.addEventListener("offline", this.connection);
    void this.load();
  }

  override disconnectedCallback(): void {
    window.removeEventListener("online", this.connection);
    window.removeEventListener("offline", this.connection);
    super.disconnectedCallback();
  }

  /** Each page has its own title: the app or section, then Ortus. */
  override updated(): void {
    const path = location.pathname;
    const app = this.current();
    const name = app
      ? app.id === "admin"
        ? t(this.localize, "admin.title")
        : appName(this.localize, app.id)
      : path.startsWith("/settings")
        ? t(this.localize, "account.settings")
        : path === "/apps"
          ? t(this.localize, "shell.allApps")
          : path === "/search"
            ? t(this.localize, "search.title")
            : "";
    document.title = name ? `${name} · Ortus` : "Ortus";
  }

  private async load(): Promise<void> {
    this.failed = false;
    void site()
      .then((answer) => (this.site = answer))
      .catch(() => undefined);
    try {
      this.apps = await installedApps();
      // Where the person is, so the next sign-in opens it again.
      const path = location.pathname;
      const app = this.current();
      if (path === "/" || path === "/apps") void setPlace(null).catch(() => undefined);
      else if (app && app.id !== "admin") void setPlace(app.id).catch(() => undefined);
    } catch {
      this.apps = undefined;
      this.failed = true;
    }
  }

  private readonly closeMenus = (): void => {
    for (const open of this.renderRoot.querySelectorAll<HTMLElement>("[popover]")) open.hidePopover();
  };

  private readonly signOutHere = async (): Promise<void> => {
    await signOut();
    location.assign("/sign-in");
  };

  private async choose(code: string): Promise<void> {
    // This device only; My settings sets the account's language.
    await setLocale(code);
    this.renderRoot.querySelector<HTMLElement>("#languages")?.hidePopover();
  }

  /** The rail's apps: the installed ones people use, not Admin or My settings. */
  private railApps(): InstalledApp[] {
    return (this.apps ?? []).filter((app) => app.id !== "admin" && app.id !== "settings").slice(0, RAIL_APPS);
  }

  /** "Today, Wednesday 2 December" in the person's language. */
  private today(): string {
    const date = new Intl.DateTimeFormat(this.localize.lang, { weekday: "long", day: "numeric", month: "long" }).format(new Date());
    return t(this.localize, "shell.date", { date });
  }

  override render() {
    const lang = this.localize.lang.split("-")[0];
    const path = location.pathname;
    const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
    return html`
      <a class="skip" href="#content">${t(this.localize, "shell.skip")}</a>
      <nav aria-label=${t(this.localize, "shell.apps")}>
        <a class="home" href="/" aria-label=${t(this.localize, "shell.home")}>
          <svg width="28" height="28" viewBox="0 0 48 48" aria-hidden="true">
            <path d="M22 30 L4 30 A18 18 0 0 1 22 12 Z" fill="#8EA2FF" />
            <path d="M26 30 L26 12 A18 18 0 0 1 44 30 Z" fill="#6E86FF" />
            <rect x="4" y="34" width="40" height="5" rx="2.5" fill="#4FD1C5" />
          </svg>
        </a>
        ${this.item("today", "/", t(this.localize, "shell.today"), path === "/")}
        ${this.railApps().map((app, i) => this.item(app.id, app.path, appName(this.localize, app.id), this.current()?.id === app.id, i >= BAR_APPS))}
        <span class="spacer"></span>
        ${this.me && this.me.role !== "member" ? this.item("admin", "/admin", t(this.localize, "admin.title"), this.current()?.id === "admin", true) : nothing}
        ${this.item("apps", "/apps", t(this.localize, "shell.allApps"), path === "/apps")}
      </nav>
      <div class="column">
        <header class="top">
          <span class="org">${this.site?.name ?? ""}</span>
          ${path === "/" && this.site ? html`<span class="date">· ${this.today()}</span>` : nothing}
          ${this.me
            ? html`<button class="find" aria-keyshortcuts=${mac ? "Meta+K" : "Control+K"} aria-label=${t(this.localize, "shell.command")} @click=${() => this.renderRoot.querySelector("ortus-search")?.show()}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">${unsafeSVG(LINE_ICONS.search!)}</svg>
                <span aria-hidden="true">${t(this.localize, "shell.command")}</span>
                <kbd aria-hidden="true">${mac ? "⌘K" : "Ctrl K"}</kbd>
              </button>`
            : html`<span class="spacer"></span>`}
          ${this.me ? html`<ortus-notifications></ortus-notifications>` : nothing}
          <div class="language">
            <button class="round" popovertarget="languages" aria-haspopup="menu" aria-expanded=${this.languageOpen ? "true" : "false"} aria-label=${t(this.localize, "language.label")}>
              <span class="code" aria-hidden="true">${lang}</span>
            </button>
            <div id="languages" popover role="menu" aria-label=${t(this.localize, "language.label")} @toggle=${(event: ToggleEvent) => this.menuToggle(event, (v) => (this.languageOpen = v))} @keydown=${this.menuKeys}>
              ${LOCALES.map(
                (locale) => html`
                  <button role="menuitemradio" aria-checked=${locale.code === lang ? "true" : "false"} lang=${locale.code} dir=${locale.dir} @click=${() => this.choose(locale.code)}>
                    ${locale.name}
                  </button>
                `,
              )}
            </div>
          </div>
          ${this.me
            ? html`<button
                  class="me"
                  popovertarget="account"
                  aria-haspopup="menu"
                  aria-expanded=${this.accountOpen ? "true" : "false"}
                  aria-label=${t(this.localize, "account.menu")}
                >
                  <ortus-avatar size="36" radius="18" .name=${this.me.name} .user=${this.me.id}></ortus-avatar>
                </button>
                <div
                  id="account"
                  popover
                  role="menu"
                  aria-label=${t(this.localize, "account.menu")}
                  @toggle=${(event: ToggleEvent) => this.menuToggle(event, (v) => (this.accountOpen = v))}
                  @keydown=${this.menuKeys}
                >
                  <div class="who">
                    <ortus-avatar size="48" radius="14" .name=${this.me.name} .user=${this.me.id}></ortus-avatar>
                    <div>
                      <strong>${this.me.name}</strong>
                      <small>${this.me.email}</small>
                      <small class="role">${t(this.localize, `people.${this.me.role}` as MessageKey)}</small>
                    </div>
                  </div>
                  <a role="menuitem" href="/settings" @click=${this.closeMenus}>${t(this.localize, "account.settings")}</a>
                  <a role="menuitem" href="/settings/security" @click=${this.closeMenus}>${t(this.localize, "account.security")}</a>
                  ${this.me.role !== "member" ? html`<a role="menuitem" href="/admin" @click=${this.closeMenus}>${t(this.localize, "admin.title")}</a>` : nothing}
                  <a role="menuitem" href="/apps" @click=${this.closeMenus}>${t(this.localize, "shell.allApps")}</a>
                  <button
                    role="menuitem"
                    @click=${() => {
                      this.closeMenus();
                      void this.renderRoot.querySelector("ortus-phone-link")?.open();
                    }}
                  >
                    ${t(this.localize, "account.phone")}
                  </button>
                  <button role="menuitem" class="out" @click=${this.signOutHere}>${t(this.localize, "account.signOut")}</button>
                </div>
                <ortus-phone-link></ortus-phone-link>
                <ortus-step-up></ortus-step-up>`
            : nothing}
        </header>
        <main id="content" tabindex="-1">
          ${this.disconnected ? html`<p class="disconnected" role="status">${t(this.localize, "shell.disconnected")}</p>` : nothing}
          ${this.screen()}
        </main>
      </div>
      ${this.me ? html`<ortus-search></ortus-search>` : nothing}
    `;
  }

  /** The app whose path the address is under, if it is installed. */
  private current(): InstalledApp | undefined {
    const path = location.pathname;
    if (path === "/admin" || path.startsWith("/admin/")) return { id: "admin", group: "organisation", path: "/admin" };
    return (this.apps ?? []).find((app) => path === app.path || path.startsWith(`${app.path}/`));
  }

  private screen() {
    const path = location.pathname;
    if (path === "/settings/security") {
      return html`<ortus-security></ortus-security>`;
    }
    if (path === "/search") {
      return html`<ortus-search-page></ortus-search-page>`;
    }
    if (path === "/settings") {
      return html`<ortus-settings .me=${this.me}></ortus-settings>`;
    }
    if (path === "/welcome") {
      return html`<ortus-welcome .me=${this.me} .apps=${this.apps ?? []}></ortus-welcome>`;
    }
    if (path === "/admin" || path.startsWith("/admin/")) {
      return html`<ortus-admin .me=${this.me}></ortus-admin>`;
    }
    if (path === "/" && this.apps !== undefined) {
      return html`<ortus-today .me=${this.me} .apps=${this.apps}></ortus-today>`;
    }
    if (path === "/" || path === "/apps" || this.apps === undefined) {
      return html`<ortus-app-switcher .apps=${this.apps} .failed=${this.failed} @retry=${() => this.load()}></ortus-app-switcher>`;
    }
    const app = this.current();
    const element = app ? `ortus-${app.id}-app` : "";
    if (app && customElements.get(element)) {
      // One element per app, kept, so the app keeps its state across renders.
      let shown = this.appElements.get(app.id);
      if (!shown) {
        shown = document.createElement(element);
        this.appElements.set(app.id, shown);
      }
      return shown;
    }
    if (app && !this.appsTried.has(app.id)) {
      // The app's client comes from the app itself, the first time its path opens.
      this.appsTried.add(app.id);
      import(/* @vite-ignore */ `/assets/apps/${app.id}/app.js`)
        .catch(() => undefined)
        .finally(() => this.requestUpdate());
      return html`<p class="loading" role="status" aria-busy="true"></p>`;
    }
    return html`
      <section class="missing" role="status">
        <h1>${t(this.localize, "notInstalled.title")}</h1>
        <p>${t(this.localize, "notInstalled.body", { path })}</p>
        <a href="/apps">${t(this.localize, "notInstalled.back")}</a>
      </section>
    `;
  }

  /** A place in the rail: its icon, and its name as the accessible name
   *  and the tooltip. `extra` ones are left out of a phone's bar, unless
   *  open now (the bar always shows where the person is). */
  private item(id: string, href: string, name: string, here: boolean, extra = false) {
    const icon = LINE_ICONS[id];
    return html`
      <a class=${extra && !here ? "item extra" : "item"} href=${href} aria-current=${here ? "page" : nothing} aria-label=${name}>
        ${icon
          ? html`<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${unsafeSVG(icon)}</svg>`
          : html`<span class="letter" aria-hidden="true">${(name[0] ?? "•").toUpperCase()}</span>`}
        <span class="label" aria-hidden="true">${name}</span>
      </a>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ortus-shell": OrtusShell;
  }
}
