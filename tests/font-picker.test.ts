import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatOverlayView } from "../src/renderer/components/ChatOverlayView";
import { OverlayWidgetSettings } from "../src/renderer/components/OverlayWidgetSettings";
import { TtsView } from "../src/renderer/components/TtsView";
import { defaultChatOverlayFile } from "../src/shared/chat-overlay";
import type { ResolvedWidget } from "../src/shared/overlay-layout";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import type { TtsPanel } from "../src/shared/tts";

const face = { id: "a".repeat(32), family: "Test Face" };

describe("font picker", () => {
  it("lists the system font and an installed family on a label, the chat preset, and the speech card", () => {
    const label = renderToStaticMarkup(createElement(OverlayWidgetSettings, {
      widget: widget("builtin.label"),
      fonts: [face],
      onSettings: async () => undefined,
      onGoalReset: async () => undefined,
      onTimer: async () => undefined,
      onPickMedia: async () => null,
    }));
    const chat = renderToStaticMarkup(createElement(ChatOverlayView, {
      file: defaultChatOverlayFile(),
      messages: [],
      overlayUrl: "http://127.0.0.1:1/overlay/chat",
      onFile: () => undefined,
      fonts: [face],
    }));
    const speech = renderToStaticMarkup(createElement(TtsView, {
      fonts: [face],
      panel: speechPanel(),
    }));
    for (const html of [label, chat, speech]) {
      expect(html.indexOf(">System font</option>")).toBeGreaterThan(-1);
      expect(html.indexOf(">System font</option>")).toBeLessThan(html.indexOf(">Test Face</option>"));
      expect(html).toContain(`value="${face.id}"`);
      expect(html).toContain('aria-label="Font"');
      expect(html).not.toContain("Font family");
    }
    for (const type of ["builtin.goal", "builtin.event-list", "builtin.timer", "builtin.now-playing", "builtin.alerts"]) {
      const html = renderToStaticMarkup(createElement(OverlayWidgetSettings, {
        widget: widget(type),
        fonts: [face],
        onSettings: async () => undefined,
        onGoalReset: async () => undefined,
        onTimer: async () => undefined,
        onPickMedia: async () => null,
      }));
      expect(html).toContain(">Test Face</option>");
      expect(html).toContain('aria-label="Smooth edges"');
    }
  });
});

function widget(type: string): ResolvedWidget {
  return {
    id: "widget-1",
    type,
    name: "Widget",
    z: 1,
    locked: false,
    hidden: false,
    opacity: 1,
    transform: { x: 0, y: 0, width: 320, height: 180, rotation: 0 },
    settings: { fontId: "", smoothing: true, text: "Label" },
    packageId: null,
    placeholder: false,
    shared: false,
  };
}

function speechPanel(): TtsPanel {
  return {
    baseUrl: "http://127.0.0.1:17761",
    ok: true,
    error: "",
    state: null,
    shortcuts: { enabled: false, supported: true, detail: "" },
    mode: "builtin",
    builtin: DEFAULT_BUILTIN_TTS,
    speakers: [],
    library: { phase: "idle", received: 0, total: 0, message: "", installed: [] },
    catalog: [],
  };
}
