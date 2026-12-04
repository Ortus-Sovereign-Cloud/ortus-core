import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { LocalizeController } from "@lit-material/core/localize.js";
import { ApiError, call, signOut, site, type Me } from "../api.js";
import { squarePhoto, uploadPhoto, photoChanged } from "./ortus-avatar.js";
import "./ortus-avatar.js";
import "./ortus-security.js";
import { deviceName as appDevice } from "./ortus-phone-link.js";
import { LOCALES, pickLocale, setLocale, t } from "../i18n.js";
import type { MessageKey } from "../locales/en.js";
import {
  TEXT_SIZES,
  loadPreferences,
  savePreferences,
  type Preferences,
} from "../preferences.js";
import { controls } from "../ui.js";

interface AppPassword {
  id: string;
  name: string;
  created_at: number;
  last_used_at: number | null;
}

interface Device {
  id: string;
  current: boolean;
  agent: string;
  address: string;
  methods: string;
  last_seen_at: number;
}

/** What colleagues see beside one's name (GET /me/profile). */
interface Profile {
  name: string;
  title: string;
  phone: string;
  place: string;
  time_zone: string;
}

interface Quiet {
  from: string | null;
  to: string | null;
  dnd: boolean;
}

/** The page's sections, in the order of the sub-navigation. */
const SECTIONS = [
  { id: "profile", label: "settings.profile" },
  { id: "signin", label: "settings.signIn" },
  { id: "devices", label: "settings.devicesNav" },
  { id: "notifications", label: "settings.notifications" },
  { id: "apps", label: "settings.appPasswords" },
  { id: "language", label: "settings.languageAccessibility" },
  { id: "leave", label: "leave.title" },
] as const satisfies readonly { id: string; label: MessageKey }[];

type SectionId = (typeof SECTIONS)[number]["id"];

/** Every half hour of the day, 24-hour: the choices for quiet hours. */
const HALF_HOURS = Array.from(
  { length: 48 },
  (_, i) =>
    `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`,
);

/** A short name for a browser's user agent: "Firefox on Linux". */
export function deviceName(agent: string): { browser: string; system: string } {
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /Firefox\//.test(agent)
      ? "Firefox"
      : /Chrome\//.test(agent)
        ? "Chrome"
        : /Safari\//.test(agent)
          ? "Safari"
          : "";
  const system = /Android/.test(agent)
    ? "Android"
    : /iPhone|iPad/.test(agent)
      ? "iOS"
      : /Mac OS X/.test(agent)
        ? "macOS"
        : /Windows/.test(agent)
          ? "Windows"
          : /Linux/.test(agent)
            ? "Linux"
            : "";
  return { browser, system };
}

/**
 * My settings, one page with a sub-navigation: profile, sign-in (the
 * security element), signed-in devices, notifications, mail apps,
 * language and accessibility, and deleting one's account.
 * /settings/security opens it at Sign-in.
 */
@customElement("ortus-settings")
export class OrtusSettings extends LitElement {
  static override styles = [
    controls,
    css`
      :host {
        display: flex;
        align-items: flex-start;
        min-block-size: 100%;
      }
      nav {
        flex: 0 0 230px;
        align-self: stretch;
        box-sizing: border-box;
        border-inline-end: 1px solid var(--ortus-line);
      }
      /* The links stay in view while the page scrolls. */
      nav .links {
        position: sticky;
        inset-block-start: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 28px 12px;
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
      nav a[aria-current="true"] {
        background: var(--ortus-current);
        color: var(--ortus-text);
        font-weight: 600;
      }
      .page {
        display: flex;
        flex-direction: column;
        gap: 18px;
        flex: 1;
        min-inline-size: 0;
        max-inline-size: 860px;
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
        padding: 20px;
        border-radius: 16px;
        border: 1px solid var(--ortus-line);
        background: var(--ortus-surface);
        scroll-margin-block-start: 16px;
      }
      h2 {
        margin: 0 0 12px;
        color: var(--ortus-text-3);
        font-size: 13px;
        font-weight: 600;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }
      h3 {
        margin: 20px 0 4px;
        font-size: 15px;
        font-weight: 600;
      }
      .row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        min-block-size: 56px;
        font-size: 15px;
      }
      .row label {
        margin: 0;
        color: var(--ortus-text);
        font-size: 15px;
        font-weight: 400;
      }
      select {
        block-size: 44px;
        padding-inline: 10px 34px;
        border-radius: 10px;
        border: 1px solid var(--ortus-line-input);
        background-color: var(--ortus-field);
        color: var(--ortus-text);
        font: inherit;
        font-size: 15px;
        max-inline-size: 100%;
      }
      input:not([type="checkbox"]) {
        background: var(--ortus-field);
      }
      .fields {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 0 16px;
      }
      .fields .wide {
        grid-column: 1 / -1;
      }
      .fields select {
        inline-size: 100%;
      }
      .device {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        min-block-size: 56px;
        padding-block: 10px;
        border-block-start: 1px solid var(--ortus-line);
        font-size: 15px;
      }
      .device:first-of-type {
        border-block-start: 0;
      }
      .device strong {
        font-weight: 500;
      }
      .device small {
        display: block;
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .here {
        display: inline-block;
        margin-inline-start: 6px;
        padding: 1px 6px;
        border-radius: 6px;
        border: 1px solid rgba(198, 240, 107, 0.35);
        color: var(--ortus-lime);
        font-size: 12px;
        font-weight: 500;
      }
      .device .button,
      .card .actions .button {
        block-size: 40px;
        font-size: 14px;
        font-weight: 500;
      }
      .note {
        margin: 12px 0 0;
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .lead {
        margin: 0;
        color: var(--ortus-text-2);
        font-size: 14px;
      }
      .field {
        margin-block-end: 8px;
      }
      .fresh {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-block: 12px;
        padding: 12px 16px;
        border-radius: 12px;
        border: 1px solid rgba(79, 209, 197, 0.5);
        background: rgba(79, 209, 197, 0.08);
      }
      .fresh code {
        font-family: "Geist Mono Variable", ui-monospace, monospace;
        font-size: 18px;
        letter-spacing: 0.04em;
        user-select: all;
      }
      form.inline {
        margin-block-start: 12px;
      }
      .photo {
        display: flex;
        align-items: center;
        gap: 16px;
        margin-block: 4px 8px;
      }
      .photo > div {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 6px;
      }
      .photo .hint {
        margin: 0;
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .photo .error {
        margin: 0;
      }
      .email {
        margin: 8px 0 0;
        color: var(--ortus-text-2);
        font-size: 14px;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        margin-block-start: 16px;
      }
      .link {
        min-block-size: 44px;
        padding: 0;
        border: 0;
        background: none;
        color: var(--ortus-accent);
        font: inherit;
        font-size: 14px;
        cursor: pointer;
      }
      button.danger {
        border-color: rgba(255, 122, 110, 0.6);
        color: var(--ortus-red);
      }
      .status {
        margin: 12px 0 0;
        color: var(--ortus-teal);
        font-size: 14px;
      }
      .toggle {
        display: flex;
        align-items: center;
        gap: 12px;
        min-block-size: 44px;
        margin: 8px 0 0;
        color: var(--ortus-text);
        font-size: 15px;
        font-weight: 400;
      }
      .toggle small {
        display: block;
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .quiet {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: 12px;
      }
      .quiet label {
        margin-block-start: 0;
      }
      .quiet select {
        inline-size: 120px;
      }
      @media (max-width: 720px) {
        /* Phones: every control a finger's size. */
        .button,
        select,
        input:not([type="checkbox"]):not([type="radio"]) {
          min-block-size: 44px;
        }
        :host {
          flex-direction: column;
          align-items: stretch;
        }
        nav {
          flex: none;
          overflow-x: auto;
          border-inline-end: 0;
          border-block-end: 1px solid var(--ortus-line);
        }
        nav .links {
          position: static;
          flex-direction: row;
          gap: 4px;
          padding: 8px;
        }
        nav .label {
          display: none;
        }
        nav a {
          white-space: nowrap;
        }
        .page {
          padding: 20px 16px 32px;
        }
        h1 {
          font-size: 24px;
        }
        .fields {
          grid-template-columns: minmax(0, 1fr);
        }
        .row {
          flex-wrap: wrap;
        }
      }
    `,
  ];

  private readonly localize = new LocalizeController(this);
  @property({ attribute: false }) me: Me | undefined;
  @state() private preferences: Preferences | undefined;
  @state() private profile: Profile | undefined;
  @state() private devices: Device[] = [];
  /** What was saved, and in which section it is said. */
  @state() private saved: { key: MessageKey; in: SectionId } | undefined;
  @state() private photo:
    | { source: "own" | "directory" | null; uploads_allowed: boolean }
    | undefined;
  @state() private photoError: MessageKey | undefined;
  @state() private appPasswords: AppPassword[] = [];
  /** The password just made, shown this once. */
  @state() private fresh: { name: string; password: string } | undefined;
  /** A workspace of hosted Ortus: its owner may delete it. */
  @state() private hosted = false;
  @state() private leaveError: MessageKey | undefined;
  @state() private workspaceError: MessageKey | undefined;
  @state() private quiet: Quiet | undefined;
  @state() private quietError = false;
  /** The section the sub-navigation marks. */
  @state() private current: SectionId = "profile";
  /** The browser's time zones (IANA, with a slash: what the server keeps). */
  private zones: string[] = [];

  override connectedCallback(): void {
    super.connectedCallback();
    const fromPath =
      location.pathname === "/settings/security"
        ? "signin"
        : location.hash.slice(1);
    if (SECTIONS.some((s) => s.id === fromPath))
      this.current = fromPath as SectionId;
    void this.load().then(() => {
      // The section asked for (/settings/security, /settings#devices).
      if (fromPath) void this.showSection(this.current, false);
    });
    addEventListener("hashchange", this.hashChanged);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    removeEventListener("hashchange", this.hashChanged);
  }

  /** A link to another section of this page (#notifications). */
  private readonly hashChanged = (): void => {
    const id = location.hash.slice(1);
    if (SECTIONS.some((s) => s.id === id)) void this.showSection(id as SectionId);
  };

  private async load(): Promise<void> {
    const [preferences, sessions, apps, photo, profile, about, notes] =
      await Promise.all([
        loadPreferences(),
        call<{ sessions: Device[] }>("GET", "/me/sessions"),
        call<{ app_passwords: AppPassword[] }>("GET", "/me/app-passwords"),
        call<{ source: "own" | "directory" | null; uploads_allowed: boolean }>(
          "GET",
          "/me/photo",
        ),
        call<Profile>("GET", "/me/profile").catch(() => undefined),
        site().catch(() => undefined),
        call<{ quiet: Quiet }>("GET", "/notifications").catch(() => undefined),
      ]);
    this.preferences = preferences;
    this.devices = sessions.sessions;
    this.appPasswords = apps.app_passwords;
    this.photo = photo;
    this.profile = profile;
    this.hosted = about?.hosted ?? false;
    this.quiet = notes?.quiet;
  }

  /** Scrolls to a section and marks it; the address follows. */
  private async showSection(id: SectionId, smooth = true): Promise<void> {
    this.current = id;
    await this.updateComplete;
    const section = this.renderRoot.querySelector<HTMLElement>(
      `#section-${id}`,
    );
    const reduce =
      document.documentElement.dataset.motion === "reduce" ||
      matchMedia("(prefers-reduced-motion: reduce)").matches;
    section?.scrollIntoView({
      behavior: smooth && !reduce ? "smooth" : "auto",
      block: "start",
    });
    // Keyboard users land in the section, not back at the top.
    section?.focus({ preventScroll: true });
  }

  private go(event: MouseEvent, id: SectionId): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
      return;
    event.preventDefault();
    history.replaceState(null, "", this.href(id));
    void this.showSection(id);
  }

  private href(id: SectionId): string {
    return id === "signin" ? "/settings/security" : `/settings#${id}`;
  }

  /** The browser's IANA time zones, with the time there now. */
  private zoneList(): string[] {
    if (!this.zones.length) {
      const supported = (
        Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
      ).supportedValuesOf?.("timeZone");
      this.zones = (supported ?? []).filter((z) => z.includes("/"));
    }
    return this.zones;
  }

  private zoneLabel(zone: string): string {
    try {
      const time = new Intl.DateTimeFormat(this.localize.lang, {
        timeZone: zone,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(Date.now());
      return `${zone.replace(/_/g, " ")} (${time})`;
    } catch {
      return zone;
    }
  }

  /** What a refusal to delete says to the person. */
  private refusal(error: unknown): MessageKey {
    const code = error instanceof ApiError ? error.code : "";
    if (code === "last_owner") return "leave.lastOwner";
    if (code === "on_hold") return "leave.onHold";
    if (code === "bad_request" || code === "confirm_name")
      return "leave.mismatch";
    return "signUp.failed";
  }

  /** Deletes one's own account, the address typed to confirm. */
  private async leave(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const confirm = String(
      new FormData(event.target as HTMLFormElement).get("confirm") ?? "",
    );
    this.leaveError = undefined;
    try {
      await call("POST", "/me/delete", { confirm });
      location.assign("/sign-in");
    } catch (error) {
      this.leaveError = this.refusal(error);
    }
  }

  /** Deletes the whole workspace (hosted Ortus), its name typed to confirm. */
  private async deleteWorkspace(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const confirm = String(
      new FormData(event.target as HTMLFormElement).get("confirm") ?? "",
    );
    this.workspaceError = undefined;
    try {
      await call("POST", "/workspace/delete", { confirm });
      // On to the front, where workspaces are made: app.<domain>.
      const domain = location.host.slice(location.host.indexOf(".") + 1);
      location.assign(`${location.protocol}//app.${domain}/`);
    } catch (error) {
      this.workspaceError = this.refusal(error);
    }
  }

  private leaving() {
    const workspace = location.hostname.split(".")[0] ?? "";
    return html`<section
      class="card"
      id="section-leave"
      tabindex="-1"
      aria-labelledby="leave"
    >
      <h2 id="leave">${t(this.localize, "leave.title")}</h2>
      <p class="lead">${t(this.localize, "leave.note")}</p>
      <form @submit=${this.leave}>
        <label for="leave-confirm"
          >${t(this.localize, "leave.confirm", { email: this.me?.email ?? "" })}</label
        >
        <input
          id="leave-confirm"
          name="confirm"
          class="field"
          required
          autocomplete="off"
          spellcheck="false"
        />
        <button class="button danger">
          ${t(this.localize, "leave.button")}
        </button>
      </form>
      ${this.leaveError ? html`<p class="error" role="alert">${t(this.localize, this.leaveError)}</p>` : nothing}
      ${
        this.hosted && this.me?.role === "owner"
          ? html`<h2 id="workspace-delete">
                ${t(this.localize, "leave.workspaceTitle")}
              </h2>
              <p class="lead">${t(this.localize, "leave.workspaceNote")}</p>
              <form
                @submit=${this.deleteWorkspace}
                aria-labelledby="workspace-delete"
              >
                <label for="workspace-confirm"
                  >${t(this.localize, "leave.workspaceConfirm", { name: workspace })}</label
                >
                <input
                  id="workspace-confirm"
                  name="confirm"
                  class="field"
                  required
                  autocomplete="off"
                  spellcheck="false"
                />
                <button class="button danger">
                  ${t(this.localize, "leave.workspaceButton")}
                </button>
              </form>
              ${this.workspaceError ? html`<p class="error" role="alert">${t(this.localize, this.workspaceError)}</p>` : nothing}`
          : nothing
      }
    </section>`;
  }

  private async choosePhoto(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    this.photoError = undefined;
    try {
      await uploadPhoto(await squarePhoto(file));
      this.photo = { source: "own", uploads_allowed: true };
      this.saved = { key: "photo.saved", in: "profile" };
    } catch (error) {
      this.photoError =
        (error as Error).message === "photos_off"
          ? "photo.off"
          : "photo.failed";
    }
  }

  private async removePhoto(): Promise<void> {
    await call("DELETE", "/me/photo");
    photoChanged();
    if (this.photo) this.photo = { ...this.photo, source: null };
    this.saved = { key: "photo.removed", in: "profile" };
  }

  private async makeAppPassword(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const name = String(new FormData(form).get("app") ?? "").trim();
    this.fresh = await call<{ name: string; password: string }>(
      "POST",
      "/me/app-passwords",
      { name },
    );
    form.reset();
    this.appPasswords = (
      await call<{ app_passwords: AppPassword[] }>("GET", "/me/app-passwords")
    ).app_passwords;
  }

  private async removeAppPassword(id: string): Promise<void> {
    this.appPasswords = (
      await call<{ app_passwords: AppPassword[] }>(
        "DELETE",
        `/me/app-passwords/${id}`,
      )
    ).app_passwords;
  }

  private async change(change: Partial<Preferences>): Promise<void> {
    this.preferences = await savePreferences(change);
    if (change.language !== undefined) {
      await setLocale(
        change.language ??
          pickLocale(null, navigator.languages ?? [navigator.language]),
      );
    }
    this.saved = { key: "settings.saved", in: "language" };
  }

  /** Name, job title, phone and place, saved together. */
  private async saveProfile(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const data = new FormData(event.target as HTMLFormElement);
    const value = (k: string) => String(data.get(k) ?? "");
    try {
      const saved = await call<Profile>("PUT", "/me/profile", {
        name: value("name"),
        title: value("job"),
        phone: value("phone"),
        place: value("place"),
      });
      this.profile = { ...saved };
      if (this.me) this.me = { ...this.me, name: saved.name };
      this.saved = { key: "settings.saved", in: "profile" };
    } catch {
      this.saved = { key: "settings.profileFailed", in: "profile" };
    }
  }

  /** One's own time zone; empty: this device's. */
  private async saveZone(zone: string): Promise<void> {
    await call("PUT", "/me/preferences", { time_zone: zone });
    if (this.profile) this.profile = { ...this.profile, time_zone: zone };
    this.saved = { key: "settings.saved", in: "profile" };
  }

  /** Quiet hours, both ends or neither; do not disturb. */
  private async saveQuiet(change: Record<string, unknown>): Promise<void> {
    this.quietError = false;
    try {
      const answer = await call<{ quiet: Quiet }>(
        "PATCH",
        "/notifications/settings",
        change,
      );
      this.quiet = answer.quiet;
      this.saved = { key: "settings.saved", in: "notifications" };
    } catch {
      this.quietError = true;
    }
  }

  private quietForm(event: SubmitEvent): void {
    event.preventDefault();
    const data = new FormData(event.target as HTMLFormElement);
    const from = String(data.get("from") ?? "");
    const to = String(data.get("to") ?? "");
    void this.saveQuiet({ quietFrom: from || null, quietTo: to || null });
  }

  private async signOutHere(): Promise<void> {
    await signOut();
    location.assign("/sign-in");
  }

  private async signOut(device: Device): Promise<void> {
    await call("DELETE", `/me/sessions/${device.id}`);
    this.devices = this.devices.filter((d) => d.id !== device.id);
  }

  private ago(ms: number): string {
    const minutes = Math.round((Date.now() - ms) / 60_000);
    if (minutes < 5) return t(this.localize, "people.now");
    return new Intl.RelativeTimeFormat(this.localize.lang, {
      numeric: "auto",
    }).format(
      minutes < 60
        ? -minutes
        : minutes < 1440
          ? -Math.round(minutes / 60)
          : -Math.round(minutes / 1440),
      minutes < 60 ? "minute" : minutes < 1440 ? "hour" : "day",
    );
  }

  private said(id: SectionId) {
    return this.saved?.in === id
      ? html`<p
          class=${this.saved.key === "settings.profileFailed" ? "error" : "status"}
          role=${this.saved.key === "settings.profileFailed" ? "alert" : "status"}
        >
          ${t(this.localize, this.saved.key)}
        </p>`
      : nothing;
  }

  private device(device: Device) {
    const { browser, system } = deviceName(device.agent);
    const app = browser ? "" : appDevice(device.agent);
    const name = app
      ? t(this.localize, "settings.appDevice", { device: app })
      : browser && system
        ? t(this.localize, "settings.deviceName", { browser, system })
        : browser || system || t(this.localize, "settings.unknownDevice");
    return html`<div class="device">
      <div>
        <strong>${name}</strong>${
          device.current
            ? html`<span class="here">${t(this.localize, "settings.thisDevice")}</span>`
            : nothing
        }
        <small
          >${this.ago(device.last_seen_at)}${device.address ? ` · ${device.address}` : ""}</small
        >
      </div>
      ${
        device.current
          ? html`<button class="button" @click=${this.signOutHere}>
              ${t(this.localize, "settings.signOut")}
            </button>`
          : html`<button
              class="button"
              aria-label=${t(this.localize, "settings.signOutNamed", { device: name })}
              @click=${() => this.signOut(device)}
            >
              ${t(this.localize, "settings.signOutDevice")}
            </button>`
      }
    </div>`;
  }

  private profileSection() {
    const p = this.profile;
    const zone = p?.time_zone ?? "";
    const zones = this.zoneList();
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return html`<section
      class="card"
      id="section-profile"
      tabindex="-1"
      aria-labelledby="profile"
    >
      <h2 id="profile">${t(this.localize, "settings.profile")}</h2>
      <div class="photo">
        <ortus-avatar
          size="64"
          radius="32"
          .name=${this.me?.name ?? ""}
          .user=${this.me?.id ?? ""}
        ></ortus-avatar>
        <div>
          ${
            this.photo?.uploads_allowed
              ? html`<label class="button" for="photo-file"
                    >${t(this.localize, this.photo.source ? "photo.change" : "photo.add")}</label
                  >
                  <input
                    id="photo-file"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    hidden
                    @change=${this.choosePhoto}
                  />`
              : html`<p class="hint">${t(this.localize, "photo.off")}</p>`
          }
          ${
            this.photo?.source === "own"
              ? html`<button class="link" @click=${this.removePhoto}>
                  ${t(this.localize, "photo.remove")}
                </button>`
              : this.photo?.source === "directory"
                ? html`<p class="hint">
                    ${t(this.localize, "photo.fromDirectory")}
                  </p>`
                : ""
          }
          ${this.photoError ? html`<p class="error" role="alert">${t(this.localize, this.photoError)}</p>` : ""}
        </div>
      </div>
      <form @submit=${this.saveProfile}>
        <div class="fields">
          <span class="wide">
            <label for="name">${t(this.localize, "people.name")}</label>
            <input
              id="name"
              name="name"
              required
              maxlength="200"
              autocomplete="name"
              .value=${p?.name ?? this.me?.name ?? ""}
            />
          </span>
          <span>
            <label for="job">${t(this.localize, "settings.jobTitle")}</label>
            <input
              id="job"
              name="job"
              maxlength="100"
              autocomplete="organization-title"
              .value=${p?.title ?? ""}
            />
          </span>
          <span>
            <label for="phone">${t(this.localize, "settings.phone")}</label>
            <input
              id="phone"
              name="phone"
              type="tel"
              maxlength="40"
              autocomplete="tel"
              .value=${p?.phone ?? ""}
            />
          </span>
          <span>
            <label for="place">${t(this.localize, "settings.place")}</label>
            <input
              id="place"
              name="place"
              maxlength="100"
              placeholder=${t(this.localize, "settings.placeHint")}
              .value=${p?.place ?? ""}
            />
          </span>
          <span>
            <label for="zone">${t(this.localize, "settings.timeZone")}</label>
            <select
              id="zone"
              @change=${(e: Event) => this.saveZone((e.target as HTMLSelectElement).value)}
            >
              <option value="" ?selected=${!zone}>
                ${t(this.localize, "settings.deviceZone", { zone: here.replace(/_/g, " ") })}
              </option>
              ${zones.map((z) => html`<option value=${z} ?selected=${z === zone}>${this.zoneLabel(z)}</option>`)}
              ${zone && !zones.includes(zone) ? html`<option value=${zone} selected>${zone}</option>` : nothing}
            </select>
          </span>
        </div>
        <p class="email">${this.me?.email ?? ""}</p>
        <div class="actions">
          <button class="button">
            ${t(this.localize, "settings.saveProfile")}
          </button>
        </div>
      </form>
      ${this.said("profile")}
    </section>`;
  }

  private notificationsSection() {
    const q = this.quiet;
    const pick = (name: string, value: string | null | undefined) =>
      html`<select id=${`quiet-${name}`} name=${name}>
        <option value="" ?selected=${!value}>—</option>
        ${HALF_HOURS.map((h) => html`<option value=${h} ?selected=${h === value}>${h}</option>`)}
        ${value && !HALF_HOURS.includes(value) ? html`<option value=${value} selected>${value}</option>` : nothing}
      </select>`;
    return html`<section
      class="card"
      id="section-notifications"
      tabindex="-1"
      aria-labelledby="notifications"
    >
      <h2 id="notifications">${t(this.localize, "settings.notifications")}</h2>
      <p class="lead">${t(this.localize, "settings.quietLead")}</p>
      <form class="quiet" @submit=${this.quietForm}>
        <span>
          <label for="quiet-from">${t(this.localize, "settings.quietFrom")}</label>
          ${pick("from", q?.from)}
        </span>
        <span>
          <label for="quiet-to">${t(this.localize, "settings.quietTo")}</label>
          ${pick("to", q?.to)}
        </span>
        <button class="button">${t(this.localize, "settings.saveQuiet")}</button>
      </form>
      ${this.quietError ? html`<p class="error" role="alert">${t(this.localize, "settings.quietBoth")}</p>` : nothing}
      <label class="toggle">
        <input
          type="checkbox"
          role="switch"
          .checked=${q?.dnd ?? false}
          @change=${(e: Event) => this.saveQuiet({ dnd: (e.target as HTMLInputElement).checked })}
        />
        <span
          >${t(this.localize, "notify.dnd")}<small
            >${t(this.localize, "settings.dndNote")}</small
          ></span
        >
      </label>
      <p class="note">${t(this.localize, "settings.focusNote")}</p>
      ${this.said("notifications")}
    </section>`;
  }

  override render() {
    const p = this.preferences;
    if (!p) return nothing;
    return html`
      <nav aria-labelledby="settings-nav">
        <div class="links">
        <span class="label" id="settings-nav">${t(this.localize, "settings.title")}</span>
        ${SECTIONS.map(
          (s) => html`<a
            href=${this.href(s.id)}
            aria-current=${this.current === s.id ? "true" : nothing}
            @click=${(e: MouseEvent) => this.go(e, s.id)}
            >${t(this.localize, s.label)}</a
          >`,
        )}
        </div>
      </nav>
      <div class="page">
        <h1>${t(this.localize, "settings.title")}</h1>
        ${this.profileSection()}
        <section
          class="card"
          id="section-signin"
          tabindex="-1"
          aria-labelledby="signin"
        >
          <h2 id="signin">${t(this.localize, "security.title")}</h2>
          <ortus-security></ortus-security>
        </section>
        <section
          class="card"
          id="section-devices"
          tabindex="-1"
          aria-labelledby="devices"
        >
          <h2 id="devices">${t(this.localize, "settings.devices")}</h2>
          ${this.devices.map((d) => this.device(d))}
          <p class="note">${t(this.localize, "settings.devicesNote")}</p>
        </section>
        ${this.notificationsSection()}
        <section
          class="card"
          id="section-apps"
          tabindex="-1"
          aria-labelledby="apps"
        >
          <h2 id="apps">${t(this.localize, "settings.appPasswords")}</h2>
          <p class="lead">${t(this.localize, "settings.appPasswordsLead")}</p>
          ${
            this.fresh
              ? html`<div class="fresh" role="status">
                  <span
                    >${t(this.localize, "settings.appPasswordMade", { name: this.fresh.name })}</span
                  >
                  <code>${this.fresh.password}</code>
                  <span class="note"
                    >${t(this.localize, "settings.appPasswordOnce")}</span
                  >
                </div>`
              : nothing
          }
          ${this.appPasswords.map(
            (a) =>
              html`<div class="device">
                <div>
                  <strong>${a.name}</strong>
                  <small
                    >${a.last_used_at ? t(this.localize, "settings.lastUsed", { time: this.ago(a.last_used_at) }) : t(this.localize, "settings.neverUsed")}</small
                  >
                </div>
                <button
                  class="button"
                  aria-label=${t(this.localize, "settings.removeAppPassword", { name: a.name })}
                  @click=${() => this.removeAppPassword(a.id)}
                >
                  ${t(this.localize, "settings.remove")}
                </button>
              </div>`,
          )}
          <form class="inline" @submit=${this.makeAppPassword}>
            <label for="app">${t(this.localize, "settings.appName")}</label>
            <input
              id="app"
              name="app"
              required
              maxlength="100"
              placeholder=${t(this.localize, "settings.appNameHint")}
            />
            <div class="actions">
              <button class="button">
                ${t(this.localize, "settings.makeAppPassword")}
              </button>
            </div>
          </form>
        </section>
        <section
          class="card"
          id="section-language"
          tabindex="-1"
          aria-labelledby="language"
        >
          <h2 id="language">
            ${t(this.localize, "settings.languageAccessibility")}
          </h2>
          <div class="row">
            <label for="lang">${t(this.localize, "settings.language")}</label>
            <select
              id="lang"
              @change=${(e: Event) => this.change({ language: (e.target as HTMLSelectElement).value || null })}
            >
              <option value="" ?selected=${!p.language}>
                ${t(this.localize, "settings.browserLanguage")}
              </option>
              ${LOCALES.map((l) => html`<option value=${l.code} lang=${l.code} ?selected=${p.language === l.code}>${l.name}</option>`)}
            </select>
          </div>
          <div class="row">
            <label for="size">${t(this.localize, "settings.textSize")}</label>
            <select
              id="size"
              @change=${(e: Event) => this.change({ text_size: Number((e.target as HTMLSelectElement).value) as Preferences["text_size"] })}
            >
              ${TEXT_SIZES.map((s) => html`<option value=${s} ?selected=${p.text_size === s}>${s}%</option>`)}
            </select>
          </div>
          <div class="row">
            <label for="motion"
              >${t(this.localize, "settings.reduceMotion")}</label
            >
            <select
              id="motion"
              @change=${(e: Event) => this.change({ motion: (e.target as HTMLSelectElement).value as Preferences["motion"] })}
            >
              <option value="system" ?selected=${p.motion === "system"}>
                ${t(this.localize, "settings.motionSystem")}
              </option>
              <option value="reduce" ?selected=${p.motion === "reduce"}>
                ${t(this.localize, "settings.motionReduce")}
              </option>
            </select>
          </div>
          ${this.said("language")}
        </section>
        ${this.leaving()}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ortus-settings": OrtusSettings;
  }
}
