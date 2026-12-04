import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { LocalizeController } from "@lit-material/core/localize.js";
import { call, site, type Me } from "../api.js";
import { appText, t } from "../i18n.js";
import type { MessageKey } from "../locales/en.js";
import "./ortus-admin-backup.js";
import "./ortus-admin-billing.js";
import "./ortus-admin-console.js";
import "./ortus-admin-overview.js";
import "./ortus-admin-signin.js";
import "./ortus-admin-sovereignty.js";
import "./ortus-admin-users.js";

/** A section an installed app adds (GET /admin/sections). */
interface AppSection {
  app: string;
  path: string;
  element: string;
  label: string;
}

interface Section {
  path: string;
  label: MessageKey;
}

/** The sections of the admin console that exist so far. */
const SECTIONS: Section[] = [
  { path: "/admin", label: "admin.overview" },
  { path: "/admin/users", label: "admin.users" },
  { path: "/admin/sign-in", label: "admin.signIn" },
  { path: "/admin/sovereignty", label: "admin.sovereignty" },
  { path: "/admin/backup", label: "admin.backup" },
  { path: "/admin/integrations", label: "admin.integrations" },
];

/** The admin console: its own navigation beside the section shown. */
@customElement("ortus-admin")
export class OrtusAdmin extends LitElement {
  static override styles = css`
    :host {
      display: flex;
      min-block-size: 100%;
    }
    nav {
      display: flex;
      flex-direction: column;
      gap: 2px;
      flex: 0 0 230px;
      padding: 28px 12px;
      box-sizing: border-box;
      border-inline-end: 1px solid var(--ortus-line);
    }
    nav .label {
      padding: 0 12px 12px;
      color: var(--ortus-text-3);
      font-size: 13px;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    nav a {
      display: flex;
      align-items: center;
      min-block-size: 44px;
      padding-inline: 12px;
      box-sizing: border-box;
      border-radius: 10px;
      color: var(--ortus-text-2);
      font-size: 15px;
      text-decoration: none;
    }
    nav a:hover {
      background: var(--ortus-hover);
      color: var(--ortus-text);
    }
    nav a[aria-current="page"] {
      background: var(--ortus-current);
      color: var(--ortus-text);
      font-weight: 600;
    }
    nav a:focus-visible {
      outline: 2px solid var(--ortus-accent);
      outline-offset: 2px;
    }
    .forbidden {
      padding: 32px;
    }
    .content {
      flex: 1;
      min-inline-size: 0;
    }
    @media (max-width: 720px) {
      :host {
        flex-direction: column;
      }
      nav {
        flex: none;
        flex-direction: row;
        gap: 4px;
        overflow-x: auto;
        padding: 8px;
        border-inline-end: 0;
        border-block-end: 1px solid var(--ortus-line);
      }
      nav .label {
        display: none;
      }
      nav a {
        white-space: nowrap;
      }
    }
  `;

  private readonly localize = new LocalizeController(this);
  @property({ attribute: false }) me: Me | undefined;
  /** Sections the installed apps add, once their clients have loaded. */
  @state() private appSections: AppSection[] = [];
  /** The operators' own workspace of hosted Ortus: the owner console. */
  @state() private console = false;
  /** A workspace of hosted Ortus: its owners see plan and billing. */
  @state() private hosted = false;
  private readonly elements = new Map<string, HTMLElement>();

  override connectedCallback(): void {
    super.connectedCallback();
    void this.loadAppSections();
    void site()
      .then((s) => {
        this.console = s.console ?? false;
        this.hosted = s.hosted ?? false;
      })
      .catch(() => undefined);
  }

  private async loadAppSections(): Promise<void> {
    const { sections } = await call<{ sections: AppSection[] }>("GET", "/admin/sections").catch(() => ({ sections: [] as AppSection[] }));
    // Each app's client brings its elements and texts.
    const apps = [...new Set(sections.map((s) => s.app))];
    await Promise.all(apps.map((app) => import(/* @vite-ignore */ `/assets/apps/${app}/app.js`).catch(() => undefined)));
    this.appSections = sections.filter((s) => customElements.get(s.element));
  }

  private appSection(section: AppSection) {
    let element = this.elements.get(section.path);
    if (!element) {
      element = document.createElement(section.element);
      this.elements.set(section.path, element);
    }
    (element as HTMLElement & { me?: Me }).me = this.me;
    return element;
  }

  private section(path: string) {
    const fromApp = this.appSections.find((s) => path === s.path || path.startsWith(`${s.path}/`));
    if (fromApp) return this.appSection(fromApp);
    switch (path) {
      case "/admin/users":
        return html`<ortus-admin-users .me=${this.me}></ortus-admin-users>`;
      case "/admin/billing":
        return this.hosted && this.me?.role === "owner"
          ? html`<ortus-admin-billing></ortus-admin-billing>`
          : html`<ortus-admin-overview .me=${this.me}></ortus-admin-overview>`;
      case "/admin/workspaces":
        return this.console && this.me?.role === "owner"
          ? html`<ortus-admin-console></ortus-admin-console>`
          : html`<ortus-admin-overview .me=${this.me}></ortus-admin-overview>`;
      case "/admin/sign-in":
        return html`<ortus-admin-signin .me=${this.me}></ortus-admin-signin>`;
      case "/admin/backup":
        return html`<ortus-admin-backup .me=${this.me}></ortus-admin-backup>`;
      case "/admin/integrations":
        return html`<ortus-admin-backup .me=${this.me} page="integrations"></ortus-admin-backup>`;
      case "/admin/sovereignty":
        return html`<ortus-admin-sovereignty .me=${this.me}></ortus-admin-sovereignty>`;
      default:
        return html`<ortus-admin-overview .me=${this.me}></ortus-admin-overview>`;
    }
  }

  override render() {
    const path = location.pathname.replace(/\/$/, "") || "/admin";
    if (this.me && this.me.role === "member") {
      return html`<p role="alert" class="forbidden">${t(this.localize, "admin.forbidden")}</p>`;
    }
    return html`
        <nav aria-labelledby="admin-label">
          <span class="label" id="admin-label">${t(this.localize, "admin.title")}</span>
          ${SECTIONS.map(
            (s) => html`<a href=${s.path} aria-current=${path === s.path ? "page" : nothing}>${t(this.localize, s.label)}</a>`,
          )}
          ${this.hosted && this.me?.role === "owner"
            ? html`<a href="/admin/billing" aria-current=${path === "/admin/billing" ? "page" : nothing}>${t(this.localize, "billing.title")}</a>`
            : nothing}
          ${this.console && this.me?.role === "owner"
            ? html`<a href="/admin/workspaces" aria-current=${path === "/admin/workspaces" ? "page" : nothing}>${t(this.localize, "console.title")}</a>`
            : nothing}
          ${this.appSections.map(
            (s) => html`<a href=${s.path} aria-current=${path === s.path || path.startsWith(`${s.path}/`) ? "page" : nothing}>${appText(this.localize, s.app, s.label)}</a>`,
          )}
        </nav>
        <div class="content">${this.section(path)}</div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ortus-admin": OrtusAdmin;
  }
}
