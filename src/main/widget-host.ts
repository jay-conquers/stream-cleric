/**
 * Store, document, and message checks for package widgets.
 * Package JavaScript is served as text inside the sandboxed document.
 * This file does not evaluate it.
 */

import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { OverlayLine } from "../shared/chat-overlay";
import type { StreamEvent } from "../shared/stream-event";
import type { ConfigGuard } from "../shared/config-guard";
import { readJson, writePrivateJson } from "../shared/private-file";
import { resolveLayout, type OverlayLayoutFile } from "../shared/overlay-layout";
import { livePackageMessage } from "../shared/live-package";
import type { LiveValueKey } from "../shared/live-snapshot";
import { applyFieldSettings, packageManifest, type PackageField, type WidgetManifest } from "../shared/widget-package";
import {
  applyWidgetStore,
  parseWidgetCommand,
  publicWidgetText,
  widgetInstanceFromPath,
  WIDGET_MESSAGE_MAX,
  type WidgetCommand,
} from "../shared/widget-sandbox";
import { fontMime, FontLibrary } from "./font-library";
import { readOverlayLayout } from "./overlay-layout";
import { readInstalledPackageIds } from "./widget-packages";
import { assetMime, buildWidgetDocument, readPackageBytes, readPackageBytesAsync, widgetDocumentHeaders } from "./widget-document";
import { widgetDocumentAudience, type TicketSigner } from "./overlay-tickets";

const ASSET_PATH = /^\/overlay\/widget\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/asset\/(.+)$/i;
const AUDIO = /\.(mp3|ogg|wav)$/i;
const MEDIA_ID = /^[a-f0-9]{16,64}$/;

/**
 * Frame-level rate budget per (clientId, instance id) over one 10 s `allow`
 * window (#806). Dispatch's per-command budgets in the same window sum to
 * 62 (ready 8 + log 20 + store 30 + audio 4); a legitimate widget never sends
 * more than a handful of frames per window, so 200 is far above the busiest
 * legitimate flow while still bounding the locate/registry work an attacker can
 * force before any command is even parsed.
 */
export const FRAME_RATE_BUDGET = 200;

export interface WidgetClient {
  editor: boolean;
  layoutId: string;
}

export interface WidgetLogLine {
  id: string;
  level: "info" | "warn" | "error";
  message: string;
}

interface Session {
  clientId: string;
  instanceId: string;
  seen: Set<string>;
  /** Last `live` data posted to this frame. A repeat of the same data is not sent. */
  liveSent?: string;
}

/**
 * Ticket mint/verify wiring (design §6). Required (#884): a host always
 * carries it and verifies a stamp on every relayed frame. `signer` is
 * rotation-aware, matching the server's auth.
 */
export interface WidgetAuth {
  signer: () => TicketSigner;
  /**
   * True only on a hosted runtime (W3.5/F7). Hosted package assets require the
   * same per-instance `doc` credential the document branch requires; desktop
   * construction omits this, so asset GETs stay uncredentialed as before.
   */
  hosted?: boolean;
}

interface Located {
  id: string;
  name: string;
  packageId: string;
  version: string;
  settings: Record<string, unknown>;
  width: number;
  height: number;
  editor: boolean;
  manifest: WidgetManifest;
}

interface ShellFile {
  name: string;
  url: string;
  mime: string;
}

interface ShellFont {
  family: string;
  url: string;
  mime: string;
}

export class WidgetHost {
  private readonly file: string;
  private memory: Record<string, Record<string, unknown>> = Object.create(null);
  private writing: Promise<void> = Promise.resolve();
  private readonly sessions = new Map<string, Session>();
  private readonly lines = new Map<string, Set<string>>();
  private readonly hits = new Map<string, number[]>();
  private readonly logLines: WidgetLogLine[] = [];
  /** Held widget ticket per (client, instance), set when minted/delivered (SA-2). Keyed by session key. */
  private readonly delivered = new Map<string, string>();
  /** Held per-instance document credential (SA-3), same key shape. */
  private readonly deliveredDocs = new Map<string, string>();

  constructor(private readonly deps: {
    dir: string;
    guard: ConfigGuard;
    send: (clientId: string, event: unknown) => void;
    client: (clientId: string) => WidgetClient | null;
    recents: () => StreamEvent[];
    lines: () => readonly OverlayLine[];
    /** Display strings for the layout this client is showing. No poll time and no account id. */
    live: (clientId: string) => Partial<Record<LiveValueKey, string>>;
    /** A package wrote a log line the editor can show. */
    onLog?: () => void;
    /** Ticket mint/verify wiring (SA-2). Required (#884) — a host is never built without it. */
    auth: WidgetAuth;
  }) {
    this.file = path.join(deps.dir, "widget-store.json");
    this.memory = readStore(readJson(this.file));
  }

  flush(): Promise<void> {
    return this.writing;
  }

  logs(): WidgetLogLine[] {
    return this.logLines.slice(-100);
  }

  drop(clientId: string): void {
    // Prune both sessions and held tickets: a pre-minted instance that never
    // readied has a `delivered` entry but no session, and must not leak it (F6).
    const keys = new Set([...this.sessions.keys(), ...this.delivered.keys(), ...this.deliveredDocs.keys()]);
    for (const key of keys) {
      if (key.startsWith(`${clientId}\n`)) {
        this.sessions.delete(key);
        this.lines.delete(key);
        this.delivered.delete(key);
        this.deliveredDocs.delete(key);
      }
    }
  }

  /**
   * The package widget instances a layout client's resolved layout contains.
   * Built-ins (no `packageId`) and placeholders are excluded — only installed
   * package instances reach `WidgetHost` (design §6 / §1's built-in note).
   */
  packageInstances(clientId: string): string[] {
    const loaded = readOverlayLayout(this.deps.dir, this.deps.guard);
    if (loaded.status !== "ready") return [];
    const client = this.deps.client(clientId);
    if (!client) return [];
    const installed = readInstalledPackageIds(this.deps.dir);
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const layoutId of layoutIds(loaded.file, client)) {
      const layout = resolveLayout(loaded.file, layoutId, { installedPackageIds: installed });
      for (const widget of layout?.widgets ?? []) {
        if (!widget?.packageId || widget.placeholder) continue;
        if (seen.has(widget.id)) continue;
        seen.add(widget.id);
        ids.push(widget.id);
      }
    }
    return ids;
  }

  /**
   * Pre-mint (design §6 / SA-2 deliverable 1): for each package instance in the
   * client's resolved layout, mint a `widget`-scope ticket bound to `(inst, conn)`
   * and deliver it in a `widget-tickets` frame. The host holds the delivered
   * ticket so `handleText` can require it (and a later refresh replaces it).
   *
   * A re-mint (layout re-send) does NOT replace a held ticket that is still
   * comfortably valid — only missing or ≤120 s instances are (re)minted, so an
   * in-flight frame stamped just before the re-send is not invalidated (SA-2F F3).
   * The shell's refresh timer fires at exp − 60 s, so a timer-driven refresh
   * always lands inside that ≤120 s window and still gets a fresh ticket.
   */
  mintTicketsFor(clientId: string): void {
    const signer = this.deps.auth.signer();
    const instances = this.packageInstances(clientId);
    if (instances.length === 0) return;
    const nowSeconds = signer.nowSeconds();
    const tickets: { instanceId: string; ticket: string; exp: number; doc: string }[] = [];
    for (const instanceId of instances) {
      const key = sessionKey(clientId, instanceId);
      const held = this.delivered.get(key);
      if (held) {
        const claims = signer.verify(held);
        if (claims && claims.scp === "widget" && claims.inst === instanceId && claims.conn === clientId && claims.exp - nowSeconds > 120) {
          continue; // still comfortably valid — keep it so in-flight frames survive the re-send
        }
      }
      const ticket = signer.mintWidgetTicket(instanceId, clientId);
      this.delivered.set(key, ticket);
      const heldDoc = this.deliveredDocs.get(key);
      const docClaims = heldDoc ? signer.verify(heldDoc) : null;
      const reusableDoc = !!docClaims
        && docClaims.scp === "doc"
        && docClaims.inst === instanceId
        && docClaims.aud === widgetDocumentAudience(instanceId)
        && docClaims.exp - nowSeconds > 120;
      const doc = reusableDoc ? heldDoc ?? "" : signer.mintWidgetDocTicket(instanceId);
      if (!reusableDoc) this.deliveredDocs.set(key, doc);
      tickets.push({ instanceId, ticket, exp: signer.verify(ticket)?.exp ?? 0, doc });
    }
    if (tickets.length === 0) return;
    this.deps.send(clientId, { type: "widget-tickets", tickets });
  }

  /**
   * Verify a widget-up frame's stamp before locate/dispatch (design §6 / SA-2
   * deliverable 2): the presented ticket must be the host's currently-held
   * ticket for `(clientId, id)` — valid, `widget` scope, `inst` == the stamped
   * instance, `conn` == this connection — and not expired. Any failure → drop.
   */
  private verifyStamp(clientId: string, id: string, ticket: unknown, inst: unknown): boolean {
    if (typeof ticket !== "string") return false;
    const held = this.delivered.get(sessionKey(clientId, id));
    if (!held || held !== ticket) return false;
    const claims = this.deps.auth.signer().verify(ticket);
    if (!claims || claims.scp !== "widget" || claims.inst !== id || claims.conn !== clientId) return false;
    return inst === id;
  }

  /**
   * Lapse bootstrap (design §6): an unstamped `ready` is accepted only as a
   * recovery path for an instance the server itself bound to this connection at
   * layout-send time. It mints fresh tickets for the connection and the ready is
   * then processed as a first ready. No other command may use the bootstrap, and
   * a stamped-but-invalid frame is never a bootstrap (SA-2F F3).
   */
  private bootstrapReady(clientId: string, id: string, ticket: unknown, message: unknown): boolean {
    if (typeof ticket === "string") return false;
    const command = parseWidgetCommand(message);
    if (!command || command.type !== "ready") return false;
    if (!this.packageInstances(clientId).includes(id)) return false;
    this.mintTicketsFor(clientId);
    return true;
  }

  /**
   * No-data verification (SA-2 deliverable 5): a package document is served only
   * with a valid `doc` ticket bound to exactly that widget's document. A widget
   * ticket is a frame stamp and never authorizes a document.
   */
  private documentAuthorized(instanceId: string, credential: string | undefined): boolean {
    if (typeof credential !== "string") return false;
    const claims = this.deps.auth.signer().verify(credential);
    if (!claims) return false;
    // A `doc` credential is presentation-only: it must be bound to exactly this
    // widget's document, and it can never authorize a different instance (SA-3,
    // Ember SA-2 audit F5).
    if (claims.scp === "doc") {
      return claims.inst === instanceId && claims.aud === widgetDocumentAudience(instanceId);
    }
    return false;
  }

  handleText(clientId: string, text: string): void {
    if (text.length > WIDGET_MESSAGE_MAX + 512) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object") return;
    const row = parsed as { type?: unknown; id?: unknown; message?: unknown; ticket?: unknown; inst?: unknown; refresh?: unknown };
    if (row.type !== "widget-up" || typeof row.id !== "string") return;
    // Frame-level rate gate (#806): consulted before any verifyStamp/locate/dispatch
    // work, right after the cheap shape checks. A flood of frames past the budget
    // is dropped silently, like every other refusal in this handler, so it cannot
    // force registry/manifest work per frame.
    if (!this.allow(`frame:${clientId}:${row.id}`, FRAME_RATE_BUDGET)) return;
    if (!this.verifyStamp(clientId, row.id, row.ticket, row.inst)) {
      if (!this.bootstrapReady(clientId, row.id, row.ticket, row.message)) return;
    }
    const command = parseWidgetCommand(row.message);
    const located = this.locate(row.id, clientId);
    if (!command || !located) return;
    try {
      this.dispatch(clientId, located, command, row.refresh === true);
    } catch {
      return;
    }
  }

  notifySettings(instanceId: string): void {
    for (const session of this.sessionsFor(instanceId)) {
      const located = this.locate(instanceId, session.clientId);
      if (!located) continue;
      const built = this.payload(located, "widget-settings", [], session.clientId);
      this.down(session.clientId, instanceId, built.message, built.files);
    }
  }

  /**
   * Post `{ v: 1, type: "live", data }` to each package that listed a `live:` key.
   * Built-in widgets do not get this message. A value is included only when the
   * snapshot already has it, so a count appears after Allow and a successful read.
   */
  notifyLive(): void {
    for (const session of this.sessions.values()) {
      const located = this.locate(session.instanceId, session.clientId);
      if (!located) continue;
      this.postLive(session, located.manifest.permissions, this.currentLive(session.clientId));
    }
  }

  notifyStream(event: StreamEvent, audience: "all" | "editors" | "stream" = "all"): void {
    let published: StreamEvent;
    try {
      published = publicEvent(event);
    } catch {
      return;
    }
    for (const session of this.sessions.values()) {
      const located = this.locate(session.instanceId, session.clientId);
      if (!located || !located.manifest.permissions.includes("events")) continue;
      if (audience === "editors" && !located.editor) continue;
      if (audience === "stream" && located.editor) continue;
      if (session.seen.has(event.id)) continue;
      session.seen.add(event.id);
      this.down(session.clientId, session.instanceId, { v: 1, type: "stream-event", event: published }, []);
    }
  }

  syncChat(rows: readonly OverlayLine[], clearUser = ""): void {
    const lines = rows.map(publicLine).filter((line) => line.id);
    for (const session of this.sessions.values()) {
      const located = this.locate(session.instanceId, session.clientId);
      if (!located || !located.manifest.permissions.includes("chat")) continue;
      const key = sessionKey(session.clientId, session.instanceId);
      const previous = this.lines.get(key) ?? new Set<string>();
      const next = new Set(lines.map((line) => line.id));
      if (clearUser) this.down(session.clientId, session.instanceId, { v: 1, type: "chat", clearUser: publicWidgetText(clearUser) }, []);
      for (const id of previous) {
        if (!next.has(id)) this.down(session.clientId, session.instanceId, { v: 1, type: "chat", removed: id }, []);
      }
      for (const line of lines) {
        if (!previous.has(line.id)) this.down(session.clientId, session.instanceId, { v: 1, type: "chat", line }, []);
      }
      this.lines.set(key, next);
    }
  }

  pressButton(instanceId: string, fieldId: string): void {
    for (const session of this.sessionsFor(instanceId)) {
      const located = this.locate(instanceId, session.clientId);
      const field = located?.manifest.fields.find((item) => item.id === fieldId && item.type === "button");
      if (!located || !field) continue;
      this.down(session.clientId, instanceId, { v: 1, type: "widget-button", id: fieldId }, []);
    }
  }

  serve(pathname: string, fetchDest?: string, credential?: string): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
    const documentId = widgetInstanceFromPath(pathname);
    if (documentId) {
      if (fetchDest === "document") return Promise.resolve(empty(404));
      return this.document(documentId, credential);
    }
    const asset = ASSET_PATH.exec(pathname);
    if (!asset?.[1] || !asset[2]) return Promise.resolve(empty(404));
    let name = "";
    try {
      name = decodeURIComponent(asset[2]);
    } catch {
      return Promise.resolve(empty(404));
    }
    return this.asset(asset[1].toLowerCase(), name, credential);
  }

  private dispatch(clientId: string, located: Located, command: WidgetCommand, refresh = false): void {
    const allowed = located.manifest.permissions;
    if (command.type === "ready") {
      if (!this.allow(`${located.id}:ready`, 8)) return;
      // Refresh-ready (design §6 / SA-2 deliverable 3): a synthetic `ready` from
      // the shell re-mints the ticket without the session/payload side effects —
      // unless no session exists for (connection, instance), in which case it is
      // a real ready.
      if (refresh && this.sessions.has(sessionKey(clientId, located.id))) {
        this.mintTicketsFor(clientId);
        return;
      }
      const recents = allowed.includes("events") ? this.deps.recents().slice(-25) : [];
      const session: Session = { clientId, instanceId: located.id, seen: new Set(recents.map((event) => event.id)) };
      this.sessions.set(sessionKey(clientId, located.id), session);
      const built = this.payload(located, "widget-load", recents, clientId);
      const fonts = this.fontGrant(located);
      this.down(clientId, located.id, built.message, built.files, fonts);
      this.postLive(session, allowed, this.currentLive(clientId));
      if (allowed.includes("store")) {
        for (const [key, value] of Object.entries(this.memory[located.id] ?? {})) {
          this.down(clientId, located.id, { v: 1, type: "store", key, value }, []);
        }
      }
      if (allowed.includes("chat")) {
        try {
          const current = this.deps.lines().map(publicLine).filter((line) => line.id);
          this.lines.set(sessionKey(clientId, located.id), new Set(current.map((line) => line.id)));
        } catch {
          this.lines.set(sessionKey(clientId, located.id), new Set());
        }
      }
      return;
    }
    if (command.type === "log") {
      if (!this.allow(`${located.id}:log`, 20)) return;
      this.logLines.push({ id: located.id, level: command.level, message: command.message });
      if (this.logLines.length > 200) this.logLines.splice(0, this.logLines.length - 200);
      this.deps.onLog?.();
      return;
    }
    if (command.type === "store-get" || command.type === "store-set") {
      if (!allowed.includes("store") || !this.allow(`${located.id}:store`, 30)) return;
      if (command.type === "store-get") {
        const value = this.memory[located.id]?.[command.key] ?? null;
        this.down(clientId, located.id, { v: 1, type: "store", key: command.key, value }, []);
        return;
      }
      const current = this.memory[located.id] ?? Object.create(null);
      const result = applyWidgetStore(current, command.key, command.value);
      if (!result.ok) {
        if (result.error === "full") this.down(clientId, located.id, { v: 1, type: "store", error: "full" }, []);
        return;
      }
      this.memory[located.id] = result.store;
      if (Object.keys(result.store).length === 0) delete this.memory[located.id];
      this.persist();
      const value = command.value === null ? null : result.store[command.key] ?? null;
      for (const session of this.sessionsFor(located.id)) {
        this.down(session.clientId, located.id, { v: 1, type: "store", key: command.key, value }, []);
      }
      return;
    }
    if (command.type === "play-sound") {
      if (!allowed.includes("audio") || !this.allow(`${located.id}:audio`, 4)) return;
      const target = this.soundTarget(located, command.asset, clientId);
      if (!target) return;
      this.deps.send(clientId, { type: "widget-play", id: located.id, url: target.url, volume: target.volume });
    }
  }

  private payload(located: Located, type: "widget-load" | "widget-settings", recents: StreamEvent[] = [], clientId = ""): { message: Record<string, unknown>; files: ShellFile[] } {
    const fieldData: Record<string, unknown> = {};
    const files: ShellFile[] = [];
    const seen = new Set<string>();
    let settings: Record<string, unknown> = { packageVersion: located.manifest.version };
    try {
      settings = applyFieldSettings(located.manifest.fields, located.settings, located.manifest.version);
    } catch {
      settings = { packageVersion: located.manifest.version };
    }
    for (const field of located.manifest.fields) {
      if (field.type === "button") continue;
      const raw = settings[field.id];
      if ((field.type === "image" || field.type === "sound" || field.type === "video") && typeof raw === "string" && MEDIA_ID.test(raw)) {
        const token = `media:${raw}`;
        fieldData[field.id] = token;
        if (!seen.has(token)) {
          seen.add(token);
          files.push({ name: token, url: `/overlay/layout-media/${raw}`, mime: assetMime(field.type === "video" ? "clip.mp4" : field.type === "sound" ? "clip.mp3" : "clip.png") });
        }
        continue;
      }
      fieldData[field.id] = typeof raw === "string" ? publicWidgetText(raw) : raw ?? "";
    }
    const assets: Record<string, string> = {};
    for (const name of located.manifest.assets) {
      assets[name] = name;
      files.push({ name, url: this.assetUrl(located.id, clientId, name), mime: assetMime(name) });
    }
    const message: Record<string, unknown> = {
      v: 1,
      type,
      fieldData,
      widget: { id: located.id, name: publicWidgetText(located.name) || "Package" },
      canvas: { width: located.width, height: located.height },
      editor: located.editor,
      assets,
    };
    if (type === "widget-load" && located.manifest.permissions.includes("events")) {
      message.recents = recents.map(publicEvent);
    }
    return { message, files };
  }

  private soundTarget(located: Located, asset: string, clientId: string): { url: string; volume: number } | null {
    const volume = volumeOf(located.manifest.fields, located.settings, located.manifest.version);
    if (MEDIA_ID.test(asset)) {
      const field = located.manifest.fields.find((item) => item.type === "sound" && located.settings[item.id] === asset);
      if (!field) return null;
      return { url: `/overlay/layout-media/${asset}`, volume };
    }
    if (located.manifest.assets.includes(asset) && AUDIO.test(asset)) {
      return { url: this.assetUrl(located.id, clientId, asset), volume };
    }
    return null;
  }

  /**
   * A hosted asset URL carries the held per-instance `doc` credential so the
   * parent shell's fetch presents it (W3.5/F7). Desktop has no hosted flag and
   * no doc credential, so the URL is returned exactly as before.
   */
  private assetUrl(instanceId: string, clientId: string, name: string): string {
    const path = `/overlay/widget/${instanceId}/asset/${encodeURIComponent(name)}`;
    if (!this.deps.auth.hosted || !clientId) return path;
    const doc = this.deliveredDocs.get(sessionKey(clientId, instanceId));
    return doc ? `${path}?doc=${encodeURIComponent(doc)}` : path;
  }

  private async document(instanceId: string, credential?: string): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
    if (!this.documentAuthorized(instanceId, credential)) return empty(401);
    const located = this.locate(instanceId, null);
    if (!located) return empty(404);
    const html = await readPackageBytesAsync(this.deps.dir, located.packageId, located.version, located.manifest.entry.html);
    const css = await readPackageBytesAsync(this.deps.dir, located.packageId, located.version, located.manifest.entry.css);
    const js = await readPackageBytesAsync(this.deps.dir, located.packageId, located.version, located.manifest.entry.js);
    if (!html || !css || !js) return empty(404);
    const body = Buffer.from(buildWidgetDocument({
      html: html.toString("utf8"),
      css: css.toString("utf8"),
      js: js.toString("utf8"),
    }));
    return { status: 200, headers: { ...widgetDocumentHeaders(), "Content-Length": String(body.length) }, body };
  }

  private async asset(instanceId: string, name: string, credential?: string): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
    // Hosted assets carry the same authority as the widget document (W3.5/F7):
    // a `doc` credential bound to exactly this instance's document. The check
    // runs before any layout/file lookup, so a refusal leaks no asset names.
    // Desktop construction has no hosted flag and serves assets as before.
    if (this.deps.auth.hosted && !this.documentAuthorized(instanceId, credential)) return empty(401);
    const located = this.locate(instanceId, null);
    if (!located || !located.manifest.assets.includes(name)) return empty(404);
    const bytes = await readPackageBytesAsync(this.deps.dir, located.packageId, located.version, name);
    if (!bytes) return empty(404);
    return {
      status: 200,
      headers: {
        "Content-Type": assetMime(name),
        "Content-Length": String(bytes.length),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
      body: bytes,
    };
  }

  private locate(instanceId: string, clientId: string | null): Located | null {
    const loaded = readOverlayLayout(this.deps.dir, this.deps.guard);
    if (loaded.status !== "ready") return null;
    const client = clientId ? this.deps.client(clientId) : null;
    if (clientId && !client) return null;
    const installed = readInstalledPackageIds(this.deps.dir);
    for (const layoutId of layoutIds(loaded.file, client)) {
      const layout = resolveLayout(loaded.file, layoutId, { installedPackageIds: installed });
      const widget = layout?.widgets.find((item) => item.id === instanceId);
      if (!widget?.packageId || widget.placeholder) continue;
      const version = typeof widget.settings.packageVersion === "string" ? widget.settings.packageVersion : "";
      const manifestPath = readPackageBytes(this.deps.dir, widget.packageId, version, "manifest.json");
      if (!manifestPath || !layout) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(manifestPath.toString("utf8"));
      } catch {
        continue;
      }
      const manifest = packageManifest(parsed, "999.0.0");
      if (!manifest || manifest.id !== widget.packageId || manifest.version !== version) continue;
      return {
        id: widget.id,
        name: widget.name,
        packageId: widget.packageId,
        version,
        settings: widget.settings,
        width: layout.width,
        height: layout.height,
        editor: client?.editor === true,
        manifest,
      };
    }
    return null;
  }

  private sessionsFor(instanceId: string): Session[] {
    return [...this.sessions.values()].filter((session) => session.instanceId === instanceId);
  }

  private currentLive(clientId: string): Partial<Record<LiveValueKey, string>> {
    try {
      return this.deps.live(clientId);
    } catch {
      return {};
    }
  }

  private postLive(session: Session, permissions: readonly string[], values: Partial<Record<LiveValueKey, string>>): void {
    const message = livePackageMessage(permissions, values);
    if (!message) return;
    const encoded = JSON.stringify(message.data);
    if (session.liveSent === encoded) return;
    session.liveSent = encoded;
    const body: Record<string, unknown> = { v: message.v, type: message.type, data: message.data };
    this.down(session.clientId, session.instanceId, body, []);
  }

  private fontGrant(located: Located): ShellFont[] {
    const wanted = located.manifest.fonts;
    if (wanted.length === 0) return [];
    const installed = new FontLibrary(this.deps.dir).faces();
    const granted: ShellFont[] = [];
    for (const family of wanted) {
      const face = installed.find((item) => item.family === family);
      if (!face) {
        this.logLines.push({ id: located.id, level: "warn", message: `${family} is unavailable.` });
        if (this.logLines.length > 200) this.logLines.splice(0, this.logLines.length - 200);
        continue;
      }
      granted.push({ family: face.family, url: `/overlay/font/${face.id}`, mime: fontMime(face.format) });
    }
    return granted;
  }

  private down(clientId: string, id: string, body: Record<string, unknown>, files: ShellFile[], fonts: ShellFont[] = []): void {
    const message = scrubMessage(body);
    const event: Record<string, unknown> = { type: "widget-down", id, message };
    if (files.length > 0) event.files = files;
    if (fonts.length > 0) event.fonts = fonts;
    this.deps.send(clientId, event);
  }

  private persist(): void {
    const snapshot = this.memory;
    this.writing = this.writing.then(() => writePrivateJson(this.file, { version: 1, widgets: snapshot })).catch(() => undefined);
  }

  private allow(key: string, limit: number): boolean {
    const now = Date.now();
    const rows = (this.hits.get(key) ?? []).filter((at) => now - at < 10_000);
    if (rows.length >= limit) {
      this.hits.set(key, rows);
      return false;
    }
    rows.push(now);
    this.hits.set(key, rows);
    return true;
  }
}

function layoutIds(file: OverlayLayoutFile, client: WidgetClient | null): string[] {
  if (!client) return file.layouts.map((layout) => layout.id);
  if (!client.layoutId) return [file.activeId];
  return [resolveLayout(file, client.layoutId) ? client.layoutId : file.scenes.defaultLayoutId];
}

function volumeOf(fields: readonly PackageField[], settings: Record<string, unknown>, version: string): number {
  const field = fields.find((item) => item.id === "volume" && (item.type === "number" || item.type === "slider"));
  if (!field) return 1;
  try {
    const raw = applyFieldSettings(fields, settings, version).volume;
    if (typeof raw !== "number" || !Number.isFinite(raw)) return 1;
    const max = typeof field.max === "number" && field.max > 1 ? field.max : 1;
    return Math.min(1, Math.max(0, raw / max));
  } catch {
    return 1;
  }
}

function publicEvent(event: StreamEvent): StreamEvent {
  return {
    ...event,
    channel: publicWidgetText(event.channel),
    text: publicWidgetText(event.text),
    title: publicWidgetText(event.title),
    actor: {
      ...event.actor,
      login: publicWidgetText(event.actor.login),
      displayName: publicWidgetText(event.actor.displayName),
    },
    amount: event.amount ? { ...event.amount, display: publicWidgetText(event.amount.display), currency: publicWidgetText(event.amount.currency) } : null,
  };
}

function publicLine(line: OverlayLine): OverlayLine {
  return {
    ...line,
    name: publicWidgetText(line.name),
    badges: line.badges.filter((badge) => badge.url.startsWith("data:") || badge.url.startsWith("blob:")),
    parts: line.parts.map((part) => ({ type: "text" as const, text: publicWidgetText(part.text) })),
    notice: line.notice ? publicWidgetText(line.notice) : undefined,
    amount: line.amount ? publicWidgetText(line.amount) : undefined,
  };
}

/**
 * The package-widget document route (SA-2/SA-3). Extracted from the chat stage
 * so the desktop runtime and the standalone hosted overlay process register the
 * same handler. Exported from the chat stage too, for the route-level test.
 */
export async function serveWidgetDocument(
  widgets: Pick<WidgetHost, "serve">,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<void> {
  const dest = req.headers["sec-fetch-dest"];
  const fetchDest = typeof dest === "string" ? dest : Array.isArray(dest) ? dest[0] : undefined;
  const credential = url.searchParams.get("ticket") ?? url.searchParams.get("doc") ?? undefined;
  const served = await widgets.serve(url.pathname, fetchDest, credential);
  res.writeHead(served.status, served.headers);
  res.end(served.body);
}

function readStore(value: unknown): Record<string, Record<string, unknown>> {
  const row = value && typeof value === "object" ? value as { widgets?: unknown } : {};
  const widgets = row.widgets && typeof row.widgets === "object" ? row.widgets as Record<string, unknown> : {};
  const memory: Record<string, Record<string, unknown>> = Object.create(null);
  for (const [id, store] of Object.entries(widgets)) {
    if (!store || typeof store !== "object" || Array.isArray(store)) continue;
    let current: Record<string, unknown> = Object.create(null);
    for (const [key, entry] of Object.entries(store as Record<string, unknown>)) {
      const result = applyWidgetStore(current, key, entry);
      if (result.ok) current = result.store;
    }
    if (Object.keys(current).length > 0) memory[id] = current;
  }
  return memory;
}

function sessionKey(clientId: string, instanceId: string): string {
  return `${clientId}\n${instanceId}`;
}

function empty(status: number): { status: number; headers: Record<string, string>; body: Buffer } {
  return { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }, body: Buffer.alloc(0) };
}

function scrubMessage(value: unknown): Record<string, unknown> {
  const scrubbed = scrubValue(value);
  return scrubbed && typeof scrubbed === "object" && !Array.isArray(scrubbed) ? scrubbed as Record<string, unknown> : {};
}

function scrubValue(value: unknown): unknown {
  if (typeof value === "string") return publicWidgetText(value);
  if (Array.isArray(value)) return value.map(scrubValue);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) out[key] = scrubValue(entry);
  return out;
}
