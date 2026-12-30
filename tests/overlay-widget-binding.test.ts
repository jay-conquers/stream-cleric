import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ChatBus } from "../src/main/chat-bus";
import { DeskHost } from "../src/main/desk-host";
import { Logger } from "../src/shared/logger";
import { OverlayServer, type OverlayServerAuth } from "../src/main/server";
import { ChatOverlayEngine } from "../src/main/stages/chat";
import { SettingsStore } from "../src/main/settings";
import { WidgetHost } from "../src/main/widget-host";
import { saveOverlayLayout } from "../src/main/overlay-layout";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { defaultConfigGuard } from "../src/shared/config-guard";
import { createTicketSigner, type TicketSigner } from "../src/main/overlay-tickets";
import { createWidgetTicketHold, refreshDelayMs } from "../src/shared/widget-ticket-shell";
import { layoutShellScript } from "../src/main/redeems/combined-overlay";
import { layoutFrame, normalizeOverlayLayout } from "../src/shared/overlay-layout";
import type { AppContext } from "../src/main/stages/types";
import { RawWs } from "./helpers/raw-ws";
import { until } from "./helpers/fetch-router";
import { testAuth } from "./helpers/overlay-auth";

const KEY = Buffer.from("sa2-test-signing-key-0123456789abcdef", "utf8");
const VERSION = "0.18.0";
const WIDGET_ID = "00000000-0000-4000-8000-0000000000aa";
const WIDGET_ID_B = "00000000-0000-4000-8000-0000000000bb";

const dirs: string[] = [];
const servers: OverlayServer[] = [];
const engines: ChatOverlayEngine[] = [];

afterEach(async () => {
  for (const engine of engines) await engine.stop();
  engines.length = 0;
  for (const server of servers) await server.stop();
  servers.length = 0;
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tmpdir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-sa2-"));
  dirs.push(dir);
  return dir;
}

function signer(nowSeconds?: () => number): TicketSigner {
  return createTicketSigner(KEY, nowSeconds ? { nowSeconds } : {});
}

/** A package instance layout file with the given widget id (and an optional second). */
function layoutFile(widgetId: string, secondId?: string): unknown {
  const widgets: unknown[] = [{
    id: widgetId,
    type: "example.goal-bar",
    name: "Goal bar",
    packageId: "example.goal-bar",
    settings: { packageVersion: "1.2.0" },
    transform: { x: 0, y: 0, width: 320, height: 180, rotation: 0 },
  }];
  if (secondId) {
    widgets.push({
      id: secondId,
      type: "example.goal-bar",
      name: "Goal bar 2",
      packageId: "example.goal-bar",
      settings: { packageVersion: "1.2.0" },
      transform: { x: 400, y: 0, width: 320, height: 180, rotation: 0 },
    });
  }
  return {
    version: 1,
    layouts: [{
      id: "main",
      name: "Main",
      width: 1920,
      height: 1080,
      widgets,
    }],
  };
}

function writePackage(dir: string, assets: string[] = []): void {
  const root = path.join(dir, "widgets", "example.goal-bar", "1.2.0");
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "manifest.json"), JSON.stringify({
    format: "stream-cleric.widget",
    formatVersion: 1,
    id: "example.goal-bar",
    name: "Goal bar",
    version: "1.2.0",
    minApp: "0.18.0",
    api: 1,
    license: "MIT",
    author: "Ada",
    attribution: "Ada",
    homepage: "",
    entry: { html: "widget.html", css: "widget.css", js: "widget.js" },
    fields: [],
    permissions: [],
    assets,
  }));
  fs.writeFileSync(path.join(root, "widget.html"), "<p>Goal</p>");
  fs.writeFileSync(path.join(root, "widget.css"), "p{}");
  fs.writeFileSync(path.join(root, "widget.js"), "console.log('goal');\n");
  for (const asset of assets) {
    const file = path.join(root, asset);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `asset:${asset}`);
  }
}

interface Sent {
  clientId: string;
  event: Record<string, unknown>;
}

/** A WidgetHost whose `send` records (clientId, event) pairs. */
function makeHost(dir: string, auth: OverlayServerAuth = testAuth(), client?: (id: string) => { editor: boolean; layoutId: string } | null): { host: WidgetHost; sent: Sent[] } {
  const sent: Sent[] = [];
  const widgetHost = new WidgetHost({
    dir,
    guard: defaultConfigGuard,
    send: (clientId, event) => sent.push({ clientId, event: event as Record<string, unknown> }),
    client: client ?? (() => ({ editor: false, layoutId: "" })),
    recents: () => [],
    lines: () => [],
    live: () => ({}),
    auth,
  });
  return { host: widgetHost, sent };
}

function widgetUp(id: string, message: unknown, ticket?: string, inst?: string, refresh?: boolean): string {
  const frame: Record<string, unknown> = { type: "widget-up", id, message };
  if (inst !== undefined) frame.inst = inst;
  if (ticket !== undefined) frame.ticket = ticket;
  if (refresh !== undefined) frame.refresh = refresh;
  return JSON.stringify(frame);
}

function widgetDownEvents(sent: Sent[], type: string): Sent[] {
  return sent.filter((s) => s.event.type === "widget-down" && (s.event.message as { type?: string })?.type === type);
}

describe("SA-2 host stamp verification", () => {
  it("dispatches a genuine stamped ready after pre-mint", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const { host, sent } = makeHost(dir, { signer: () => s });
    host.mintTicketsFor("client");
    const frame = sent.find((row) => row.event.type === "widget-tickets");
    const tickets = (frame?.event.tickets ?? []) as { instanceId: string; ticket: string }[];
    expect(tickets.map((t) => t.instanceId)).toEqual([WIDGET_ID]);
    const ticket = tickets[0]?.ticket ?? "";
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, ticket, WIDGET_ID));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(1);
  });

  it("drops a frame stamped with another instance's genuine ticket", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID, WIDGET_ID_B));
    const s = signer();
    const { host, sent } = makeHost(dir, { signer: () => s });
    host.mintTicketsFor("client");
    const frame = sent.find((row) => row.event.type === "widget-tickets");
    const tickets = (frame?.event.tickets ?? []) as { instanceId: string; ticket: string }[];
    const ticketA = tickets.find((t) => t.instanceId === WIDGET_ID)?.ticket ?? "";
    const ticketB = tickets.find((t) => t.instanceId === WIDGET_ID_B)?.ticket ?? "";
    expect(ticketA).not.toBe(ticketB);
    // A's id carrying B's genuine ticket → dropped.
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, ticketB, WIDGET_ID));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(0);
  });

  it("drops an expired stamp", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    let nowSec = 1_000_000;
    const s = signer(() => nowSec);
    const { host, sent } = makeHost(dir, { signer: () => s });
    host.mintTicketsFor("client");
    const frame = sent.find((row) => row.event.type === "widget-tickets");
    const ticket = ((frame?.event.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";
    nowSec += 3601;
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, ticket, WIDGET_ID));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(0);
  });

  it("drops a stamp for a different connection", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const { host, sent } = makeHost(dir, { signer: () => s });
    host.mintTicketsFor("client");
    const frame = sent.find((row) => row.event.type === "widget-tickets");
    const ticket = ((frame?.event.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";
    // Same ticket, presented from a different connection id.
    host.handleText("other", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, ticket, WIDGET_ID));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(0);
  });

  it("drops an unstamped non-ready frame from a package instance while enforcing", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const { host, sent } = makeHost(dir, { signer: () => s });
    host.mintTicketsFor("client");
    // An unstamped `store-set` is not the lapse bootstrap (only a `ready` is),
    // so it is dropped with no mint and no load.
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "store-set", key: "x", value: "y" }));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(0);
    expect(sent.filter((row) => row.event.type === "widget-tickets").length).toBe(1);
  });
});

describe("SA-2 refresh replacement", () => {
  it("replaces a near-expiry held ticket and drops frames stamped with the old one", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    let nowSec = 2_000_000;
    const s = signer(() => nowSec);
    const { host, sent } = makeHost(dir, { signer: () => s });
    host.mintTicketsFor("client");
    const first = ((sent.find((row) => row.event.type === "widget-tickets")?.event.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, first, WIDGET_ID));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(1);

    // A second mint (refresh) replaces the held ticket only once it is inside the
    // ≤120 s re-mint window (SA-2F F3). Advance the clock so the freshly minted
    // ticket differs from the first (stateless HMAC mints identical tickets within
    // the same second) and the held ticket has ~60 s of life left.
    nowSec += 3540;
    host.mintTicketsFor("client");
    const frames = sent.filter((row) => row.event.type === "widget-tickets");
    const second = ((frames[frames.length - 1]?.event.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";
    expect(second).not.toBe(first);

    // The old ticket is now dropped.
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, first, WIDGET_ID));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(1);
    // The new ticket still dispatches.
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, second, WIDGET_ID));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(2);
  });
});

describe("SA-2 down-frame routing", () => {
  it("delivers a widget load only to the connection that readied it", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const { host, sent } = makeHost(dir, { signer: () => s });
    host.mintTicketsFor("client-a");
    host.mintTicketsFor("client-b");
    const ticketA = ((sent.find((row) => row.event.type === "widget-tickets" && row.clientId === "client-a")?.event.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";
    host.handleText("client-a", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, ticketA, WIDGET_ID));
    const loads = widgetDownEvents(sent, "widget-load");
    expect(loads.length).toBe(1);
    expect(loads[0]?.clientId).toBe("client-a");
  });
});

describe("SA-2 serve no-data verification", () => {
  it("serves the document only with a valid doc ticket when enforcing; a widget ticket is refused", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const { host } = makeHost(dir, { signer: () => s });
    const pathname = `/overlay/widget/${WIDGET_ID}`;

    const refused = await host.serve(pathname);
    expect(refused.status).toBe(401);

    // A widget ticket is only a frame stamp; it never authorizes the document.
    const widgetTicket = s.mintWidgetTicket(WIDGET_ID, "client");
    const refusedWidget = await host.serve(pathname, undefined, widgetTicket);
    expect(refusedWidget.status).toBe(401);

    const docTicket = s.mintWidgetDocTicket(WIDGET_ID);
    const viaDoc = await host.serve(pathname, undefined, docTicket);
    expect(viaDoc.status).toBe(200);

    // A doc credential bound to another widget document does not authorize this one.
    const otherDoc = s.mintWidgetDocTicket(WIDGET_ID_B);
    const wrongDoc = await host.serve(pathname, undefined, otherDoc);
    expect(wrongDoc.status).toBe(401);

    // A widget ticket for a different instance does not authorize this document.
    const otherTicket = s.mintWidgetTicket(WIDGET_ID_B, "client");
    const wrong = await host.serve(pathname, undefined, otherTicket);
    expect(wrong.status).toBe(401);
  });

  it("always enforces: a document without a credential is refused (no unwired bypass)", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const { host } = makeHost(dir);
    const granted = await host.serve(`/overlay/widget/${WIDGET_ID}`);
    expect(granted.status).toBe(401);
  });
});

describe("W3.5 hosted widget asset credential (F7)", () => {
  const ASSET = "assets/logo.png";
  const ASSET_PATH = encodeURIComponent(ASSET);

  it("requires the same instance/aud doc credential as the document when hosted", async () => {
    const dir = tmpdir();
    writePackage(dir, [ASSET]);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const { host } = makeHost(dir, { signer: () => s, hosted: true });
    const pathname = `/overlay/widget/${WIDGET_ID}/asset/${ASSET_PATH}`;

    expect((await host.serve(pathname)).status).toBe(401);
    // A frame-stamp widget ticket never authorizes an asset.
    expect((await host.serve(pathname, undefined, s.mintWidgetTicket(WIDGET_ID, "client"))).status).toBe(401);
    // A doc credential bound to another widget document does not either.
    expect((await host.serve(pathname, undefined, s.mintWidgetDocTicket(WIDGET_ID_B))).status).toBe(401);

    const ok = await host.serve(pathname, undefined, s.mintWidgetDocTicket(WIDGET_ID));
    expect(ok.status).toBe(200);
    expect(ok.body.toString("utf8")).toBe(`asset:${ASSET}`);
  });

  it("serves desktop assets with no credential, exactly as before", async () => {
    const dir = tmpdir();
    writePackage(dir, [ASSET]);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const { host } = makeHost(dir);
    const res = await host.serve(`/overlay/widget/${WIDGET_ID}/asset/${ASSET_PATH}`);
    expect(res.status).toBe(200);
    expect(res.body.toString("utf8")).toBe(`asset:${ASSET}`);
  });

  it("puts the held doc credential on hosted widget-load asset URLs", async () => {
    const dir = tmpdir();
    writePackage(dir, [ASSET]);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const { host, sent } = makeHost(dir, { signer: () => s, hosted: true });
    host.mintTicketsFor("client");
    const tickets = (sent.find((row) => row.event.type === "widget-tickets")?.event.tickets ?? []) as { ticket: string; doc: string }[];
    const entry = tickets[0];
    expect(entry?.doc).toBeTruthy();

    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, entry?.ticket, WIDGET_ID));
    const load = widgetDownEvents(sent, "widget-load")[0];
    const files = (load?.event.files ?? []) as { url: string }[];
    const asset = files.find((file) => file.url.includes(`/asset/${ASSET_PATH}`));
    expect(asset?.url).toBe(`/overlay/widget/${WIDGET_ID}/asset/${ASSET_PATH}?doc=${encodeURIComponent(entry?.doc ?? "")}`);

    // The URL the shell fetches authorizes through the same asset path.
    expect((await host.serve(`/overlay/widget/${WIDGET_ID}/asset/${ASSET_PATH}`, undefined, entry?.doc)).status).toBe(200);
  });
});

describe("SA-2 shell ticket hold", () => {
  it("queues up-frames until the ticket arrives, then stamps them in order", () => {
    const hold = createWidgetTicketHold();
    expect(hold.stamp("a", { v: 1, type: "ready" }).kind).toBe("queued");
    expect(hold.stamp("a", { v: 1, type: "store-get", key: "x" }).kind).toBe("queued");
    const flushed = hold.hold([{ instanceId: "a", ticket: "T1", exp: 1_000_000 }]);
    expect(flushed).toEqual(["a"]);
    const drained = hold.drain("a");
    const stamped = drained.map((message) => hold.stamp("a", message));
    expect(stamped.every((result) => result.kind === "frame")).toBe(true);
    const texts = stamped.map((result) => (result.kind === "frame" ? result.text : ""));
    const parsed = texts.map((text) => JSON.parse(text) as { type: string; id: string; ticket: string; inst: string; message: { type: string } });
    expect(parsed.map((frame) => frame.message.type)).toEqual(["ready", "store-get"]);
    expect(parsed.every((frame) => frame.id === "a" && frame.ticket === "T1" && frame.inst === "a")).toBe(true);
  });

  it("swaps in a refreshed ticket and stamps with the new one", () => {
    const hold = createWidgetTicketHold();
    hold.hold([{ instanceId: "a", ticket: "T1", exp: 1_000_000 }]);
    hold.hold([{ instanceId: "a", ticket: "T2", exp: 2_000_000 }]);
    expect(hold.current("a")?.ticket).toBe("T2");
    const result = hold.stamp("a", { v: 1, type: "ready" });
    expect(result.kind).toBe("frame");
    const frame = JSON.parse((result as { text: string }).text) as { ticket: string };
    expect(frame.ticket).toBe("T2");
  });
});

describe("SA-2 host is always wired", () => {
  it("bootstraps a ticketless ready for a bound instance: mints tickets and loads", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const { host, sent } = makeHost(dir);
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(1);
    // The lapse bootstrap mints fresh tickets for the connection.
    expect(sent.some((row) => row.event.type === "widget-tickets")).toBe(true);
  });
});

describe("SA-2 pre-mint on layout connect", () => {
  it("delivers widget-tickets at connect and loads a stamped package", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const bus = new ChatBus();
    const server = new OverlayServer(() => bus.messages, new Logger(null), { auth: { signer: () => s } });
    servers.push(server);
    const port = await server.start(0);
    const ctx = fakeContext(dir, bus, server);
    const engine = new ChatOverlayEngine(ctx);
    engines.push(engine);
    await engine.start();

    const layoutTicket = s.mintSocketTicket("layout");
    const ws = await RawWs.connect(port, `/ws/layout?ticket=${encodeURIComponent(layoutTicket)}`);
    await until(() => textFrames(ws).some((frame) => frame.type === "widget-tickets"), "the widget-tickets frame");
    const frame = textFrames(ws).find((row) => row.type === "widget-tickets");
    const tickets = (frame?.tickets ?? []) as { instanceId: string; ticket: string }[];
    expect(tickets.map((t) => t.instanceId)).toEqual([WIDGET_ID]);
    const ticket = tickets[0]?.ticket ?? "";

    ws.sendText(widgetUp(WIDGET_ID, { v: 1, type: "ready" }, ticket, WIDGET_ID));
    await until(() => textFrames(ws).some((row) => row.type === "widget-down" && (row.message as { type?: string })?.type === "widget-load"), "the widget-load down frame");
    ws.destroy();
  });
});

describe("SA-4 shell stamping (supersedes the SA-2F F1 enforce-baking pin)", () => {
  it("renders the layout shell with the stamping path and no enforcement switch", () => {
    const adopted = normalizeOverlayLayout({ version: 1, layouts: [{ id: "main", name: "Main", widgets: [] }] });
    if (!adopted.ok) throw new Error(adopted.message);
    const script = layoutShellScript("/ws/layout", layoutFrame(adopted.file));
    // SA-4 removed the staging flag and the `scTokenEnforce` token it baked, so
    // there is no shell-side on/off switch left to get type-inconsistent (the
    // F1 failure mode) or to leave every package widget dead at a flip.
    expect(script).not.toContain("scTokenEnforce");
    expect(script).not.toMatch(/var enforced\s*=/);
    // The stamping path, the holder's queue, and the per-instance doc credential
    // are unconditional now.
    expect(script).toContain("ticketHold.stamp(");
    expect(script).toContain("ticketHold.document(");
    expect(script).toContain("applyWidgetDocument");
  });
});

describe("SA-2F refresh-ready path (F2)", () => {
  it("a valid stamped refresh-ready delivers a fresh widget-tickets frame without a duplicate load", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    let nowSec = 2_000_000;
    const s = signer(() => nowSec);
    const { host, sent } = makeHost(dir, { signer: () => s });
    host.mintTicketsFor("client");
    const first = ((sent.find((row) => row.event.type === "widget-tickets")?.event.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, first, WIDGET_ID));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(1);

    // The shell's refresh timer fires at exp − 60 s; advance there so the held
    // ticket is inside the ≤120 s re-mint window and a fresh ticket is delivered.
    nowSec += 3540;
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, first, WIDGET_ID, true));
    expect(sent.filter((row) => row.event.type === "widget-tickets").length).toBe(2);
    expect(widgetDownEvents(sent, "widget-load").length).toBe(1);
  });

  it("drops an invalid-stamp or expired-stamp refresh without minting", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    let nowSec = 2_000_000;
    const s = signer(() => nowSec);
    const { host, sent } = makeHost(dir, { signer: () => s });
    host.mintTicketsFor("client");
    const first = ((sent.find((row) => row.event.type === "widget-tickets")?.event.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, first, WIDGET_ID));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(1);

    // Invalid stamp: a refresh-ready carrying a ticket that is not the held one.
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, "not-the-held-ticket", WIDGET_ID, true));
    // Expired stamp: advance past exp and present the (now expired) held ticket.
    nowSec += 3601;
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, first, WIDGET_ID, true));
    expect(sent.filter((row) => row.event.type === "widget-tickets").length).toBe(1);
    expect(widgetDownEvents(sent, "widget-load").length).toBe(1);
  });

  it("a refresh-ready for an instance with no session behaves as a real ready", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const { host, sent } = makeHost(dir, { signer: () => s });
    host.mintTicketsFor("client");
    const first = ((sent.find((row) => row.event.type === "widget-tickets")?.event.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";
    // No ready yet — no session — so the refresh-ready falls through to a real ready.
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, first, WIDGET_ID, true));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(1);
  });
});

describe("SA-2F shell refresh timer (F2)", () => {
  it("pins refreshDelayMs for a normal expiry and the 1 s floor", () => {
    const nowMs = 1_000_000_000;
    const nowSec = nowMs / 1000;
    // exp = now + 3600 s → the timer fires at exp − 60 s, i.e. 3540 s out.
    expect(refreshDelayMs(nowSec + 3600, nowMs)).toBe(3540 * 1000);
    // Near or past expiry floors to 1 s.
    expect(refreshDelayMs(nowSec + 30, nowMs)).toBe(1000);
    expect(refreshDelayMs(nowSec - 1, nowMs)).toBe(1000);
  });
});

describe("SA-2F held-ticket re-mint (F3)", () => {
  it("does not replace a still-valid held ticket on a layout re-send", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const { host, sent } = makeHost(dir, { signer: () => s });
    host.mintTicketsFor("client");
    const first = ((sent.find((row) => row.event.type === "widget-tickets")?.event.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";
    // A second layout frame re-mints; the held ticket is still comfortably valid,
    // so it is NOT replaced and no new frame is delivered.
    host.mintTicketsFor("client");
    expect(sent.filter((row) => row.event.type === "widget-tickets").length).toBe(1);
    // An in-flight frame stamped with the pre-existing ticket still dispatches.
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, first, WIDGET_ID));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(1);
  });
});

describe("SA-2F lapse bootstrap (F3)", () => {
  it("accepts an unstamped ready only for a bound instance, mints fresh tickets, and loads", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    let nowSec = 2_000_000;
    const s = signer(() => nowSec);
    const { host, sent } = makeHost(dir, { signer: () => s });
    host.mintTicketsFor("client");
    const first = ((sent.find((row) => row.event.type === "widget-tickets")?.event.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";

    // Advance past exp — the held ticket is now expired.
    nowSec += 3601;
    // The shell's unstamped synthetic ready (no ticket, refresh marker).
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, undefined, undefined, true));
    // Fresh tickets arrived (a second widget-tickets frame)…
    expect(sent.filter((row) => row.event.type === "widget-tickets").length).toBe(2);
    const fresh = ((sent.filter((row) => row.event.type === "widget-tickets")[1]?.event.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";
    // …and the ready was processed as a first ready (widget-load).
    expect(widgetDownEvents(sent, "widget-load").length).toBe(1);
    // A subsequent stamped frame with the fresh ticket dispatches.
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, fresh, WIDGET_ID));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(2);
    // The pre-existing expired ticket does not dispatch.
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, first, WIDGET_ID));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(2);
  });

  it("does not bootstrap a stamped-but-invalid frame", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const { host, sent } = makeHost(dir, { signer: () => s });
    host.mintTicketsFor("client");
    // A wrong ticket (a string) is a stamped-but-invalid frame, never a bootstrap.
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, "wrong", WIDGET_ID));
    expect(sent.filter((row) => row.event.type === "widget-tickets").length).toBe(1);
    expect(widgetDownEvents(sent, "widget-load").length).toBe(0);
  });

  it("does not bootstrap a non-ready command or an unbound instance", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const { host, sent } = makeHost(dir, { signer: () => s });
    host.mintTicketsFor("client");
    // A store-set (not a ready) is never a bootstrap.
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "store-set", key: "x", value: "y" }));
    // An unbound instance id is never a bootstrap.
    host.handleText("client", widgetUp("00000000-0000-4000-8000-0000000000ff", { v: 1, type: "ready" }));
    expect(sent.filter((row) => row.event.type === "widget-tickets").length).toBe(1);
    expect(widgetDownEvents(sent, "widget-load").length).toBe(0);
  });
});

describe("SA-2F shell holder bound + forget (F4)", () => {
  it("caps the pending queue per instance at 32", () => {
    const hold = createWidgetTicketHold();
    for (let i = 0; i < 40; i += 1) {
      hold.stamp("a", { v: 1, type: "store-set", key: `k${i}`, value: i });
    }
    // Only the first 32 were queued; the rest were refused.
    expect(hold.stamp("a", { v: 1, type: "store-set", key: "k40", value: 40 }).kind).toBe("dropped");
    hold.hold([{ instanceId: "a", ticket: "T1", exp: 1_000_000 }]);
    expect(hold.drain("a").length).toBe(32);
  });

  it("forget clears the held ticket and the pending queue", () => {
    const hold = createWidgetTicketHold();
    hold.hold([{ instanceId: "a", ticket: "T1", exp: 1_000_000 }]);
    hold.stamp("b", { v: 1, type: "ready" });
    expect(hold.current("a")?.ticket).toBe("T1");
    hold.forget("a");
    // Held ticket is gone — a later stamp queues as if new.
    expect(hold.current("a")).toBeUndefined();
    expect(hold.stamp("a", { v: 1, type: "ready" }).kind).toBe("queued");
    // The pending queue for the forgotten instance is also cleared.
    hold.forget("b");
    expect(hold.hold([{ instanceId: "b", ticket: "T2", exp: 2_000_000 }])).toEqual([]);
  });

  it("current() returns a copy, not the live entry", () => {
    const hold = createWidgetTicketHold();
    hold.hold([{ instanceId: "a", ticket: "T1", exp: 1_000_000 }]);
    const copy = hold.current("a");
    copy!.ticket = "HACKED";
    const result = hold.stamp("a", { v: 1, type: "ready" });
    expect(result.kind).toBe("frame");
    expect(JSON.parse((result as { text: string }).text).ticket).toBe("T1");
  });
});

describe("SA-2F drop prunes held tickets (F6)", () => {
  it("mint-then-disconnect without a ready leaves no held state", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const { host, sent } = makeHost(dir, { signer: () => s });
    host.mintTicketsFor("client");
    const first = ((sent.find((row) => row.event.type === "widget-tickets")?.event.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";
    // Disconnect before any ready: the held ticket must be pruned.
    host.drop("client");
    // A frame stamped with the (now-dropped) ticket no longer dispatches.
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, first, WIDGET_ID));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(0);
  });
});

describe("SA-2F document seam credential cases (F5)", () => {
  it("serves 401 for an expired widget credential or a wrong-scope credential while enforcing", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    let nowSec = 2_000_000;
    const s = signer(() => nowSec);
    const { host } = makeHost(dir, { signer: () => s });
    const pathname = `/overlay/widget/${WIDGET_ID}`;

    const expired = s.mintWidgetTicket(WIDGET_ID, "client");
    nowSec += 3601;
    expect((await host.serve(pathname, undefined, expired)).status).toBe(401);

    const chatTicket = s.mintSocketTicket("chat");
    expect((await host.serve(pathname, undefined, chatTicket)).status).toBe(401);
  });
});

describe("SA-2F refresh-ready gate (wired, F8)", () => {
  it("a refresh:true ready on a wired host re-mints without a duplicate load", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const { host, sent } = makeHost(dir);
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(1);
    // A refresh:true ready with an existing session re-mints the ticket instead
    // of loading again.
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, undefined, undefined, true));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(1);
  });
});

describe("SA-2F minted-ticket claims at the WS level (F7)", () => {
  it("decodes the connect-time ticket and asserts conn/inst/scp/exp", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const bus = new ChatBus();
    const server = new OverlayServer(() => bus.messages, new Logger(null), { auth: { signer: () => s } });
    servers.push(server);
    const port = await server.start(0);
    const ctx = fakeContext(dir, bus, server);
    const engine = new ChatOverlayEngine(ctx);
    engines.push(engine);
    await engine.start();

    const layoutTicket = s.mintSocketTicket("layout");
    const ws = await RawWs.connect(port, `/ws/layout?ticket=${encodeURIComponent(layoutTicket)}`);
    await until(() => textFrames(ws).some((frame) => frame.type === "widget-tickets"), "the widget-tickets frame");
    const frame = textFrames(ws).find((row) => row.type === "widget-tickets");
    const tickets = (frame?.tickets ?? []) as { instanceId: string; ticket: string; exp: number }[];
    expect(tickets.map((t) => t.instanceId)).toEqual([WIDGET_ID]);
    const claims = s.verify(tickets[0]?.ticket ?? "");
    expect(claims).not.toBeNull();
    expect(claims?.scp).toBe("widget");
    expect(claims?.inst).toBe(WIDGET_ID);
    expect(typeof claims?.conn).toBe("string");
    expect(claims?.conn).toMatch(/^[0-9a-f-]{36}$/);
    expect(claims?.exp).toBeGreaterThan(2_000_000);
    ws.destroy();
  });
});

describe("SA-2F re-send over a socket (F3)", () => {
  it("a second layout frame does not replace a still-valid held ticket", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const bus = new ChatBus();
    const server = new OverlayServer(() => bus.messages, new Logger(null), { auth: { signer: () => s } });
    servers.push(server);
    const port = await server.start(0);
    const ctx = fakeContext(dir, bus, server);
    const engine = new ChatOverlayEngine(ctx);
    engines.push(engine);
    await engine.start();

    const layoutTicket = s.mintSocketTicket("layout");
    const ws = await RawWs.connect(port, `/ws/layout?ticket=${encodeURIComponent(layoutTicket)}`);
    await until(() => textFrames(ws).some((frame) => frame.type === "widget-tickets"), "the widget-tickets frame");
    const first = ((textFrames(ws).find((row) => row.type === "widget-tickets")?.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";

    // A widget move commits and broadcasts a full layout frame (a re-send).
    await engine.commitOverlayWidget(WIDGET_ID, { x: 10, y: 10, width: 320, height: 180, rotation: 0 });
    await until(() => textFrames(ws).filter((row) => row.type === "layout").length >= 2, "a second layout frame");

    // The still-valid held ticket is not replaced — no second widget-tickets frame.
    expect(textFrames(ws).filter((row) => row.type === "widget-tickets").length).toBe(1);

    // An in-flight frame stamped with the pre-existing ticket still dispatches.
    ws.sendText(widgetUp(WIDGET_ID, { v: 1, type: "ready" }, first, WIDGET_ID));
    await until(() => textFrames(ws).some((row) => row.type === "widget-down" && (row.message as { type?: string })?.type === "widget-load"), "the widget-load down frame");
    ws.destroy();
  });
});

describe("SA-2F lapse recovery over a socket (F3)", () => {
  it("recovers a lapsed ticket: an unstamped ready re-mints and a first-load package gets its widget-load", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    let nowSec = 2_000_000;
    const s = signer(() => nowSec);
    const bus = new ChatBus();
    const server = new OverlayServer(() => bus.messages, new Logger(null), { auth: { signer: () => s } });
    servers.push(server);
    const port = await server.start(0);
    const ctx = fakeContext(dir, bus, server);
    const engine = new ChatOverlayEngine(ctx);
    engines.push(engine);
    await engine.start();

    const layoutTicket = s.mintSocketTicket("layout");
    const ws = await RawWs.connect(port, `/ws/layout?ticket=${encodeURIComponent(layoutTicket)}`);
    await until(() => textFrames(ws).some((frame) => frame.type === "widget-tickets"), "the widget-tickets frame");
    const first = ((textFrames(ws).find((row) => row.type === "widget-tickets")?.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";

    // Advance the clock past exp, then send the shell's unstamped synthetic ready.
    nowSec += 3601;
    ws.sendText(widgetUp(WIDGET_ID, { v: 1, type: "ready" }, undefined, undefined, true));
    // Fresh tickets arrive…
    await until(() => textFrames(ws).filter((row) => row.type === "widget-tickets").length >= 2, "a fresh widget-tickets frame");
    const fresh = ((textFrames(ws).filter((row) => row.type === "widget-tickets")[1]?.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";
    expect(fresh).not.toBe(first);
    // …and the first-load package gets its widget-load.
    await until(() => textFrames(ws).some((row) => row.type === "widget-down" && (row.message as { type?: string })?.type === "widget-load"), "the widget-load down frame");
    ws.destroy();
  });
});

function textFrames(ws: RawWs): Array<Record<string, unknown>> {
  return ws
    .frames()
    .filter((frame) => frame.opcode === 0x1)
    .map((frame) => JSON.parse(frame.payload.toString("utf8")) as Record<string, unknown>);
}

function fakeContext(dir: string, chat: ChatBus, server: OverlayServer): AppContext {
  const ctx: AppContext = {
    host: new DeskHost(),
    log: new Logger(null),
    settings: new SettingsStore(dir),
    tokens: {} as AppContext["tokens"],
    chat,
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
