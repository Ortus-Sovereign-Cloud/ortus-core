import { LitElement, css, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { LocalizeController } from "@lit-material/core/localize.js";
import { ApiError, call } from "../api.js";
import { t } from "../i18n.js";
import type { MessageKey } from "../locales/en.js";
import { controls } from "../ui.js";

interface Workspace {
  id: string;
  name: string;
  state: "active" | "suspended" | "deleted";
  plan: "free" | "team";
  seats: number;
  storage_addon_gb: number;
  unlimited: boolean;
  contact: string | null;
  created_at: number;
  people: number | null;
  stored_bytes: number | null;
}

interface Summary {
  workspaces: { plan: string; state: string; count: number }[];
  made_today: number;
  unlimited_people: { email: string; set_by: string; set_at: number }[];
}

const GB = 1024 * 1024 * 1024;

/**
 * The owner console of hosted Ortus (only in the operators' own
 * workspace): every workspace with its plan, people, storage and state;
 * plans, Unlimited and suspension; people who are unlimited.
 */
@customElement("ortus-admin-console")
export class OrtusAdminConsole extends LitElement {
  static override styles = [
    controls,
    css`
      :host {
        display: block;
        padding: 24px;
      }
      h1 {
        font-size: 22px;
        margin: 0 0 8px;
      }
      h2 {
        font-size: 17px;
        margin: 28px 0 8px;
      }
      .summary {
        color: var(--ortus-text-2);
        margin: 0 0 16px;
      }
      table {
        inline-size: 100%;
        border-collapse: collapse;
        font-size: 14px;
      }
      th,
      td {
        text-align: start;
        padding: 8px;
        border-block-end: 1px solid var(--ortus-line);
        vertical-align: middle;
      }
      th {
        color: var(--ortus-text-2);
        font-weight: 600;
      }
      .row-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .plan {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .plan input {
        inline-size: 5em;
      }
      .search,
      .inline {
        display: flex;
        gap: 8px;
        align-items: end;
        flex-wrap: wrap;
        margin-block-end: 12px;
      }
      .scroll {
        overflow-x: auto;
      }
      .muted {
        color: var(--ortus-text-2);
      }
    `,
  ];
  private readonly localize = new LocalizeController(this);
  @state() private workspaces: Workspace[] = [];
  @state() private summary: Summary | undefined;
  @state() private message: { key: MessageKey; error: boolean } | undefined;
  /** Restore points of the suspended workspace whose list is open. */
  @state() private points: { name: string; points: string[] } | undefined;
  private query = "";

  override connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    const q = encodeURIComponent(this.query);
    this.workspaces = (
      await call<{ workspaces: Workspace[] }>(
        "GET",
        `/console/workspaces?q=${q}`,
      )
    ).workspaces;
    this.summary = await call<Summary>("GET", "/console/summary");
  }

  private async act(work: () => Promise<unknown>): Promise<void> {
    this.message = undefined;
    try {
      await work();
      this.message = { key: "console.saved", error: false };
      await this.load();
    } catch (error) {
      const code = error instanceof ApiError ? error.code : "";
      this.message = {
        key: code === "console" ? "console.ownNever" : "people.failed",
        error: true,
      };
    }
  }

  private setPlan(w: Workspace, event: SubmitEvent): void {
    event.preventDefault();
    const form = new FormData(event.target as HTMLFormElement);
    void this.act(() =>
      call("POST", `/console/workspaces/${w.name}/plan`, {
        plan: String(form.get("plan")),
        seats: Number(form.get("seats") || 0),
        storage_addon_gb: Number(form.get("storage") || 0),
      }),
    );
  }

  private async showPoints(w: Workspace): Promise<void> {
    const { points } = await call<{ points: string[] }>(
      "GET",
      `/console/workspaces/${w.name}/points`,
    );
    this.points = { name: w.name, points: points.slice().reverse() };
  }

  private restoreTo(w: Workspace, event: SubmitEvent): void {
    event.preventDefault();
    const point = String(
      new FormData(event.target as HTMLFormElement).get("point"),
    );
    void this.act(() =>
      call("POST", `/console/workspaces/${w.name}/restore`, { point }),
    ).then(() => {
      if (!this.message?.error) {
        this.message = { key: "console.restoredNote", error: false };
        this.points = undefined;
      }
    });
  }

  private pointsOf(w: Workspace) {
    if (this.points?.name !== w.name) return nothing;
    if (!this.points.points.length)
      return html`<p class="muted">${t(this.localize, "console.noPoints")}</p>`;
    return html`<form class="inline" @submit=${(e: SubmitEvent) => this.restoreTo(w, e)}>
      <select name="point" aria-label=${`${t(this.localize, "console.points")}: ${w.name}`}>
        ${this.points.points.map((p) => html`<option value=${p}>${p}</option>`)}
      </select>
      <button class="button danger">${t(this.localize, "console.restoreTo")}</button>
    </form>`;
  }

  private search(event: SubmitEvent): void {
    event.preventDefault();
    this.query = String(
      new FormData(event.target as HTMLFormElement).get("q") ?? "",
    );
    void this.load();
  }

  private unlimitedPerson(event: SubmitEvent): void {
    event.preventDefault();
    const form = new FormData(event.target as HTMLFormElement);
    void this.act(() =>
      call("POST", "/console/people/unlimited", {
        email: String(form.get("email")),
        on: true,
      }),
    );
  }

  private storage(w: Workspace): string {
    if (w.stored_bytes === null) return "—";
    return `${(w.stored_bytes / GB).toFixed(2)} GB`;
  }

  private row(w: Workspace) {
    const label = (key: MessageKey) => `${t(this.localize, key)}: ${w.name}`;
    return html`<tr>
      <th scope="row">
        ${w.name}
        <div class="muted">${w.contact ?? ""}</div>
      </th>
      <td>
        <form class="plan" @submit=${(e: SubmitEvent) => this.setPlan(w, e)}>
          <select name="plan" aria-label=${label("console.plan")}>
            <option value="free" ?selected=${w.plan === "free"}>
              ${t(this.localize, "console.free")}
            </option>
            <option value="team" ?selected=${w.plan === "team"}>
              ${t(this.localize, "console.team")}
            </option>
          </select>
          <input
            name="seats"
            type="number"
            min="0"
            .value=${String(w.seats)}
            aria-label=${label("console.seats")}
          />
          <input
            name="storage"
            type="number"
            min="0"
            .value=${String(w.storage_addon_gb)}
            aria-label=${label("console.storageBought")}
          />
          <button class="button">${t(this.localize, "console.setPlan")}</button>
        </form>
      </td>
      <td>${w.people ?? "—"}</td>
      <td>${this.storage(w)}</td>
      <td>
        ${t(this.localize, w.state === "suspended" ? "console.suspended" : "console.active")}${w.unlimited ? html` · ${t(this.localize, "console.unlimited")}` : nothing}
      </td>
      <td>
        <div class="row-actions">
          <button
            class="button"
            @click=${() => this.act(() => call("POST", `/console/workspaces/${w.name}/unlimited`, { on: !w.unlimited }))}
          >
            ${t(this.localize, w.unlimited ? "console.endUnlimited" : "console.makeUnlimited")}
          </button>
          <button
            class="button danger"
            @click=${() => this.act(() => call("POST", `/console/workspaces/${w.name}/suspended`, { on: w.state !== "suspended" }))}
          >
            ${t(this.localize, w.state === "suspended" ? "console.restore" : "console.suspend")}
          </button>
          ${
            w.state === "suspended"
              ? html`<button class="button" @click=${() => this.showPoints(w)}>
                  ${t(this.localize, "console.points")}
                </button>`
              : nothing
          }
        </div>
        ${this.pointsOf(w)}
      </td>
    </tr>`;
  }

  override render() {
    const total =
      this.summary?.workspaces.reduce((n, w) => n + w.count, 0) ?? 0;
    return html`
      <h1>${t(this.localize, "console.title")}</h1>
      <p class="summary">
        ${t(this.localize, "console.summary", { total, today: this.summary?.made_today ?? 0 })}
      </p>
      ${this.message ? html`<p class=${this.message.error ? "error" : "status"} role=${this.message.error ? "alert" : "status"}>${t(this.localize, this.message.key)}</p>` : nothing}
      <form class="search" role="search" @submit=${this.search}>
        <label for="console-q">${t(this.localize, "console.search")}</label>
        <input id="console-q" name="q" type="search" />
        <button class="button">${t(this.localize, "console.find")}</button>
      </form>
      <div class="scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">${t(this.localize, "console.workspace")}</th>
              <th scope="col">${t(this.localize, "console.plan")}</th>
              <th scope="col">${t(this.localize, "console.people")}</th>
              <th scope="col">${t(this.localize, "console.storage")}</th>
              <th scope="col">${t(this.localize, "console.state")}</th>
              <th scope="col">
                <span class="muted"
                  >${t(this.localize, "console.actions")}</span
                >
              </th>
            </tr>
          </thead>
          <tbody>
            ${this.workspaces.map((w) => this.row(w))}
          </tbody>
        </table>
      </div>
      <h2>${t(this.localize, "console.unlimitedPeople")}</h2>
      <ul>
        ${this.summary?.unlimited_people.map(
          (p) =>
            html`<li>
              ${p.email}
              <button
                class="link"
                @click=${() => this.act(() => call("POST", "/console/people/unlimited", { email: p.email, on: false }))}
              >
                ${t(this.localize, "console.endUnlimited")}
              </button>
            </li>`,
        )}
      </ul>
      <form class="inline" @submit=${this.unlimitedPerson}>
        <label for="console-email"
          >${t(this.localize, "console.personEmail")}</label
        >
        <input id="console-email" name="email" type="email" required />
        <button class="button">
          ${t(this.localize, "console.makeUnlimited")}
        </button>
      </form>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ortus-admin-console": OrtusAdminConsole;
  }
}
