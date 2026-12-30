import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** Window-to-app channels, in the order each area registers them. */
const GROUPS: Record<string, readonly string[]> = {
  desk: [
    "app:snapshot",
    "app:update-settings",
    "app:flush-settings",
    "app:update-screen",
    "app:update-check",
    "app:update-download",
    "app:update-restart",
    "app:update-auto",
    "app:open-external",
    "app:open-chat-link",
    "app:always-on-top",
    "app:pick-media",
  ],
  diagnostics: [
    "app:diagnostics-export",
  ],
  accounts: [
    "app:login",
    "app:allow-optional-count",
    "app:cancel-login",
    "app:logout",
    "app:youtube-desk",
    "app:youtube-connect",
    "app:youtube-cancel",
    "app:youtube-logout",
    "app:youtube-allow-uploads",
    "app:kick-desk",
    "app:kick-connect",
    "app:kick-cancel",
    "app:kick-logout",
    "app:kick-client",
    "app:kick-relay",
    "app:rumble-desk",
    "app:rumble-api",
    "app:rumble-clear",
  ],
  chat: [
    "app:send-chat",
    "app:moderate",
    "app:pin-twitch-message",
    "app:unpin-twitch-message",
    "app:refresh-twitch-pin",
    "app:refresh-unban-requests",
    "app:resolve-unban-request",
    "app:refresh-chat-settings",
    "app:update-chat-settings",
    "app:set-shield-mode",
    "app:refresh-blocked-terms",
    "app:add-blocked-term",
    "app:remove-blocked-term",
    "app:mentions",
    "app:chat-overlay-save",
    "app:chat-overlay-create",
    "app:chat-overlay-delete",
    "app:chat-sound-pick",
    "app:chat-sound-read",
  ],
  stream: [
    "app:search-categories",
    "app:update-stream",
    "app:update-streams",
    "app:kick-stream",
  ],
  "event-alerts": [
    "app:event-alerts",
    "app:alert-overlay",
    "app:event-alerts-save",
    "app:event-alerts-test",
  ],
  "action-rules": [
    "app:actions-state",
    "app:actions-enabled",
    "app:actions-save",
    "app:actions-panic",
    "app:actions-test",
    "app:actions-skip",
    "app:actions-clear",
  ],
  redeems: [
    "app:redeems-refresh",
    "app:redeems-save",
    "app:redeems-create",
    "app:redeems-delete",
    "app:redeems-restore",
    "app:redeems-update",
    "app:import-twitch",
    "app:import-preview",
    "app:import-account",
    "app:import-apply",
    "app:redeems-test",
    "app:redeems-skip",
    "app:redeems-clear",
  ],
  sounds: [
    "app:sound-timers-state",
    "app:sound-timers-save",
    "app:sound-timers-delete",
    "app:sound-timers-audio",
    "app:alert-volume",
    "app:shoutout-clips",
    "app:shoutout-clips-save",
    "app:shoutout-clips-test",
    "app:shoutout-volume",
    "app:sound-timers-test",
  ],
  overlay: [
    "app:overlay-layout-state",
    "app:overlay-layout-adopt",
    "app:overlay-layout-screen",
    "app:overlay-layout-commit",
    "app:overlay-layout-preview",
    "app:overlay-layout-settle",
    "app:overlay-layout-presence",
    "app:overlay-layout-stack",
    "app:overlay-layout-canvas",
    "app:overlay-layout-duplicate",
    "app:overlay-layout-add",
    "app:overlay-layout-remove",
    "app:overlay-layout-restore",
    "app:overlay-layout-settings",
    "app:overlay-layout-goal-reset",
    "app:overlay-layout-timer",
    "app:overlay-layout-preview-test",
    "app:overlay-preview-audio",
    "app:overlay-widget-button",
    "app:overlay-widget-logs",
    "app:fonts",
    "app:font-install",
    "app:overlay-layout-media",
    "app:overlay-package-file",
    "app:overlay-package-folder",
    "app:overlay-package-url",
    "app:overlay-registry-check",
    "app:overlay-registry-review",
    "app:overlay-package-accept",
    "app:overlay-package-cancel",
    "app:overlay-package-add",
    "app:overlay-package-export-widget",
    "app:overlay-package-export-fonts",
    "app:overlay-package-export-layout",
    "app:overlay-layout-show",
    "app:overlay-layout-copy",
    "app:overlay-keyed-urls",
    "app:overlay-auth-rotate",
    "app:overlay-layout-scenes",
    "app:overlay-layout-primary",
    "app:overlay-layout-everywhere",
    "app:obs-connection",
    "app:obs-connection-save",
  ],
  speech: [
    "app:tts-card-image",
    "app:tts-state",
    "app:tts-command",
    "app:tts-inject",
    "app:tts-library",
    "app:tts-settings",
  ],
  "character-voice": [
    "app:character-voice",
  ],
  bot: [
    "app:bot-state",
    "app:bot-login",
    "app:bot-logout",
    "app:bot-command",
    "app:bot-command-delete",
    "app:bot-timer",
    "app:bot-timer-delete",
    "app:bot-filters",
    "app:bot-regulars",
    "app:blocked-words",
    "app:blocked-words-save",
    "app:bot-extras",
    "app:bot-hook",
    "app:bot-hook-delete",
    "app:bot-hook-test",
    "app:bot-link",
    "app:bot-link-save",
    "app:bot-export",
    "app:bot-export-canonical",
    "app:bot-youtube-login",
    "app:bot-youtube-logout",
    "app:bot-youtube-cancel",
    "app:bot-accounts",
    "app:bot-google-client",
  ],
  mcp: [
    "app:mcp-state",
    "app:mcp-client-info",
    "app:mcp-enabled",
    "app:mcp-generate",
    "app:mcp-revoke",
    "app:mcp-grants",
    "app:mcp-opt-out",
    "app:mcp-expiry",
    "app:mcp-allow",
    "app:mcp-audit",
    "app:mcp-audit-clear",
    "app:mcp-audit-export",
  ],
  ask: [
    "app:ask-screen",
    "app:ask-create",
    "app:ask-save",
    "app:ask-delete",
    "app:ask-key",
    "app:ask-hook",
    "app:ask-test",
    "app:ask-memory",
    "app:ask-import-preview",
    "app:ask-import-accept",
    "app:ask-import-discard",
    "app:ask-pick",
  ],
  polls: [
    "app:polls-state",
    "app:polls-start",
    "app:polls-end",
    "app:polls-cancel",
    "app:polls-announce",
    "app:polls-show-graph",
    "app:polls-graph-style",
    "app:polls-rerun",
  ],
  highlights: [
    "app:highlights-sources",
    "app:highlights-source-durations",
    "app:highlights-sessions",
    "app:highlights-pick-folder",
    "app:highlights-start",
    "app:highlights-start-session",
    "app:highlights-start-compilation",
    "app:highlights-assemble",
    "app:highlights-pool-material",
    "app:highlights-pool-state",
    "app:highlights-pool-save",
    "app:highlights-pool-remove-run",
    "app:highlights-pool-delete-entry",
    "app:highlights-pool-create-collection",
    "app:highlights-pool-rename-collection",
    "app:highlights-pool-delete-collection",
    "app:highlights-pool-set-entry-collections",
    "app:highlights-pool-make-self-contained",
    "app:highlights-order-by-stream-date",
    "app:highlights-review-target",
    "app:highlights-transcription-state",
    "app:highlights-transcription-progress",
    "app:highlights-transcription-setup",
    "app:highlights-transcription-token",
    "app:highlights-list",
    "app:highlights-get",
    "app:highlights-cancel",
    "app:highlights-retry",
    "app:highlights-run-script-picker",
    "app:highlights-discard",
    "app:highlights-candidates",
    "app:highlights-selection-get",
    "app:highlights-selection-set",
    "app:highlights-connections",
    "app:highlights-models",
    "app:highlights-proposal",
    "app:highlights-propose-selection",
    "app:highlights-draft-titles",
    "app:highlights-review",
    "app:highlights-review-start",
    "app:highlights-review-approve",
    "app:highlights-review-reject",
    "app:highlights-review-render",
    "app:highlights-media-read",
    "app:highlights-thumbnail-generate",
    "app:highlights-thumbnail-preview",
    "app:highlights-thumbnail-choose",
    "app:highlights-thumbnail-choose-vod",
    "app:highlights-export",
    "app:highlights-publish",
    "app:highlights-reveal",
  ],
  cantrip: [
    "app:cantrip-status",
    "app:cantrip-begin-connect",
    "app:cantrip-cancel-connect",
    "app:cantrip-disconnect",
    "app:cantrip-dismiss-notice",
    "app:cantrip-prepare-hosted",
    "app:cantrip-confirm-hosted",
    "app:cantrip-abandon-hosted",
    "app:cantrip-convert-preview",
    "app:cantrip-convert-hosted",
    "app:cantrip-pool-keep",
    "app:cantrip-pool-sync",
  ],
};

const WINDOW_CHANNELS = [
  "app:resolved-theme",
    "app:mcp-confirm-read",
    "app:mcp-confirm-answer",
    "app:close-answer",
  ];

function channelsIn(file: string): string[] {
  const text = readFileSync(file, "utf8");
  return [...text.matchAll(/^ {2}(?:ipc\.(?:handle|on)|on)\("([^"]+)"/gm)].map((match) => match[1]);
}

describe("window ipc", () => {
  it("keeps each channel in its area, once", () => {
    const files = readdirSync("src/main/ipc").filter((name) => name.endsWith(".ts"));
    const seen = new Map<string, string>();
    for (const name of files) {
      const area = name.slice(0, -3);
      if (area === "guard" || area === "types" || area === "register") {
        expect(channelsIn(path.join("src/main/ipc", name)), name).toEqual([]);
        continue;
      }
      const found = channelsIn(path.join("src/main/ipc", name));
      expect(found, area).toEqual(GROUPS[area]);
      for (const channel of found) {
        expect(seen.has(channel), channel).toBe(false);
        seen.set(channel, area);
      }
    }
    expect([...seen.keys()].sort()).toEqual(Object.values(GROUPS).flat().sort());
    expect(seen.size).toBe(257);
  });

  it("leaves the window file with the theme read and the confirm dialog", () => {
    const text = readFileSync("src/main/index.ts", "utf8");
    const found = [...text.matchAll(/ipcMain\.(?:handle|on)\("([^"]+)"/g)].map((match) => match[1]);
    expect(found).toEqual(WINDOW_CHANNELS);
    expect(text).toContain("registerWindowIpc({ ipc: ipcMain, dialog, shell, runtime, requireUpdates })");
  });

  it("does not import Electron from a channel module", () => {
    for (const name of readdirSync("src/main/ipc")) {
      if (!name.endsWith(".ts")) continue;
      const text = readFileSync(path.join("src/main/ipc", name), "utf8");
      expect(text, name).not.toMatch(/^(import|export)(?!\s+type\b)[^;]*?from "electron"/m);
    }
  });

  it("redacts errors from the shared handler wrapper", () => {
    const text = readFileSync("src/main/ipc/guard.ts", "utf8");
    expect(text).toContain("ipc.handle(channel, (event, ...args) =>");
    expect(text).toContain("if (!isDeskSender(event)) throw new Error(NOT_DESK_MESSAGE);");
    expect(text).toContain("throw new Error(redactError(err));");
  });

  it("kicks off the highlights startup reconcile before any highlights handler can start a run", () => {
    const text = readFileSync("src/main/ipc/highlights.ts", "utf8");
    const reconcile = text.indexOf("service.reconcileAtStartup()");
    // The reconcile is awaited through a readiness gate every handler checks
    // (#862), so no handler can start a run before it settles.
    const gate = text.indexOf("startupReady.then(");
    const firstHandler = text.indexOf('on("app:highlights-sources"');
    expect(reconcile).toBeGreaterThan(-1);
    expect(gate).toBeGreaterThan(reconcile);
    expect(firstHandler).toBeGreaterThan(gate);
  });
});
