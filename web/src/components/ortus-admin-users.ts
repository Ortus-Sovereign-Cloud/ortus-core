import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { unsafeSVG } from "lit/directives/unsafe-svg.js";
import { LocalizeController } from "@lit-material/core/localize.js";
import { ApiError, call, type Me } from "../api.js";
import { t } from "../i18n.js";
import type { MessageKey } from "../locales/en.js";
import { controls } from "../ui.js";
import "./ortus-avatar.js";
import { photoChanged } from "./ortus-avatar.js";

interface Person {
  id: string;
  email: string;
  name: string;
  role: "member" | "admin" | "owner";
  state: "invited" | "unverified" | "active" | "suspended";
  sign_in: "key" | "app" | "off";
  last_active: number | null;
  quota_bytes: number | null;
  used_bytes: number;
  groups: string[];
  /** Someone invited: until when their link works, and where its letter went. */
  invitation?: { expires_at: number | null; send_to: string | null } | null;
}

/** A new invitation link, as the server answers it. */
interface Sent {
  link: string;
  /** The shared link that opens the Ortus app (in the QR code). */
  app_link?: string | null;
  expires_at: number;
  sent_to: string | null;
  not_sent: "own_mailbox" | "no_mail" | "not_asked" | null;
  qr_svg: string | null;
}

interface Invited extends Sent {
  email: string;
  name: string;
}

interface Listing {
  users: Person[];
  total: number;
  groups: number;
  without_second_factor: number;
  near_quota: number;
}

interface Device {
  agent: string;
  methods: string;
  last_seen_at: number;
}

const GB = 1024 * 1024 * 1024;


/** Admin › Users & groups: everyone, how they sign in, invitations, quotas. */
@customElement("ortus-admin-users")
export class OrtusAdminUsers extends LitElement {
  static override styles = [
    controls,
    css`
      :host {
        display: flex;
        gap: 24px;
        padding: 32px 24px;
        box-sizing: border-box;
      }
      .main {
        flex: 1;
        min-inline-size: 0;
      }
      .head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 16px;
        flex-wrap: wrap;
      }
      h1 {
        margin: 0 0 4px;
        font-size: 28px;
        font-weight: 600;
      }
      .sub {
        margin: 0;
        color: var(--ortus-text-2);
        font-size: 15px;
      }
      .actions {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .actions label.button {
        margin: 0;
        color: var(--ortus-text);
        font-size: 15px;
      }
      .filters {
        display: flex;
        gap: 8px;
        margin-block: 24px 16px;
        flex-wrap: wrap;
      }
      /* The filter box grows; the photo switch keeps its own size. */
      .filters > input {
        flex: 1;
        min-inline-size: 200px;
      }
      .chip[aria-pressed="true"] {
        border-color: var(--ortus-accent);
        color: var(--ortus-accent);
      }
      table {
        inline-size: 100%;
        border-collapse: separate;
        border-spacing: 0;
        border: 1px solid var(--ortus-line);
        border-radius: 16px;
        overflow: hidden;
        background: var(--ortus-surface);
      }
      th {
        padding: 14px 16px;
        color: var(--ortus-text-3);
        font-size: 13px;
        font-weight: 500;
        text-align: start;
        border-block-end: 1px solid var(--ortus-line);
      }
      td {
        padding: 12px 16px;
        border-block-end: 1px solid var(--ortus-line);
        font-size: 15px;
      }
      tr:last-child td {
        border-block-end: 0;
      }
      tbody tr {
        cursor: pointer;
      }
      tbody tr:hover,
      tbody tr[aria-selected="true"] {
        background: var(--ortus-hover);
      }
      .person {
        display: flex;
        align-items: center;
        gap: 12px;
      }
      .avatar {
        display: flex;
        align-items: center;
        justify-content: center;
        flex: none;
        inline-size: 40px;
        block-size: 40px;
        border-radius: 10px;
        background: var(--ortus-hover);
        color: var(--ortus-accent);
        font-size: 13px;
        font-weight: 600;
      }
      .person small {
        display: block;
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .badge {
        display: inline-block;
        padding: 2px 8px;
        border-radius: 6px;
        font-size: 13px;
      }
      .badge.key,
      .badge.app {
        background: rgba(79, 209, 197, 0.14);
        color: var(--ortus-teal);
      }
      .badge.off {
        background: rgba(255, 122, 110, 0.14);
        color: var(--ortus-red);
      }
      .muted {
        color: var(--ortus-text-3);
        font-size: 14px;
      }
      aside {
        flex: 0 0 300px;
        align-self: flex-start;
        padding: 24px;
        border-radius: 18px;
        border: 1px solid var(--ortus-line);
        background: var(--ortus-surface);
      }
      aside h2 {
        margin: 0;
        font-size: 17px;
      }
      aside h3 {
        margin: 20px 0 8px;
        color: var(--ortus-text-3);
        font-size: 13px;
        font-weight: 500;
      }
      aside .button {
        inline-size: 100%;
        margin-block-start: 8px;
      }
      .danger {
        border-color: rgba(255, 122, 110, 0.6);
        color: var(--ortus-red);
      }
      dialog {
        inline-size: min(440px, calc(100vw - 32px));
        padding: 24px;
        border-radius: 18px;
        border: 1px solid var(--ortus-line-strong);
        background: var(--ortus-surface);
        color: var(--ortus-text);
      }
      dialog::backdrop {
        background: rgba(0, 0, 0, 0.6);
      }
      dialog h2 {
        margin: 0 0 8px;
        font-size: 20px;
      }
      select {
        box-sizing: border-box;
        inline-size: 100%;
        block-size: 44px;
        padding-inline: 12px 34px;
        border-radius: 10px;
        border: 1px solid var(--ortus-line-input);
        background-color: var(--ortus-surface-2);
        color: var(--ortus-text);
        font: inherit;
      }
      .row {
        display: flex;
        gap: 8px;
        justify-content: flex-end;
        margin-block-start: 20px;
      }
      .status {
        margin-block: 12px 0;
        color: var(--ortus-teal);
        font-size: 14px;
      }
      .toggle {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        color: var(--ortus-text-2);
        font-size: 14px;
      }
      .hint {
        margin-block: 6px 0;
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .warning {
        margin-block: 6px 0;
        color: var(--ortus-amber, #f5b14c);
        font-size: 13px;
      }
      .link {
        display: flex;
        gap: 8px;
        margin-block-start: 8px;
      }
      .link input {
        flex: 1;
        min-inline-size: 0;
      }
      .qr {
        display: block;
        inline-size: 200px;
        margin: 16px auto 0;
      }
      .qr svg {
        display: block;
        inline-size: 100%;
        block-size: auto;
        border-radius: 12px;
      }
      @media (max-width: 1100px) {
        :host {
          flex-direction: column;
        }
        aside {
          flex: none;
          align-self: stretch;
        }
        .storage,
        .active {
          display: none;
        }
      }
      /* A phone: the table scrolls sideways inside its card instead of
         being cut off. */
      @media (max-width: 720px) {
        table {
          display: block;
          overflow-x: auto;
        }
      }
    `,
  ];

  private readonly localize = new LocalizeController(this);
  @property({ attribute: false }) me: Me | undefined;
  @state() private listing: Listing | undefined;
  @state() private query = "";
  @state() private filter = "";
  @state() private selected: Person | undefined;
  /** The address typed to confirm removing the selected person. */
  @state() private removeTyped = "";
  @state() private devices: Device[] = [];
  @state() private directory: { connected: boolean; url?: string; base_dn?: string; last_sync_at?: number | null } | undefined;
  @state() private message: { key: MessageKey; error: boolean; args?: Record<string, string | number> } | undefined;
  /** The invitation just made (shown with its link and QR code). */
  @state() private sent: { name: string; email: string; sent: Sent } | undefined;
  @state() private copied = false;
  /** This installation's mail domains (an address there is a mailbox here). */
  @state() private ourDomains: string[] = [];
  @state() private inviteEmail = "";
  /** The links of the last CSV import, for a list to hand out. */
  @state() private imported: Invited[] = [];
  /** Whether people may upload their own photo. */
  @state() private photos: { uploads_allowed: boolean } | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.load().then(() => this.inviteFromLink());
  }

  /** `?invite=owner` (from the overview's "Add a second owner") opens the invitation. */
  private async inviteFromLink(): Promise<void> {
    const role = new URLSearchParams(location.search).get("invite");
    if (!role) return;
    await this.updateComplete;
    const select = this.renderRoot.querySelector<HTMLSelectElement>("#invite-role");
    if (select && [...select.options].some((o) => o.value === role)) select.value = role;
    this.renderRoot.querySelector<HTMLDialogElement>("#invite")?.showModal();
  }

  /** Counts loads, so an older answer (typing in the filter) never overwrites a newer one. */
  private loads = 0;

  private async load(): Promise<void> {
    const params = new URLSearchParams();
    if (this.query) params.set("q", this.query);
    if (this.filter) params.set("filter", this.filter);
    const load = ++this.loads;
    const [listing, directory, domains] = await Promise.all([
      call<Listing>("GET", `/admin/users?${params}`),
      call<{ connected: boolean }>("GET", "/admin/directory").catch(() => undefined),
      call<{ domains: { domain: string }[] }>("GET", "/mail/admin/domains").catch(() => undefined),
    ]);
    if (load !== this.loads) return;
    this.listing = listing;
    this.directory = directory;
    this.ourDomains = (domains?.domains ?? []).map((d) => d.domain.toLowerCase());
    if (!this.photos) this.photos = await call<{ uploads_allowed: boolean }>("GET", "/me/photo").catch(() => undefined);
    if (this.selected) this.selected = listing.users.find((u) => u.id === this.selected!.id) ?? this.selected;
  }

  private async select(person: Person): Promise<void> {
    this.selected = person;
    this.devices = (await call<{ devices: Device[] }>("GET", `/admin/users/${person.id}/devices`)).devices;
  }

  /** Runs `work`; says `done`, or what `work` answers (nothing: the dialog says it). */
  private async act(work: () => Promise<unknown>, done: MessageKey): Promise<void> {
    this.message = undefined;
    try {
      const said = await work();
      const key = typeof said === "string" ? (said as MessageKey) : said === null ? undefined : done;
      this.message = key ? { key, error: false } : undefined;
      await this.load();
    } catch (error) {
      const code = error instanceof ApiError ? error.code : "";
      this.message = {
        key:
          code === "seats_full"
            ? "people.seatsFull"
            : code === "last_owner"
            ? "people.lastOwner"
            : code === "on_hold"
              ? "people.onHold"
            : code === "conflict"
              ? "people.exists"
              : code === "forbidden"
                ? "people.forbidden"
                : code === "bad_request"
                  ? "people.badAddress"
                  : "people.failed",
        error: true,
      };
    }
  }

  /** Whether an address is a mailbox here (one of our mail domains). */
  private ownMailbox(email: string): boolean {
    const domain = email.trim().toLowerCase().split("@")[1];
    return !!domain && this.ourDomains.includes(domain);
  }

  private invite(event: SubmitEvent): void {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const data = new FormData(form);
    const groups = String(data.get("groups") ?? "").split(",").map((g) => g.trim()).filter(Boolean);
    const sendTo = String(data.get("send_to") ?? "").trim();
    void this.act(async () => {
      const answer = await call<Person & Sent>("POST", "/admin/users", {
        email: data.get("email"),
        name: data.get("name"),
        role: data.get("role"),
        groups,
        language: this.localize.lang,
        ...(sendTo ? { send_to: sendTo } : {}),
      });
      form.reset();
      this.inviteEmail = "";
      this.renderRoot.querySelector<HTMLDialogElement>("#invite")?.close();
      this.show(answer.name, answer.email, answer);
      // The dialog says what happened.
      return null;
    }, "people.invited");
  }

  /** Shows a new invitation's link, QR code and where its letter went. */
  private show(name: string, email: string, sent: Sent): void {
    this.sent = { name, email, sent };
    this.copied = false;
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLDialogElement>("#sent")?.showModal());
  }

  /** A new link for someone invited: the letter again, or only the link. */
  private renew(person: Person, send: boolean): void {
    void this.act(async () => {
      const sent = await call<Sent>("POST", `/admin/users/${person.id}/invitation`, { send });
      this.show(person.name, person.email, sent);
      // The dialog says what happened.
      return null;
    }, "people.invited");
  }

  private reset(person: Person): void {
    void this.act(async () => {
      const sent = await call<Sent>("POST", `/admin/users/${person.id}/reset`);
      this.show(person.name, person.email, sent);
    }, "people.resetDone");
  }

  private async copyLink(): Promise<void> {
    if (!this.sent) return;
    try {
      await navigator.clipboard.writeText(this.sent.sent.link);
      this.copied = true;
    } catch {
      this.renderRoot.querySelector<HTMLInputElement>("#sent-link")?.select();
    }
  }

  private date(ms: number | null | undefined): string {
    return ms ? new Intl.DateTimeFormat(this.localize.lang, { dateStyle: "medium", timeStyle: "short" }).format(ms) : "";
  }

  /** The last import's links as a CSV file to save. */
  private downloadLinks(): void {
    const quote = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const lines = [
      "email,name,link,letter_to,valid_until",
      ...this.imported.map((i) => [i.email, i.name, i.link, i.sent_to ?? "", new Date(i.expires_at).toISOString()].map(quote).join(",")),
    ];
    const url = URL.createObjectURL(new Blob([lines.join("\n") + "\n"], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "ortus-invitations.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  private async importFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const text = await file.text();
    input.value = "";
    this.message = undefined;
    try {
      const result = await call<{ added: string[]; invited?: Invited[]; failed: { line: number }[] }>("POST", "/admin/users/import", text);
      this.imported = result.invited ?? [];
      this.message = { key: "people.imported", error: result.failed.length > 0, args: { added: result.added.length, failed: result.failed.length } };
      await this.load();
    } catch {
      this.message = { key: "people.failed", error: true };
    }
  }

  private connectDirectory(event: SubmitEvent): void {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const data = Object.fromEntries(new FormData(form).entries());
    void this.act(async () => {
      await call("PUT", "/admin/directory", data);
      this.renderRoot.querySelector<HTMLDialogElement>("#directory")?.close();
    }, "people.directoryConnected");
  }

  private async syncDirectory(): Promise<void> {
    this.message = undefined;
    try {
      const result = await call<{ created: number; updated: number; groups: number; seats_full?: boolean }>("POST", "/admin/directory/sync");
      this.message = result.seats_full
        ? { key: "people.directorySeatsFull", error: true, args: { created: result.created } }
        : { key: "people.directorySynced", error: false, args: { created: result.created, updated: result.updated, groups: result.groups } };
      await this.load();
    } catch {
      this.message = { key: "people.directoryFailed", error: true };
    }
  }

  private change(person: Person, change: Record<string, unknown>, done: MessageKey): void {
    void this.act(() => call("PATCH", `/admin/users/${person.id}`, change), done);
  }

  private secondFactor(person: Person) {
    const key: MessageKey = person.sign_in === "key" ? "people.key" : person.sign_in === "app" ? "people.app" : "people.off";
    return html`<span class="badge ${person.sign_in}">${t(this.localize, key)}</span>`;
  }

  private ago(ms: number | null): string {
    if (!ms) return t(this.localize, "people.never");
    const minutes = Math.round((Date.now() - ms) / 60_000);
    if (minutes < 5) return t(this.localize, "people.now");
    return new Intl.RelativeTimeFormat(this.localize.lang, { numeric: "auto" }).format(
      minutes < 60 ? -minutes : minutes < 1440 ? -Math.round(minutes / 60) : -Math.round(minutes / 1440),
      minutes < 60 ? "minute" : minutes < 1440 ? "hour" : "day",
    );
  }

  private panel(person: Person) {
    const role: MessageKey = person.role === "owner" ? "people.owner" : person.role === "admin" ? "people.admin" : "people.member";
    return html`
      <aside aria-label=${person.name}>
        <div class="person">
          <ortus-avatar size="44" radius="12" .name=${person.name} .user=${person.id}></ortus-avatar>
          <div><h2>${person.name}</h2><small class="muted">${person.email}</small></div>
        </div>
        <h3>${t(this.localize, "people.role")}</h3>
        <select aria-label=${t(this.localize, "people.role")} @change=${(e: Event) => this.change(person, { role: (e.target as HTMLSelectElement).value }, "people.saved")}>
          ${(["member", "admin", "owner"] as const).map(
            (r) => html`<option value=${r} ?selected=${person.role === r} ?disabled=${r === "owner" && this.me?.role !== "owner"}>${t(this.localize, `people.${r}` as MessageKey)}</option>`,
          )}
        </select>
        <h3>${t(this.localize, "people.quota")}</h3>
        <select
          aria-label=${t(this.localize, "people.quota")}
          @change=${(e: Event) => {
            const gb = Number((e.target as HTMLSelectElement).value);
            this.change(person, gb ? { quota_bytes: gb * GB } : { clear_quota: true }, "people.saved");
          }}
        >
          ${[0, 1, 5, 10, 25, 50, 100].map(
            (gb) => html`<option value=${gb} ?selected=${(person.quota_bytes ?? 0) === gb * GB}>${gb ? `${gb} GB` : t(this.localize, "people.noQuota")}</option>`,
          )}
        </select>
        <h3>${t(this.localize, "people.devices")}</h3>
        ${this.devices.length
          ? this.devices.map((d) => html`<p class="muted">${d.agent.split(" ")[0] || d.methods} · ${this.ago(d.last_seen_at)}</p>`)
          : html`<p class="muted">${t(this.localize, "people.noDevices")}</p>`}
        ${person.state === "invited"
          ? html`
              <h3>${t(this.localize, "people.invitation")}</h3>
              <p class="muted">
                ${person.invitation?.expires_at
                  ? t(this.localize, "people.invitationOpen", { date: this.date(person.invitation.expires_at) })
                  : t(this.localize, "people.noInvitation")}
                ${person.invitation?.send_to ? html`<br />${t(this.localize, "people.invitationLetter", { address: person.invitation.send_to })}` : nothing}
              </p>
              <button class="button" @click=${() => this.renew(person, true)}>${t(this.localize, "people.sendAgain")}</button>
              <button class="button" @click=${() => this.renew(person, false)}>${t(this.localize, "people.newLink")}</button>
              ${person.invitation
                ? html`<button class="button danger" @click=${() => this.act(() => call("DELETE", `/admin/users/${person.id}/invitation`), "people.withdrawn")}>
                    ${t(this.localize, "people.withdraw")}
                  </button>`
                : nothing}
            `
          : html`<button class="button" @click=${() => this.reset(person)}>${t(this.localize, "people.reset")}</button>`}
        <button class="button" @click=${() => this.act(async () => { await call("DELETE", `/admin/users/${person.id}/photo`); photoChanged(); }, "people.photoRemoved")}>
          ${t(this.localize, "people.removePhoto")}
        </button>
        ${person.state === "suspended"
          ? html`<button class="button" @click=${() => this.change(person, { state: "active" }, "people.reactivated")}>${t(this.localize, "people.reactivate")}</button>`
          : html`<button class="button danger" ?disabled=${person.id === this.me?.id} @click=${() => this.change(person, { state: "suspended" }, "people.suspended")}>${t(this.localize, "people.suspend")}</button>`}
        ${this.me?.role === "owner" && person.id !== this.me?.id
          ? html`<button
              class="button danger"
              @click=${() => {
                this.removeTyped = "";
                this.renderRoot.querySelector<HTMLDialogElement>("#remove")?.showModal();
              }}
            >
              ${t(this.localize, "people.remove")}
            </button>`
          : nothing}
        <p class="muted">${t(this.localize, role)} · ${t(this.localize, `people.state.${person.state}` as MessageKey)}</p>
      </aside>
      <dialog id="remove" aria-labelledby="remove-title">
        <h2 id="remove-title">${t(this.localize, "people.removeTitle", { name: person.name })}</h2>
        <p>${t(this.localize, "people.removeLead", { name: person.name })}</p>
        <label for="remove-confirm">${t(this.localize, "people.removeType", { email: person.email })}</label>
        <input id="remove-confirm" autocomplete="off" .value=${this.removeTyped} @input=${(e: Event) => (this.removeTyped = (e.target as HTMLInputElement).value)} />
        <div class="row">
          <button class="button" @click=${() => this.renderRoot.querySelector<HTMLDialogElement>("#remove")?.close()}>${t(this.localize, "people.cancel")}</button>
          <button
            class="button danger"
            ?disabled=${this.removeTyped.trim().toLowerCase() !== person.email.toLowerCase()}
            @click=${() => {
              this.renderRoot.querySelector<HTMLDialogElement>("#remove")?.close();
              void this.act(async () => {
                await call("DELETE", `/admin/users/${person.id}`, { confirm: this.removeTyped.trim() });
                this.selected = undefined;
              }, "people.removed");
            }}
          >
            ${t(this.localize, "people.removeConfirm")}
          </button>
        </div>
      </dialog>
    `;
  }

  override render() {
    const l = this.listing;
    if (!l) return nothing;
    return html`
      <div class="main">
        <div class="head">
          <div>
            <h1>${t(this.localize, "admin.users")}</h1>
            <p class="sub">${t(this.localize, "people.count", { count: l.total })} · ${t(this.localize, "people.groups", { count: l.groups })}</p>
          </div>
          <div class="actions">
            ${this.directory?.connected
              ? html`<button class="button" @click=${this.syncDirectory}>${t(this.localize, "people.syncDirectory")}</button>`
              : this.me?.role === "owner"
                ? html`<button class="button" @click=${() => this.renderRoot.querySelector<HTMLDialogElement>("#directory")?.showModal()}>${t(this.localize, "people.connectDirectory")}</button>`
                : nothing}
            <label class="button" for="csv">${t(this.localize, "people.import")}</label>
            <input id="csv" type="file" accept=".csv,text/csv" hidden @change=${this.importFile} />
            <button class="button primary" @click=${() => this.renderRoot.querySelector<HTMLDialogElement>("#invite")?.showModal()}>${t(this.localize, "people.invite")}</button>
          </div>
        </div>
        ${this.message
          ? html`<p class=${this.message.error ? "error" : "status"} role=${this.message.error ? "alert" : "status"}>${t(this.localize, this.message.key, this.message.args)}</p>`
          : nothing}
        ${this.imported.length
          ? html`<p><button class="button" @click=${this.downloadLinks}>${t(this.localize, "people.downloadLinks")}</button></p>`
          : nothing}
        <div class="filters">
          <input
            type="search"
            aria-label=${t(this.localize, "people.filter")}
            placeholder=${t(this.localize, "people.filter")}
            .value=${this.query}
            @input=${(e: Event) => {
              this.query = (e.target as HTMLInputElement).value;
              void this.load();
            }}
          />
          <button class="button chip" aria-pressed=${this.filter === "no_2fa" ? "true" : "false"} @click=${() => { this.filter = this.filter === "no_2fa" ? "" : "no_2fa"; void this.load(); }}>
            ${t(this.localize, "people.no2fa", { count: l.without_second_factor })}
          </button>
          <button class="button chip" aria-pressed=${this.filter === "near_quota" ? "true" : "false"} @click=${() => { this.filter = this.filter === "near_quota" ? "" : "near_quota"; void this.load(); }}>
            ${t(this.localize, "people.nearQuota", { count: l.near_quota })}
          </button>
          ${this.photos
            ? html`<label class="toggle">
                <input
                  type="checkbox"
                  role="switch"
                  .checked=${this.photos.uploads_allowed}
                  @change=${(e: Event) => {
                    const allowed = (e.target as HTMLInputElement).checked;
                    void this.act(async () => {
                      await call("PUT", "/admin/photos", { allowed });
                      this.photos = { uploads_allowed: allowed };
                    }, "people.saved");
                  }}
                />
                ${t(this.localize, "people.photosAllowed")}
              </label>`
            : nothing}
        </div>
        <table>
          <thead>
            <tr>
              <th>${t(this.localize, "people.person")}</th>
              <th>${t(this.localize, "people.role")}</th>
              <th class="storage">${t(this.localize, "people.storage")}</th>
              <th>${t(this.localize, "people.signIn")}</th>
              <th class="active">${t(this.localize, "people.lastActive")}</th>
            </tr>
          </thead>
          <tbody>
            ${l.users.map(
              (p) => html`<tr aria-selected=${this.selected?.id === p.id ? "true" : "false"} tabindex="0" @click=${() => this.select(p)} @keydown=${(e: KeyboardEvent) => e.key === "Enter" && this.select(p)}>
                <td>
                  <div class="person">
                    <ortus-avatar size="32" radius="9" .name=${p.name} .user=${p.id}></ortus-avatar>
                    <div>${p.name}${p.id === this.me?.id ? html` (${t(this.localize, "people.you")})` : nothing}<small>${p.email}</small></div>
                  </div>
                </td>
                <td>${t(this.localize, `people.${p.role}` as MessageKey)}${p.state !== "active" ? html`<small class="muted"> · ${t(this.localize, `people.state.${p.state}` as MessageKey)}</small>` : nothing}</td>
                <td class="storage muted">${p.quota_bytes ? `${(p.used_bytes / GB).toFixed(1)} / ${Math.round(p.quota_bytes / GB)} GB` : `${(p.used_bytes / GB).toFixed(1)} GB`}</td>
                <td>${this.secondFactor(p)}</td>
                <td class="active muted">${p.state === "invited" ? t(this.localize, "people.never") : this.ago(p.last_active)}</td>
              </tr>`,
            )}
          </tbody>
        </table>
      </div>
      ${this.selected ? this.panel(this.selected) : nothing}
      <dialog id="directory" aria-labelledby="directory-title">
        <form @submit=${this.connectDirectory}>
          <h2 id="directory-title">${t(this.localize, "people.connectDirectory")}</h2>
          <label for="d-url">${t(this.localize, "people.directoryUrl")}</label>
          <input id="d-url" name="url" required placeholder="ldaps://directory.example.org" />
          <label for="d-bind">${t(this.localize, "people.directoryBind")}</label>
          <input id="d-bind" name="bind_dn" required />
          <label for="d-password">${t(this.localize, "people.directoryPassword")}</label>
          <input id="d-password" name="password" type="password" autocomplete="off" required />
          <label for="d-base">${t(this.localize, "people.directoryBase")}</label>
          <input id="d-base" name="base_dn" required placeholder="dc=example,dc=org" />
          <div class="row">
            <button type="button" class="button" @click=${() => this.renderRoot.querySelector<HTMLDialogElement>("#directory")?.close()}>${t(this.localize, "people.cancel")}</button>
            <button class="button primary">${t(this.localize, "people.connect")}</button>
          </div>
        </form>
      </dialog>
      <dialog id="invite" aria-labelledby="invite-title">
        <form @submit=${this.invite}>
          <h2 id="invite-title">${t(this.localize, "people.invite")}</h2>
          <label for="invite-name">${t(this.localize, "people.name")}</label>
          <input id="invite-name" name="name" required maxlength="200" />
          <label for="invite-email">${t(this.localize, "people.email")}</label>
          <input id="invite-email" name="email" type="email" required @input=${(e: Event) => (this.inviteEmail = (e.target as HTMLInputElement).value)} />
          <label for="invite-send-to">${t(this.localize, "people.sendTo")}</label>
          <input id="invite-send-to" name="send_to" type="email" aria-describedby="invite-send-to-hint" />
          ${this.ownMailbox(this.inviteEmail)
            ? html`<p id="invite-send-to-hint" class="warning">${t(this.localize, "people.ownMailbox", { email: this.inviteEmail.trim() })}</p>`
            : html`<p id="invite-send-to-hint" class="hint">${t(this.localize, "people.sendToHint")}</p>`}
          <label for="invite-role">${t(this.localize, "people.role")}</label>
          <select id="invite-role" name="role">
            <option value="member">${t(this.localize, "people.member")}</option>
            <option value="admin">${t(this.localize, "people.admin")}</option>
            ${this.me?.role === "owner" ? html`<option value="owner">${t(this.localize, "people.owner")}</option>` : nothing}
          </select>
          <label for="invite-groups">${t(this.localize, "people.groupsField")}</label>
          <input id="invite-groups" name="groups" />
          <div class="row">
            <button type="button" class="button" @click=${() => this.renderRoot.querySelector<HTMLDialogElement>("#invite")?.close()}>${t(this.localize, "people.cancel")}</button>
            <button class="button primary">${t(this.localize, "people.send")}</button>
          </div>
        </form>
      </dialog>
      <dialog id="sent" aria-labelledby="sent-title" @close=${() => (this.sent = undefined)}>
        ${this.sent
          ? html`
              <h2 id="sent-title">${t(this.localize, "people.invitationFor", { name: this.sent.name })}</h2>
              <p class=${this.sent.sent.sent_to ? "status" : "warning"} role="status">
                ${this.sent.sent.sent_to
                  ? t(this.localize, "people.sentTo", { address: this.sent.sent.sent_to })
                  : t(this.localize, `people.notSent.${this.sent.sent.not_sent ?? "no_mail"}` as MessageKey, { email: this.sent.email })}
              </p>
              <label for="sent-link">${t(this.localize, "people.link")}</label>
              <div class="link">
                <input id="sent-link" readonly .value=${this.sent.sent.link} @focus=${(e: Event) => (e.target as HTMLInputElement).select()} />
                <button class="button" @click=${this.copyLink}>${this.copied ? t(this.localize, "people.copied") : t(this.localize, "people.copy")}</button>
              </div>
              <p class="hint">${t(this.localize, "people.validUntil", { date: this.date(this.sent.sent.expires_at) })}</p>
              ${this.sent.sent.qr_svg
                ? html`<span class="qr" role="img" aria-label=${t(this.localize, "people.qr")}>${unsafeSVG(this.sent.sent.qr_svg)}</span>
                    <p class="hint">${t(this.localize, "people.qrHint")}</p>`
                : nothing}
              <div class="row">
                <button class="button primary" @click=${() => this.renderRoot.querySelector<HTMLDialogElement>("#sent")?.close()}>${t(this.localize, "people.done")}</button>
              </div>
            `
          : nothing}
      </dialog>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ortus-admin-users": OrtusAdminUsers;
  }
}
