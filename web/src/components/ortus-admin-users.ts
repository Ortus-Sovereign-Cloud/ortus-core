import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { unsafeSVG } from "lit/directives/unsafe-svg.js";
import { LocalizeController } from "@lit-material/core/localize.js";
import { ApiError, call, site, type Me } from "../api.js";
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

interface Group {
  id: string;
  name: string;
  members: number;
}

type Bulk = "group" | "role" | "reset" | "suspend";

const GB = 1024 * 1024 * 1024;


/** Admin › Users & groups: everyone, how they sign in, invitations, quotas. */
@customElement("ortus-admin-users")
export class OrtusAdminUsers extends LitElement {
  static override styles = [
    controls,
    css`
      :host {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        gap: 20px;
        padding: 28px 32px 40px;
        box-sizing: border-box;
      }
      .main {
        display: flex;
        flex-direction: column;
        gap: 16px;
        flex: 999 1 560px;
        min-inline-size: 0;
      }
      .head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 12px;
      }
      h1 {
        margin: 0;
        font-size: 30px;
        font-weight: 600;
        letter-spacing: -0.02em;
      }
      .sub {
        margin: 0;
        color: var(--ortus-text-3);
        font-size: 14px;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        margin-inline-start: auto;
      }
      .actions .button,
      .actions label.button {
        block-size: 44px;
        margin: 0;
        color: var(--ortus-text);
        font-size: 14px;
      }
      .actions .button.primary {
        color: var(--ortus-bg);
      }
      .filters {
        display: flex;
        gap: 8px;
        flex-wrap: wrap;
      }
      /* The filter box grows; the photo switch keeps its own size. */
      .filters > input {
        flex: 1;
        min-inline-size: min(200px, 100%);
      }
      .chip {
        block-size: 44px;
        font-size: 14px;
        font-weight: 500;
      }
      .chip[aria-pressed="true"] {
        border-color: var(--ortus-accent);
        color: var(--ortus-accent);
      }
      /* The bulk bar: glass, staying in view while the list scrolls. */
      .bulk {
        position: sticky;
        inset-block-start: 8px;
        z-index: 2;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 10px;
        padding: 10px 14px;
        border-radius: 12px;
        border: 1px solid var(--ortus-glass-line);
        background: var(--ortus-glass-strong, var(--ortus-glass));
        box-shadow: var(--ortus-glass-shadow);
        backdrop-filter: blur(16px);
        -webkit-backdrop-filter: blur(16px);
      }
      .bulk strong {
        font-size: 14px;
        margin-inline-end: 4px;
      }
      .bulk .button {
        block-size: 40px;
        padding-inline: 12px;
        border-radius: 8px;
        font-size: 14px;
        font-weight: 500;
      }
      .bulk .clear {
        margin-inline-start: auto;
      }
      .results {
        margin: 0;
        padding: 12px 16px;
        border-radius: 12px;
        border: 1px solid var(--ortus-line);
        background: var(--ortus-surface);
        font-size: 14px;
      }
      .results ul {
        margin: 6px 0 0;
        padding-inline-start: 20px;
        color: var(--ortus-red);
      }
      .table {
        overflow-x: auto;
        border: 1px solid var(--ortus-line);
        border-radius: 16px;
        background: var(--ortus-surface);
      }
      table {
        inline-size: 100%;
        min-inline-size: 760px;
        border-collapse: collapse;
        font-size: 14px;
      }
      th {
        padding: 12px 14px;
        color: var(--ortus-text-3);
        font-size: 12px;
        font-weight: 500;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        text-align: start;
      }
      td {
        padding: 10px 14px;
        border-block-start: 1px solid var(--ortus-line);
      }
      th.pick,
      td.pick {
        inline-size: 44px;
        padding-block: 0;
        padding-inline: 4px;
      }
      .pick label {
        display: flex;
        align-items: center;
        justify-content: center;
        inline-size: 44px;
        block-size: 44px;
        margin: 0;
        cursor: pointer;
      }
      tbody tr {
        cursor: pointer;
      }
      tbody tr:hover,
      tbody tr[aria-selected="true"],
      tbody tr.picked {
        background: var(--ortus-current);
      }
      tbody tr:focus-visible {
        outline: 2px solid var(--ortus-accent);
        outline-offset: -2px;
      }
      .person {
        display: flex;
        align-items: center;
        gap: 12px;
      }
      .person strong {
        display: block;
        font-weight: 500;
      }
      .person small,
      td small {
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .key,
      .app {
        color: var(--ortus-lime);
      }
      .off {
        color: var(--ortus-orange);
      }
      .muted {
        color: var(--ortus-text-3);
        font-size: 14px;
      }
      .footnote {
        margin: 0;
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .side {
        display: flex;
        flex-direction: column;
        gap: 16px;
        flex: 1 1 260px;
        min-inline-size: 0;
      }
      aside {
        padding: 18px;
        border-radius: 16px;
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
      .groups {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .groups h2 {
        margin: 0 0 4px;
        color: var(--ortus-text-3);
        font-size: 13px;
        font-weight: 600;
        letter-spacing: 0.06em;
        text-transform: uppercase;
      }
      .group {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-block-size: 44px;
        padding: 0 8px;
        margin-inline: -8px;
        border: 0;
        border-radius: 8px;
        background: none;
        color: var(--ortus-text);
        font: inherit;
        font-size: 15px;
        text-align: start;
        cursor: pointer;
      }
      .group:hover {
        background: var(--ortus-hover);
      }
      .group:focus-visible {
        outline: 2px solid var(--ortus-accent);
        outline-offset: 2px;
      }
      .group span:last-child {
        color: var(--ortus-text-3);
      }
      .groups .button {
        block-size: 44px;
        margin-block-start: 6px;
      }
      .members {
        margin: 8px 0 0;
        padding: 0;
        list-style: none;
      }
      .members li {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-block-size: 44px;
        border-block-end: 1px solid var(--ortus-line);
      }
      .members small {
        display: block;
        color: var(--ortus-text-3);
        font-size: 13px;
      }
      .add-member {
        display: flex;
        gap: 8px;
        align-items: center;
      }
      .add-member select {
        flex: 1;
        min-inline-size: 0;
      }
      .danger {
        border-color: rgba(255, 122, 110, 0.6);
        color: var(--ortus-red);
      }
      dialog {
        inline-size: min(440px, calc(100vw - 32px));
        box-sizing: border-box;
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
        flex-wrap: wrap;
        gap: 8px;
        justify-content: flex-end;
        margin-block-start: 20px;
      }
      .status {
        margin-block: 0;
        color: var(--ortus-teal);
        font-size: 14px;
      }
      .toggle {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        min-block-size: 44px;
        margin: 0;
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
      .sr {
        position: absolute;
        inline-size: 1px;
        block-size: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      @media (max-width: 720px) {
        /* Phones: every control a finger's size. */
        .button,
        select,
        input:not([type="checkbox"]):not([type="radio"]) {
          min-block-size: 44px;
        }
        :host {
          padding: 20px 16px 32px;
        }
        h1 {
          font-size: 24px;
        }
        .actions {
          margin-inline-start: 0;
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
  /** The people ticked for a bulk action, by id. */
  @state() private picked = new Set<string>();
  /** The bulk action whose dialog is open. */
  @state() private bulk: Bulk | undefined;
  @state() private bulkBusy = false;
  /** What the last bulk action did, and for whom it did not. */
  @state() private results: { done: number; total: number; failed: { name: string; reason: MessageKey }[] } | undefined;
  @state() private groupList: Group[] = [];
  /** Everyone, unfiltered: the members of each group come from it. */
  @state() private everyone: Person[] = [];
  /** The group whose people are open in its dialog. */
  @state() private openGroup: Group | undefined;
  @state() private groupMessage: { key: MessageKey; error: boolean } | undefined;
  @state() private deletingGroup = false;
  /** Hosted Ortus seen by an owner: the plan each person's seat is on. */
  @state() private seats: { plan: MessageKey; used: number; of: number | null } | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.load().then(() => this.inviteFromLink());
    void this.loadSeats();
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
    // Ticks stay only on people still shown.
    const shown = new Set(listing.users.map((u) => u.id));
    if ([...this.picked].some((id) => !shown.has(id))) this.picked = new Set([...this.picked].filter((id) => shown.has(id)));
    void this.loadGroups();
  }

  /** The groups with their counts, and everyone (for the groups' members). */
  private async loadGroups(): Promise<void> {
    const [groups, all] = await Promise.all([
      call<{ groups: Group[] }>("GET", "/admin/groups").catch(() => undefined),
      this.query || this.filter ? call<Listing>("GET", "/admin/users").catch(() => undefined) : Promise.resolve(this.listing),
    ]);
    if (groups) this.groupList = groups.groups;
    if (all) this.everyone = all.users;
    if (this.openGroup) this.openGroup = this.groupList.find((g) => g.id === this.openGroup!.id);
  }

  /** In hosted Ortus, an owner sees the seats: used of bought, and the plan. */
  private async loadSeats(): Promise<void> {
    const about = await site().catch(() => undefined);
    if (!about?.hosted || this.me?.role !== "owner") return;
    const billing = await call<{ plan: string; unlimited: boolean; seats: number | null; seats_used: number }>("GET", "/workspace/billing").catch(() => undefined);
    if (!billing) return;
    this.seats = {
      plan: billing.unlimited ? "console.unlimited" : billing.plan === "team" ? "console.team" : "console.free",
      used: billing.seats_used,
      of: billing.seats,
    };
  }

  private async select(person: Person): Promise<void> {
    this.selected = person;
    this.devices = (await call<{ devices: Device[] }>("GET", `/admin/users/${person.id}/devices`)).devices;
  }

  /** Runs `work`; says `done`, or what `work` answers (nothing: the dialog says it). */
  private async act(work: () => Promise<unknown>, done: MessageKey): Promise<void> {
    this.message = undefined;
    this.results = undefined;
    try {
      const said = await work();
      const key = typeof said === "string" ? (said as MessageKey) : said === null ? undefined : done;
      this.message = key ? { key, error: false } : undefined;
      await this.load();
    } catch (error) {
      this.message = { key: this.reason(error), error: true };
    }
  }

  /** What a refusal says to the administrator. */
  private reason(error: unknown): MessageKey {
    const code = error instanceof ApiError ? error.code : "";
    return code === "seats_full"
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
                : "people.failed";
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
    this.results = undefined;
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
    this.results = undefined;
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
    const key: MessageKey = person.sign_in === "key" ? "people.passkey" : person.sign_in === "app" ? "people.authenticator" : "people.notSetUp";
    return html`<span class=${person.sign_in}>${t(this.localize, key)}</span>`;
  }

  /** Ticks or unticks a person for a bulk action. */
  private pick(person: Person, on: boolean): void {
    const picked = new Set(this.picked);
    if (on) picked.add(person.id);
    else picked.delete(person.id);
    this.picked = picked;
  }

  private pickAll(on: boolean): void {
    this.picked = on ? new Set(this.listing?.users.map((u) => u.id) ?? []) : new Set();
  }

  private openBulk(bulk: Bulk): void {
    this.bulk = bulk;
    this.results = undefined;
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLDialogElement>("#bulk")?.showModal());
  }

  private closeBulk(): void {
    this.renderRoot.querySelector<HTMLDialogElement>("#bulk")?.close();
  }

  /**
   * A bulk action, person by person with each one's own endpoint: what
   * one person's refusal says is listed afterwards, the rest go on.
   */
  private async runBulk(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const bulk = this.bulk;
    if (!bulk || !this.listing) return;
    const data = new FormData(event.target as HTMLFormElement);
    const people = this.listing.users.filter((u) => this.picked.has(u.id));
    const group = String(data.get("group") ?? "");
    const newRole = String(data.get("role") ?? "member");
    this.bulkBusy = true;
    const failed: { name: string; reason: MessageKey }[] = [];
    const links: Invited[] = [];
    let done = 0;
    for (const person of people) {
      // Not oneself: suspending or resetting would sign the administrator out.
      if ((bulk === "suspend" || bulk === "reset") && person.id === this.me?.id) {
        failed.push({ name: person.name, reason: "people.notYourself" });
        continue;
      }
      try {
        if (bulk === "group") {
          await call("POST", `/admin/groups/${encodeURIComponent(group)}/members`, { add: [person.id] });
        } else if (bulk === "role") {
          await call("PATCH", `/admin/users/${person.id}`, { role: newRole });
        } else if (bulk === "suspend") {
          await call("PATCH", `/admin/users/${person.id}`, { state: "suspended" });
        } else {
          const sent = await call<Sent>("POST", `/admin/users/${person.id}/reset`);
          links.push({ ...sent, email: person.email, name: person.name });
        }
        done += 1;
      } catch (error) {
        failed.push({ name: person.name, reason: this.reason(error) });
      }
    }
    this.bulkBusy = false;
    this.closeBulk();
    this.picked = new Set();
    this.message = undefined;
    // New links to hand out (the letters went where mail goes).
    if (links.length) this.imported = links;
    this.results = { done, total: people.length, failed };
    await this.load();
  }

  private bulkDialog() {
    const count = this.picked.size;
    const bulk = this.bulk;
    const title: MessageKey =
      bulk === "group" ? "people.addToGroupTitle" : bulk === "role" ? "people.changeRoleTitle" : bulk === "reset" ? "people.resetTitle" : "people.suspendTitle";
    return html`<dialog id="bulk" aria-labelledby="bulk-title" @close=${() => (this.bulk = undefined)}>
      ${bulk
        ? html`<form @submit=${this.runBulk}>
            <h2 id="bulk-title">${t(this.localize, title, { count })}</h2>
            ${bulk === "group"
              ? this.groupList.length
                ? html`<label for="bulk-group">${t(this.localize, "people.group")}</label>
                    <select id="bulk-group" name="group">
                      ${this.groupList.map((g) => html`<option value=${g.id}>${g.name}</option>`)}
                    </select>`
                : html`<p class="hint">${t(this.localize, "people.noGroups")}</p>`
              : bulk === "role"
                ? html`<label for="bulk-role">${t(this.localize, "people.role")}</label>
                    <select id="bulk-role" name="role">
                      <option value="member">${t(this.localize, "people.member")}</option>
                      <option value="admin">${t(this.localize, "people.admin")}</option>
                      ${this.me?.role === "owner" ? html`<option value="owner">${t(this.localize, "people.owner")}</option>` : nothing}
                    </select>`
                : html`<p>${t(this.localize, bulk === "reset" ? "people.resetLead" : "people.suspendLead")}</p>`}
            <div class="row">
              <button type="button" class="button" @click=${this.closeBulk}>${t(this.localize, "people.cancel")}</button>
              <button
                class="button ${bulk === "suspend" ? "danger" : "primary"}"
                ?disabled=${this.bulkBusy || (bulk === "group" && !this.groupList.length)}
              >
                ${t(this.localize, bulk === "group" ? "people.addToGroup" : bulk === "role" ? "people.changeRole" : bulk === "reset" ? "people.resetBulk" : "people.suspend")}
              </button>
            </div>
          </form>`
        : nothing}
    </dialog>`;
  }

  /** The members of a group: everyone whose groups name it. */
  private membersOf(group: Group): Person[] {
    return this.everyone.filter((p) => p.groups.includes(group.name));
  }

  private showGroup(group: Group): void {
    this.openGroup = group;
    this.groupMessage = undefined;
    this.deletingGroup = false;
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLDialogElement>("#group")?.showModal());
  }

  private async changeMembers(group: Group, change: { add?: string[]; remove?: string[] }): Promise<void> {
    this.groupMessage = undefined;
    try {
      const answer = await call<{ groups: Group[] }>("POST", `/admin/groups/${encodeURIComponent(group.id)}/members`, change);
      this.groupList = answer.groups;
      this.openGroup = answer.groups.find((g) => g.id === group.id);
      await this.load();
    } catch (error) {
      this.groupMessage = { key: this.reason(error), error: true };
    }
  }

  private async makeGroup(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const name = String(new FormData(form).get("name") ?? "").trim();
    this.groupMessage = undefined;
    try {
      const answer = await call<{ groups: Group[] }>("POST", "/admin/groups", { name });
      this.groupList = answer.groups;
      form.reset();
      this.renderRoot.querySelector<HTMLDialogElement>("#new-group")?.close();
      this.results = undefined;
      this.message = { key: "people.groupMade", error: false };
      await this.load();
    } catch (error) {
      const code = error instanceof ApiError ? error.code : "";
      this.groupMessage = { key: code === "conflict" ? "people.groupExists" : this.reason(error), error: true };
    }
  }

  private async deleteGroup(group: Group): Promise<void> {
    try {
      await call("DELETE", `/admin/groups/${encodeURIComponent(group.id)}`);
      this.renderRoot.querySelector<HTMLDialogElement>("#group")?.close();
      this.results = undefined;
      this.message = { key: "people.groupDeleted", error: false };
      await this.load();
    } catch (error) {
      this.groupMessage = { key: this.reason(error), error: true };
    }
  }

  private groupsPanel() {
    return html`<aside class="groups" aria-labelledby="groups-title">
      <h2 id="groups-title">${t(this.localize, "people.groupsTitle")}</h2>
      ${this.groupList.length
        ? this.groupList.map(
            (g) => html`<button
              class="group"
              aria-label=${t(this.localize, "people.groupCount", { name: g.name, count: g.members })}
              @click=${() => this.showGroup(g)}
            >
              <span>${g.name}</span><span>${g.members}</span>
            </button>`,
          )
        : html`<p class="muted">${t(this.localize, "people.noGroupsYet")}</p>`}
      <button
        class="button"
        @click=${() => {
          this.groupMessage = undefined;
          this.renderRoot.querySelector<HTMLDialogElement>("#new-group")?.showModal();
        }}
      >
        ${t(this.localize, "people.newGroup")}
      </button>
    </aside>`;
  }

  private groupDialogs() {
    const group = this.openGroup;
    const members = group ? this.membersOf(group) : [];
    const others = group ? this.everyone.filter((p) => !p.groups.includes(group.name)) : [];
    const said = this.groupMessage
      ? html`<p class=${this.groupMessage.error ? "error" : "status"} role=${this.groupMessage.error ? "alert" : "status"}>${t(this.localize, this.groupMessage.key)}</p>`
      : nothing;
    return html`<dialog id="new-group" aria-labelledby="new-group-title">
        <form @submit=${this.makeGroup}>
          <h2 id="new-group-title">${t(this.localize, "people.newGroup")}</h2>
          <label for="group-name">${t(this.localize, "people.groupName")}</label>
          <input id="group-name" name="name" required maxlength="100" autocomplete="off" />
          ${said}
          <div class="row">
            <button type="button" class="button" @click=${() => this.renderRoot.querySelector<HTMLDialogElement>("#new-group")?.close()}>${t(this.localize, "people.cancel")}</button>
            <button class="button primary">${t(this.localize, "people.makeGroup")}</button>
          </div>
        </form>
      </dialog>
      <dialog id="group" aria-labelledby="group-title" @close=${() => (this.openGroup = undefined)}>
        ${group
          ? html`<h2 id="group-title">${group.name}</h2>
              <p class="muted">${t(this.localize, "people.count", { count: members.length })}</p>
              ${members.length
                ? html`<ul class="members">
                    ${members.map(
                      (p) => html`<li>
                        <span>${p.name}<small>${p.email}</small></span>
                        <button
                          class="button"
                          aria-label=${t(this.localize, "people.removeFrom", { name: p.name, group: group.name })}
                          @click=${() => this.changeMembers(group, { remove: [p.id] })}
                        >
                          ${t(this.localize, "settings.remove")}
                        </button>
                      </li>`,
                    )}
                  </ul>`
                : html`<p class="hint">${t(this.localize, "people.noMembers")}</p>`}
              ${others.length
                ? html`<label for="group-add">${t(this.localize, "people.addPerson")}</label>
                    <div class="add-member">
                      <select id="group-add">
                        ${others.map((p) => html`<option value=${p.id}>${p.name} · ${p.email}</option>`)}
                      </select>
                      <button
                        class="button"
                        @click=${() => {
                          const id = this.renderRoot.querySelector<HTMLSelectElement>("#group-add")?.value;
                          if (id) void this.changeMembers(group, { add: [id] });
                        }}
                      >
                        ${t(this.localize, "people.add")}
                      </button>
                    </div>`
                : nothing}
              ${said}
              <div class="row">
                ${this.deletingGroup
                  ? html`<span class="hint">${t(this.localize, "people.deleteGroupConfirm", { group: group.name })}</span>
                      <button class="button danger" @click=${() => this.deleteGroup(group)}>${t(this.localize, "people.deleteGroupYes")}</button>`
                  : html`<button class="button danger" @click=${() => (this.deletingGroup = true)}>${t(this.localize, "people.deleteGroup")}</button>`}
                <button class="button primary" @click=${() => this.renderRoot.querySelector<HTMLDialogElement>("#group")?.close()}>${t(this.localize, "people.done")}</button>
              </div>`
          : nothing}
      </dialog>`;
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
        <h3>${t(this.localize, "people.storage")}</h3>
        <p class="muted">${person.quota_bytes ? `${(person.used_bytes / GB).toFixed(1)} / ${Math.round(person.quota_bytes / GB)} GB` : `${(person.used_bytes / GB).toFixed(1)} GB`}</p>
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
    const count = this.picked.size;
    const all = l.users.length > 0 && l.users.every((u) => this.picked.has(u.id));
    return html`
      <section class="main" aria-labelledby="people-title">
        <div class="head">
          <h1 id="people-title">${t(this.localize, "admin.users")}</h1>
          <span class="sub">
            ${this.seats
              ? t(this.localize, "people.seatsUsed", { used: this.seats.used, of: this.seats.of ?? "∞" })
              : html`${t(this.localize, "people.count", { count: l.total })} · ${t(this.localize, "people.groups", { count: l.groups })}`}
          </span>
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
        ${this.results
          ? html`<div class="results" role="status">
              ${t(this.localize, "people.bulkDone", { done: this.results.done, total: this.results.total })}
              ${this.results.failed.length
                ? html`<span>${t(this.localize, "people.bulkFailed")}</span>
                    <ul>
                      ${this.results.failed.map((f) => html`<li>${f.name}: ${t(this.localize, f.reason)}</li>`)}
                    </ul>`
                : nothing}
            </div>`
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
        ${count
          ? html`<div class="bulk" role="region" aria-label=${t(this.localize, "people.selected", { count })}>
              <strong>${t(this.localize, "people.selected", { count })}</strong>
              <button class="button" @click=${() => this.openBulk("group")}>${t(this.localize, "people.addToGroup")}</button>
              <button class="button" @click=${() => this.openBulk("role")}>${t(this.localize, "people.changeRole")}</button>
              <button class="button" @click=${() => this.openBulk("reset")}>${t(this.localize, "people.resetBulk")}</button>
              <button class="button danger" @click=${() => this.openBulk("suspend")}>${t(this.localize, "people.suspend")}</button>
              <button class="button clear" @click=${() => this.pickAll(false)}>${t(this.localize, "people.clearSelection")}</button>
            </div>`
          : nothing}
        <div class="table">
          <table>
            <thead>
              <tr>
                <th scope="col" class="pick">
                  <label>
                    <input
                      type="checkbox"
                      aria-label=${t(this.localize, "people.selectAll")}
                      .checked=${all}
                      .indeterminate=${count > 0 && !all}
                      @change=${(e: Event) => this.pickAll((e.target as HTMLInputElement).checked)}
                    />
                  </label>
                </th>
                <th scope="col">${t(this.localize, "people.name")}</th>
                <th scope="col">${t(this.localize, "people.role")}</th>
                <th scope="col">${t(this.localize, "people.twoStep")}</th>
                <th scope="col">${t(this.localize, "people.lastActive")}</th>
                ${this.seats ? html`<th scope="col">${t(this.localize, "people.seat")}</th>` : nothing}
              </tr>
            </thead>
            <tbody>
              ${l.users.map(
                (p) => html`<tr
                  class=${this.picked.has(p.id) ? "picked" : ""}
                  aria-selected=${this.selected?.id === p.id ? "true" : "false"}
                  tabindex="0"
                  @click=${() => this.select(p)}
                  @keydown=${(e: KeyboardEvent) => e.key === "Enter" && e.target === e.currentTarget && this.select(p)}
                >
                  <td class="pick" @click=${(e: Event) => e.stopPropagation()}>
                    <label>
                      <input
                        type="checkbox"
                        aria-label=${t(this.localize, "people.select", { name: p.name })}
                        .checked=${this.picked.has(p.id)}
                        @change=${(e: Event) => this.pick(p, (e.target as HTMLInputElement).checked)}
                      />
                    </label>
                  </td>
                  <td>
                    <div class="person">
                      <ortus-avatar size="32" radius="9" .name=${p.name} .user=${p.id}></ortus-avatar>
                      <div><strong>${p.name}${p.id === this.me?.id ? html` (${t(this.localize, "people.you")})` : nothing}</strong><small>${p.email}</small></div>
                    </div>
                  </td>
                  <td>${t(this.localize, `people.${p.role}` as MessageKey)}${p.state !== "active" ? html`<small> · ${t(this.localize, `people.state.${p.state}` as MessageKey)}</small>` : nothing}</td>
                  <td>${this.secondFactor(p)}</td>
                  <td class="muted">${p.state === "invited" ? t(this.localize, "people.never") : this.ago(p.last_active)}</td>
                  ${this.seats
                    ? html`<td class=${p.state === "active" || p.state === "invited" ? "" : "muted"}>
                        ${p.state === "active" || p.state === "invited" ? t(this.localize, this.seats.plan) : t(this.localize, "people.noSeat")}
                      </td>`
                    : nothing}
                </tr>`,
              )}
            </tbody>
          </table>
        </div>
        <p class="footnote">${t(this.localize, "people.footnote")}</p>
      </section>
      <div class="side">
        ${this.selected ? this.panel(this.selected) : nothing}
        ${this.groupsPanel()}
      </div>
      ${this.bulkDialog()}
      ${this.groupDialogs()}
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
