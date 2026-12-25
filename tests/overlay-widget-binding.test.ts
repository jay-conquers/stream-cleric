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
import { createWidgetTicketHold } from "../src/shared/widget-ticket-shell";
import type { AppContext } from "../src/main/stages/types";
import { RawWs } from "./helpers/raw-ws";
import { until } from "./helpers/fetch-router";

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

function writePackage(dir: string): void {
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
    assets: [],
  }));
  fs.writeFileSync(path.join(root, "widget.html"), "<p>Goal</p>");
  fs.writeFileSync(path.join(root, "widget.css"), "p{}");
  fs.writeFileSync(path.join(root, "widget.js"), "console.log('goal');\n");
}

interface Sent {
  clientId: string;
  event: Record<string, unknown>;
}

/** A WidgetHost whose `send` records (clientId, event) pairs. */
function makeHost(dir: string, auth?: OverlayServerAuth, client?: (id: string) => { editor: boolean; layoutId: string } | null): { host: WidgetHost; sent: Sent[] } {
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

function widgetUp(id: string, message: unknown, ticket?: string, inst?: string): string {
  const frame: Record<string, unknown> = { type: "widget-up", id, message };
  if (inst !== undefined) frame.inst = inst;
  if (ticket !== undefined) frame.ticket = ticket;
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
    const { host, sent } = makeHost(dir, { signer: () => s, enforce: true });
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
    const { host, sent } = makeHost(dir, { signer: () => s, enforce: true });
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
    const { host, sent } = makeHost(dir, { signer: () => s, enforce: true });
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
    const { host, sent } = makeHost(dir, { signer: () => s, enforce: true });
    host.mintTicketsFor("client");
    const frame = sent.find((row) => row.event.type === "widget-tickets");
    const ticket = ((frame?.event.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";
    // Same ticket, presented from a different connection id.
    host.handleText("other", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, ticket, WIDGET_ID));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(0);
  });

  it("drops a frame with no stamp from a package instance while enforcing", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const { host, sent } = makeHost(dir, { signer: () => s, enforce: true });
    host.mintTicketsFor("client");
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(0);
  });
});

describe("SA-2 refresh replacement", () => {
  it("replaces the held ticket and drops frames stamped with the old one", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    let nowSec = 2_000_000;
    const s = signer(() => nowSec);
    const { host, sent } = makeHost(dir, { signer: () => s, enforce: true });
    host.mintTicketsFor("client");
    const first = ((sent.find((row) => row.event.type === "widget-tickets")?.event.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, first, WIDGET_ID));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(1);

    // A second mint (refresh) replaces the held ticket. Advance the clock so the
    // freshly minted ticket differs from the first (stateless HMAC mints identical
    // tickets within the same second).
    nowSec += 60;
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
    const { host, sent } = makeHost(dir, { signer: () => s, enforce: true });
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
  it("serves the document only with a valid widget or doc ticket when enforcing", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const { host } = makeHost(dir, { signer: () => s, enforce: true });
    const pathname = `/overlay/widget/${WIDGET_ID}`;

    const refused = await host.serve(pathname);
    expect(refused.status).toBe(401);

    const widgetTicket = s.mintWidgetTicket(WIDGET_ID, "client");
    const granted = await host.serve(pathname, undefined, widgetTicket);
    expect(granted.status).toBe(200);

    const docTicket = s.mintDocTicket("layout");
    const viaDoc = await host.serve(pathname, undefined, docTicket);
    expect(viaDoc.status).toBe(200);

    // A widget ticket for a different instance does not authorize this document.
    const otherTicket = s.mintWidgetTicket(WIDGET_ID_B, "client");
    const wrong = await host.serve(pathname, undefined, otherTicket);
    expect(wrong.status).toBe(401);
  });

  it("bypasses the check while not enforcing", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const { host } = makeHost(dir, { signer: () => signer(), enforce: false });
    const granted = await host.serve(`/overlay/widget/${WIDGET_ID}`);
    expect(granted.status).toBe(200);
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

describe("SA-2 flag off", () => {
  it("dispatches a ticketless ready when not enforcing, as today", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const { host, sent } = makeHost(dir);
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }));
    expect(widgetDownEvents(sent, "widget-load").length).toBe(1);
    // No widget-tickets frame is minted while off.
    expect(sent.some((row) => row.event.type === "widget-tickets")).toBe(false);
  });
});

describe("SA-2 pre-mint on layout connect", () => {
  it("delivers widget-tickets at connect and loads a stamped package", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const s = signer();
    const bus = new ChatBus();
    const server = new OverlayServer(() => bus.messages, new Logger(null), { auth: { signer: () => s, enforce: true } });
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
