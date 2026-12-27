import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WidgetHost, FRAME_RATE_BUDGET } from "../src/main/widget-host";
import { saveOverlayLayout } from "../src/main/overlay-layout";
import { defaultConfigGuard } from "../src/shared/config-guard";
import { testAuth } from "./helpers/overlay-auth";

const WIDGET_ID = "00000000-0000-4000-8000-0000000000aa";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpdir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-frame-rate-"));
  dirs.push(dir);
  return dir;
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

function layoutFile(widgetId: string): unknown {
  return {
    version: 1,
    layouts: [{
      id: "main",
      name: "Main",
      width: 1920,
      height: 1080,
      widgets: [{
        id: widgetId,
        type: "example.goal-bar",
        name: "Goal bar",
        packageId: "example.goal-bar",
        settings: { packageVersion: "1.2.0" },
        transform: { x: 0, y: 0, width: 320, height: 180, rotation: 0 },
      }],
    }],
  };
}

interface Sent {
  event: Record<string, unknown>;
}

/** A host whose `client` callback counts every locate()/packageInstances() call. */
function makeHost(dir: string): { host: WidgetHost; sent: Sent[]; clientCalls: () => number } {
  let clientCalls = 0;
  const sent: Sent[] = [];
  const host = new WidgetHost({
    dir,
    guard: defaultConfigGuard,
    send: (_clientId, event) => sent.push({ event: event as Record<string, unknown> }),
    client: () => {
      clientCalls += 1;
      return { editor: false, layoutId: "" };
    },
    recents: () => [],
    lines: () => [],
    live: () => ({}),
    auth: testAuth(),
  });
  return { host, sent, clientCalls: () => clientCalls };
}

function widgetUp(id: string, message: unknown, ticket: string): string {
  return JSON.stringify({ type: "widget-up", id, message, ticket, inst: id });
}

describe("widget frame rate gate (#806)", () => {
  it("bounds locate work to the frame budget when flooded past it", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const { host, sent, clientCalls } = makeHost(dir);

    host.mintTicketsFor("client");
    const frame = sent.find((row) => row.event.type === "widget-tickets");
    const ticket = ((frame?.event.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";
    expect(ticket).not.toBe("");
    const baseline = clientCalls();

    for (let i = 0; i < FRAME_RATE_BUDGET * 5; i += 1) {
      host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, ticket));
    }

    // Only the in-budget frames reached locate(); the rest were dropped at the
    // gate, before verifyStamp/locate/dispatch.
    expect(clientCalls() - baseline).toBe(FRAME_RATE_BUDGET);
  });

  it("leaves a normal ready → command flow for a legitimate widget unaffected", async () => {
    const dir = tmpdir();
    writePackage(dir);
    await saveOverlayLayout(dir, layoutFile(WIDGET_ID));
    const { host, sent } = makeHost(dir);

    host.mintTicketsFor("client");
    const frame = sent.find((row) => row.event.type === "widget-tickets");
    const ticket = ((frame?.event.tickets ?? []) as { ticket: string }[])[0]?.ticket ?? "";
    host.handleText("client", widgetUp(WIDGET_ID, { v: 1, type: "ready" }, ticket));
    const loads = sent.filter((row) => row.event.type === "widget-down" && (row.event.message as { type?: string })?.type === "widget-load");
    expect(loads.length).toBe(1);
  });
});
