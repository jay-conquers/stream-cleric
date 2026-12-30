import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { layers } = vi.hoisted(() => ({ layers: [] as string[] }));

vi.mock("../src/main/redeems/combined-overlay", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/main/redeems/combined-overlay")>();
  return {
    ...actual,
    buildCombinedOverlay: (input: Parameters<typeof actual.buildCombinedOverlay>[0]) => {
      layers.push(input.layer);
      return actual.buildCombinedOverlay(input);
    },
  };
});

import { mintLegacyChatDocumentTicket } from "../src/main/overlay-documents";
import { buildOverlayDocumentPage } from "../src/main/overlay-page-builder";
import { buildCombinedOverlay } from "../src/main/redeems/combined-overlay";
import type { TicketSigner } from "../src/main/overlay-tickets";
import { testSigner } from "./helpers/overlay-auth";

const NOW = 1_700_000_000;
const CHAT_HTML = '<!doctype html><html><body><p id="chat">chat</p></body></html>';
const ALERTS_HTML = '<!doctype html><html><body><p id="alerts">alerts</p></body></html>';

const dirs: string[] = [];

function tmpdir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-f1-layer-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  layers.length = 0;
});

function legacy(layer: "both" | "chat", alertsHtml: string, signer: TicketSigner): string {
  return buildCombinedOverlay({
    alertsHtml,
    chatHtml: CHAT_HTML,
    layer,
    preset: "",
    chatDocTicket: mintLegacyChatDocumentTicket(signer, "", false),
  });
}

/**
 * The desktop `/overlay` call site resolves the logical page through
 * `logicalPage`: alerts unavailable plus no (or `both`/garbage) `layer`
 * parameter resolves `"chat"`. The restored builder ignores that resolved page
 * and derives its layer from the raw query parameter, so the page it hands the
 * legacy builder is the both-layer one.
 *
 * NOTE: with `alertsHtml: ""`, `buildCombinedOverlay` returns `chatHtml` for
 * every layer (its empty-alerts short-circuit), so the layer is not observable
 * in the returned string. This test records the layer the builder passes to
 * the legacy builder — the one input the extraction changed.
 */
function buildUnavailableAlertsPage(): string {
  const signer = testSigner(() => NOW);
  const both = legacy("both", "", signer);
  layers.length = 0;

  const input: Parameters<typeof buildOverlayDocumentPage>[0] & { page?: string } = {
    url: new URL("http://tenant.test/overlay"),
    bindings: { preset: "", ed: 0 },
    chatHtml: CHAT_HTML,
    alertsHtml: "",
    signer,
    dir: tmpdir(),
  };
  // What the pre-fix call site passed as the resolved logical page.
  input.page = "chat";

  const page = buildOverlayDocumentPage(input);
  expect(page).toBe(both);
  expect(layers).toEqual(["both"]);
  return page;
}

describe("F1 overlay document page layer derivation", () => {
  it("derives the layer from the raw query parameter when alerts are unavailable", () => {
    buildUnavailableAlertsPage();
  });

  it("keeps the both layer for the alerts-available control cell", () => {
    const signer = testSigner(() => NOW);
    const both = legacy("both", ALERTS_HTML, signer);
    const chat = legacy("chat", ALERTS_HTML, signer);
    layers.length = 0;

    const input: Parameters<typeof buildOverlayDocumentPage>[0] & { page?: string } = {
      url: new URL("http://tenant.test/overlay"),
      bindings: { preset: "", ed: 0 },
      chatHtml: CHAT_HTML,
      alertsHtml: ALERTS_HTML,
      signer,
      dir: tmpdir(),
    };
    // What the call site passes when alerts are available and no layer is named.
    input.page = "combined";

    const page = buildOverlayDocumentPage(input);
    expect(page).toBe(both);
    expect(page).not.toBe(chat);
    expect(page).toContain("/overlay/chat");
    expect(page).toContain("/ws/tts");
    expect(layers).toEqual(["both"]);
  });
});
