import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ChatBus } from "../src/main/chat-bus";
import { DeskHost } from "../src/main/desk-host";
import { OverlayAuthStore } from "../src/main/overlay-auth";
import {
  applyPageTickets,
  authenticateDocument,
  logicalPage,
  mintChatDocumentTicket,
  pageScopes,
  refusalBubbleScript,
  refusalPage,
} from "../src/main/overlay-documents";
import { createTicketSigner, type TicketSigner } from "../src/main/overlay-tickets";
import { RedeemEngine } from "../src/main/redeems/engine";
import { OverlayServer } from "../src/main/server";
import { SettingsStore } from "../src/main/settings";
import { ChatOverlayEngine, serveWidgetDocument } from "../src/main/stages/chat";
import type { AppContext } from "../src/main/stages/types";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { buildAdoptedLayout, type ResolvedLayout } from "../src/shared/overlay-layout";
import { saveOverlayLayout } from "../src/main/overlay-layout";
import { chatBoxRect, defaultPreset } from "../src/shared/chat-overlay";
import { keyedOverlayPages, overlayEndpoint, overlayLinks, overlayPageUrl } from "../src/shared/overlay-address";
import { applyTicketRefresh, withSocketTicket } from "../src/shared/page-tickets";
import { createWidgetTicketHold } from "../src/shared/widget-ticket-shell";
import { socketFailureAction, authFailedMessageTrusted } from "../src/shared/overlay-auth-recovery";
import { flushDurableWrites } from "../src/shared/durable-write";
import { Logger } from "../src/shared/logger";
import type { AppEvent, WithoutSeq } from "../src/shared/types";
import { RawWs } from "./helpers/raw-ws";
import { until } from "./helpers/fetch-router";
import { testAuth } from "./helpers/overlay-auth";

const VERSION = "0.42.0";
const KEY = Buffer.from("sa3-test-signing-key-0123456789abcdef", "utf8");

const servers: OverlayServer[] = [];
const engines: ChatOverlayEngine[] = [];
const redeemEngines: RedeemEngine[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const engine of engines.splice(0)) await engine.stop();
  for (const engine of redeemEngines.splice(0)) await engine.stop();
  for (const server of servers.splice(0)) await server.stop();
  await flushDurableWrites();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpdir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sa3-"));
  dirs.push(dir);
  return dir;
}

function signer(): TicketSigner {
  return createTicketSigner(KEY);
}

function chatContext(dir: string, bus: ChatBus, server: OverlayServer): AppContext {
  const ctx: AppContext = {
    host: new DeskHost(),
    log: new Logger(null),
    settings: new SettingsStore(dir),
    tokens: {} as AppContext["tokens"],
    chat: bus,
    server,
    helix: {} as AppContext["helix"],
    auth: {} as AppContext["auth"],
    emit: () => {},
    version: VERSION,
    badgeImage: () => null,
  };
  ctx.host.redeems = { alertsPage: () => buildAlertsPage(VERSION).html } as AppContext["host"]["redeems"];
  return ctx;
}

async function startChatServer(input: { dir: string; store?: OverlayAuthStore }): Promise<{ port: number; store: OverlayAuthStore }> {
  const store = input.store ?? new OverlayAuthStore(input.dir);
  const bus = new ChatBus();
  const server = new OverlayServer(() => bus.messages, new Logger(null), {
    auth: { signer: () => store.signer(), verifyRootKey: (key) => store.verifyRootKey(key) },
  });
  servers.push(server);
  const port = await server.start(0);
  const engine = new ChatOverlayEngine(chatContext(input.dir, bus, server));
  engines.push(engine);
  await engine.start();
  return { port, store };
}

function documentUrl(port: number, pathname: string, params: Record<string, string>): string {
  const url = new URL(`http://127.0.0.1:${port}${pathname}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url.toString();
}

function ticketSetFrom(html: string): Record<string, string> {
  const match = /scTickets\s*=\s*(\{[^\n]*\});/.exec(html);
  if (!match) throw new Error("the served page did not carry a ticket set");
  return JSON.parse(match[1] ?? "{}") as Record<string, string>;
}

function chatDocFrom(html: string): string {
  const match = /src="[^"]*\/overlay\/chat\?[^"]*doc=([^"&]+)/.exec(html);
  if (!match) throw new Error("the combined page did not carry a chat doc ticket");
  return decodeURIComponent(match[1] ?? "");
}

describe("SA-3 logical page and ticket sets", () => {
  it("resolves /overlay by layer and the alerts/layout branch, and never mints events", () => {
    const url = (query: string) => new URL(`http://127.0.0.1/overlay${query}`);
    expect(logicalPage("/overlay", url(""), true)).toBe("combined");
    expect(logicalPage("/overlay", url(""), false)).toBe("chat");
    expect(logicalPage("/overlay", url("?layer=chat"), true)).toBe("chat");
    expect(logicalPage("/overlay", url("?layer=alerts"), true)).toBe("alerts");
    expect(logicalPage("/overlay", url("?layer=tts"), true)).toBe("tts");
    expect(logicalPage("/overlay/chat", url(""), true)).toBe("chat");
    expect(pageScopes("combined")).toEqual(["chat", "alerts", "tts", "polls", "layout"]);
    for (const page of ["combined", "chat", "alerts", "tts"] as const) {
      expect(pageScopes(page)).not.toContain("events");
    }
  });

  it("renders the chat iframe doc with the layout's chat-widget preset and the shell's editor bit", () => {
    const layout = {
      widgets: [{ type: "builtin.chat", settings: { presetId: "vertical" } }],
    } as unknown as ResolvedLayout;
    const ticket = mintChatDocumentTicket(signer(), layout, true);
    const claims = signer().verify(ticket);
    expect(claims?.scp).toBe("doc");
    expect(claims?.aud).toBe("chat");
    expect(claims?.preset).toBe("vertical");
    expect(claims?.ed).toBe(1);
  });

  it("substitutes the sentinel once with the ticket set", () => {
    const html = "<script>var scTickets = __SC_TICKETS__;</script>";
    const replaced = applyPageTickets(html, { chat: "t1" });
    expect(replaced).toContain('var scTickets = {"chat":"t1"};');
    expect(replaced).not.toContain("__SC_TICKETS__");
  });
});

describe("SA-3 document authentication", () => {
  it("refuses a key fetch without the root and accepts the current root", () => {
    const dir = tmpdir();
    const store = new OverlayAuthStore(dir);
    const url = (params: Record<string, string>) => {
      const next = new URL("http://127.0.0.1/overlay/chat");
      for (const [name, value] of Object.entries(params)) next.searchParams.set(name, value);
      return next;
    };
    const refused = authenticateDocument({
      server: { overlayAuth: { signer: () => store.signer(), verifyRootKey: (key) => store.verifyRootKey(key) } },
      url: url({}),
      page: "chat",
      dir,
    });
    expect(refused.ok).toBe(false);
    const accepted = authenticateDocument({
      server: { overlayAuth: { signer: () => store.signer(), verifyRootKey: (key) => store.verifyRootKey(key) } },
      url: url({ key: store.rootSecret(), preset: "vertical", editor: "1" }),
      page: "chat",
      dir,
    });
    expect(accepted.ok).toBe(true);
    expect(Object.keys(accepted.tickets)).toEqual(["chat"]);
    expect(accepted.bindings).toMatchObject({ preset: "vertical", ed: 1 });
  });

  it("binds a doc fetch to its audience and refuses contradicting identity params", () => {
    const dir = tmpdir();
    const s = signer();
    const auth = { overlayAuth: { signer: () => s, verifyRootKey: () => false } };
    const doc = (aud: string, bindings?: { preset?: string; ed?: 0 | 1; layout?: string }) =>
      documentUrl(1, "/overlay/chat", { doc: s.mintDocTicket(aud, bindings) });
    const urlOf = (raw: string) => new URL(raw);
    expect(authenticateDocument({ server: auth, url: urlOf(doc("chat")), page: "chat", dir }).ok).toBe(true);
    expect(authenticateDocument({ server: auth, url: urlOf(doc("combined")), page: "chat", dir }).ok).toBe(false);
    expect(authenticateDocument({ server: auth, url: urlOf(doc("chat")), page: "combined", dir }).ok).toBe(false);
    const presetUrl = new URL(doc("chat", { preset: "default" }));
    presetUrl.searchParams.set("preset", "vertical");
    expect(authenticateDocument({ server: auth, url: presetUrl, page: "chat", dir }).ok).toBe(false);
    const editorUrl = new URL(doc("chat", { ed: 0 }));
    editorUrl.searchParams.set("editor", "1");
    expect(authenticateDocument({ server: auth, url: editorUrl, page: "chat", dir }).ok).toBe(false);
    const nonIdentity = new URL(doc("chat"));
    nonIdentity.searchParams.set("fit", "widget");
    expect(authenticateDocument({ server: auth, url: nonIdentity, page: "chat", dir }).ok).toBe(true);
  });
});

describe("SA-3 document routes", () => {
  it("401s the chat/combined/tts routes with the refusal page and pins the headers", async () => {
    const dir = tmpdir();
    const { port } = await startChatServer({ dir });
    for (const pathname of ["/overlay", "/overlay/chat", "/overlay/tts"]) {
      const res = await fetch(documentUrl(port, pathname, {}));
      expect(res.status, pathname).toBe(401);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("www-authenticate")).toBeNull();
      const body = await res.text();
      expect(body).toContain("This overlay source needs the current overlay URL from Stream Cleric.");
      expect(body).toContain("sc-auth-failed");
    }
  });

  it("serves keyed pages with a ticket set and refuses mismatched doc audiences", async () => {
    const dir = tmpdir();
    const { port, store } = await startChatServer({ dir });
    const root = store.rootSecret();

    const chat = await fetch(documentUrl(port, "/overlay/chat", { key: root }));
    expect(chat.status).toBe(200);
    expect(chat.headers.get("referrer-policy")).toBe("no-referrer");
    const chatHtml = await chat.text();
    expect(chatHtml).not.toContain("__SC_TICKETS__");
    expect(typeof ticketSetFrom(chatHtml).chat).toBe("string");

    const tts = await fetch(documentUrl(port, "/overlay/tts", { key: root }));
    expect(tts.status).toBe(200);
    expect(typeof ticketSetFrom(await tts.text()).tts).toBe("string");

    const combined = await fetch(documentUrl(port, "/overlay", { key: root }));
    expect(combined.status).toBe(200);
    const combinedTicket = chatDocFrom(await combined.text());
    expect(store.signer().verify(combinedTicket)?.aud).toBe("chat");

    const chatAudAtCombined = await fetch(documentUrl(port, "/overlay", { doc: store.signer().mintDocTicket("chat") }));
    expect(chatAudAtCombined.status).toBe(401);
    const combinedAudAtChat = await fetch(documentUrl(port, "/overlay/chat", { doc: store.signer().mintDocTicket("combined") }));
    expect(combinedAudAtChat.status).toBe(401);
    const contradiction = await fetch(documentUrl(port, "/overlay/chat", {
      doc: store.signer().mintDocTicket("chat", { preset: "default" }),
      preset: "vertical",
    }));
    expect(contradiction.status).toBe(401);
  });

  it("uses the resolved layout's chat preset in the chat iframe doc", async () => {
    const dir = tmpdir();
    const { port, store } = await startChatServer({ dir });
    const rect = chatBoxRect(defaultPreset().box);
    const file = buildAdoptedLayout({
      presetId: "vertical",
      chatRect: rect,
      cardX: 50,
      cardY: 8,
      cardWidth: 70,
      ids: {
        chat: "11111111-1111-4111-8111-111111111111",
        alerts: "22222222-2222-4222-8222-222222222222",
        speech: "33333333-3333-4333-8333-333333333333",
      },
    });
    await saveOverlayLayout(dir, file);
    const combined = await fetch(documentUrl(port, "/overlay", { key: store.rootSecret() }));
    expect(combined.status).toBe(200);
    const claims = store.signer().verify(chatDocFrom(await combined.text()));
    expect(claims?.aud).toBe("chat");
    expect(claims?.preset).toBe("vertical");
  });

  it("serves the alerts route keyed and refuses it bare", async () => {
    const dir = tmpdir();
    const store = new OverlayAuthStore(dir);
    const server = new OverlayServer(() => [], new Logger(null), {
      auth: { signer: () => store.signer(), verifyRootKey: (key) => store.verifyRootKey(key) },
    });
    servers.push(server);
    const engine = new RedeemEngine(redeemContext(dir, server));
    redeemEngines.push(engine);
    await engine.start();
    const port = await server.start(0);
    expect((await fetch(documentUrl(port, "/overlay/alerts", {}))).status).toBe(401);
    const ok = await fetch(documentUrl(port, "/overlay/alerts", { key: store.rootSecret() }));
    expect(ok.status).toBe(200);
    expect(typeof ticketSetFrom(await ok.text()).alerts).toBe("string");
  });
});

describe("SA-3 rotation end to end", () => {
  it("kills the old key and old tickets, drops live clients, and admits the new key", async () => {
    const dir = tmpdir();
    const { port, store } = await startChatServer({ dir });
    const oldRoot = store.rootSecret();
    const oldTicket = store.signer().mintSocketTicket("chat");
    const ws = await RawWs.connect(port, `/ws/chat?ticket=${oldTicket}`);
    await store.rotate();
    const server = servers[servers.length - 1];
    server?.dropAllClients();
    await until(() => (server ? server.clientCount("/ws/chat") === 0 : true), "the old client to drop");
    ws.destroy();

    expect((await fetch(documentUrl(port, "/overlay/chat", { key: oldRoot }))).status).toBe(401);
    const oldUpgrade = await rawUpgradeStatus(port, `/ws/chat?ticket=${oldTicket}`);
    expect(oldUpgrade).toBe(401);

    const fresh = await fetch(documentUrl(port, "/overlay/chat", { key: store.rootSecret() }));
    expect(fresh.status).toBe(200);
    const ticket = ticketSetFrom(await fresh.text()).chat ?? "";
    const next = await RawWs.connect(port, `/ws/chat?ticket=${encodeURIComponent(ticket)}`);
    expect(server?.clientCount("/ws/chat")).toBe(1);
    next.destroy();

    const restarted = new OverlayAuthStore(dir);
    expect(restarted.verifyRootKey(oldRoot)).toBe(false);
    expect(restarted.verifyRootKey(store.rootSecret())).toBe(true);
  });
});

describe("SA-3 refusal recovery", () => {
  it("consumes ticket-refresh and composes socket URLs from the page set", () => {
    const tickets: Record<string, string> = { chat: "old" };
    expect(applyTicketRefresh(tickets, { type: "ticket-refresh", scope: "chat", ticket: "new", exp: 1 })).toBe(true);
    expect(tickets.chat).toBe("new");
    expect(applyTicketRefresh(tickets, { type: "hello" })).toBe(false);
    expect(withSocketTicket("/ws/chat?preset=default", "chat", tickets)).toBe("/ws/chat?preset=default&ticket=new");
  });

  it("clears widget holder state so a new connection never reuses old tickets", () => {
    const hold = createWidgetTicketHold();
    hold.hold([{ instanceId: "a", ticket: "T1", exp: 1_000_000, doc: "D1" }]);
    expect(hold.stamp("a", { type: "ready" }).kind).toBe("frame");
    hold.clear();
    expect(hold.current("a")).toBeUndefined();
    expect(hold.document("a")).toBeUndefined();
    expect(hold.stamp("a", { type: "ready" }).kind).toBe("queued");
  });

  it("shows words in the refusal page and bubbles sc-auth-failed from a framed document", () => {
    const page = refusalPage();
    expect(page).toContain("This overlay source needs the current overlay URL from Stream Cleric.");
    expect(page).toContain("Copy it in Stream Cleric under Settings → Integrations → Overlay key, and paste it into this source's URL.");
    const calls: unknown[] = [];
    const fakeWindow = {
      parent: {
        postMessage: (message: unknown) => calls.push(message),
      },
    };
    // eslint-disable-next-line typescript/no-implied-eval -- the refusal page's own inline backstop
    new Function("window", refusalBubbleScript())(fakeWindow);
    expect(calls).toEqual([{ type: "sc-auth-failed" }]);
  });

  it("backs off on 503 without reloading, and reloads at most once per 10 s on 401", () => {
    const now = 1_000_000;
    expect(socketFailureAction({ framed: false, status: 503, now, lastReloadAt: 0 })).toEqual({ action: "backoff" });
    expect(socketFailureAction({ framed: false, status: 401, now, lastReloadAt: 0 })).toEqual({ action: "reload", reloadAt: now });
    expect(socketFailureAction({ framed: false, status: 401, now: now + 5_000, lastReloadAt: now })).toEqual({ action: "backoff" });
    expect(socketFailureAction({ framed: false, status: 401, now: now + 10_000, lastReloadAt: now }).action).toBe("reload");
    expect(socketFailureAction({ framed: true, status: 401, now, lastReloadAt: now }).action).toBe("bubble");
  });

  it("trusts an sc-auth-failed message only from the page's own origin (#805)", () => {
    const own = "http://127.0.0.1:4777";
    expect(authFailedMessageTrusted(own, own)).toBe(true);
    expect(authFailedMessageTrusted("http://evil.example", own)).toBe(false);
    expect(authFailedMessageTrusted("", own)).toBe(false);
    expect(authFailedMessageTrusted("null", own)).toBe(false);
  });
});

describe("SA-3 keyed URL composition", () => {
  it("keeps snapshots unkeyed and composes keyed URLs only at the surface", () => {
    const pages = overlayEndpoint(true, "127.0.0.1", 4777);
    expect(pages.urls.combined).toBe("http://127.0.0.1:4777/overlay");
    expect(pages.urls.combined).not.toContain("key=");
    const keyed = keyedOverlayPages(pages.urls, "root-key");
    expect(keyed.combined).toContain("key=root-key");
    expect(keyed.tts).toBe("http://127.0.0.1:4777/overlay/tts?key=root-key");
    expect(pages.urls.combined).not.toContain("key=");
    expect(overlayLinks("http://127.0.0.1:4777/overlay/alerts")).toEqual({
      combined: "http://127.0.0.1:4777/overlay",
      alerts: "http://127.0.0.1:4777/overlay/alerts",
      chat: "http://127.0.0.1:4777/overlay/chat",
    });
    expect(overlayPageUrl("http://127.0.0.1:4777/overlay/alerts?key=root", "/overlay")).toBe("http://127.0.0.1:4777/overlay");
  });

  it("never lets diagnostics read overlay-auth.json", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src/main/diagnostics.ts"), "utf8");
    expect(source).not.toContain("overlay-auth.json");
    expect(source).not.toContain("OverlayAuthStore");
  });
});

describe("SA-3 widget document route extraction", () => {
  it("passes ?doc= and ?ticket= through the registered route", async () => {
    const seen: Array<string | undefined> = [];
    const fake = {
      serve: async (_pathname: string, _fetchDest: string | undefined, credential: string | undefined) => {
        seen.push(credential);
        return { status: 200, headers: { "Content-Type": "text/html" }, body: Buffer.from("ok") };
      },
    };
    const server = new OverlayServer(() => [], new Logger(null), { auth: testAuth() });
    servers.push(server);
    server.registerPrefix("GET", "/overlay/widget/", async (req, res, url) => {
      await serveWidgetDocument(fake, req, res, url);
    });
    const port = await server.start(0);
    const id = "11111111-1111-4111-8111-111111111111";
    expect((await fetch(`http://127.0.0.1:${port}/overlay/widget/${id}?doc=doc-credential`)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${port}/overlay/widget/${id}?ticket=widget-credential`)).status).toBe(200);
    expect(seen).toEqual(["doc-credential", "widget-credential"]);
  });
});

function redeemContext(dir: string, server: OverlayServer): AppContext {
  const events: WithoutSeq<AppEvent>[] = [];
  return {
    host: new DeskHost(),
    version: VERSION,
    log: new Logger(null),
    settings: {
      file: path.join(dir, "settings.json"),
      load: () => ({
        platforms: { confirmed: true, enabled: ["twitch"], kickAcknowledged: false },
        twitchChannel: "examplechannel",
      }),
    },
    auth: {
      state: () => ({ loggedIn: false, userId: "", login: "", scopes: [], missingScopes: [] }),
      addListener: () => () => {},
    },
    helix: {},
    server,
    emit: (event: WithoutSeq<AppEvent>) => {
      events.push(event);
    },
  } as unknown as AppContext;
}

function rawUpgradeStatus(port: number, target: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: target,
      headers: {
        Host: `127.0.0.1:${port}`,
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
        "Sec-WebSocket-Version": "13",
      },
    }, (res: { statusCode?: number; resume: () => void; on: (event: string, fn: () => void) => void }) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end();
  });
}
