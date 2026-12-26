import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatOverlayView } from "../src/renderer/components/ChatOverlayView";
import { OverlayWidgetSettings } from "../src/renderer/components/OverlayWidgetSettings";
import { PollsView } from "../src/renderer/components/PollsView";
import { TtsView } from "../src/renderer/components/TtsView";
import { defaultChatOverlayFile } from "../src/shared/chat-overlay";
import type { ResolvedWidget } from "../src/shared/overlay-layout";
import { DEFAULT_BUILTIN_TTS } from "../src/shared/tts-builtin";
import type { TtsPanel } from "../src/shared/tts";

describe("overlay home", () => {
  it("splits Overlay into Layout, Chat look, and Audio", () => {
    const html = renderToStaticMarkup(createElement(ChatOverlayView, {
      file: defaultChatOverlayFile(),
      messages: [],
      overlayUrl: "http://127.0.0.1:4777/overlay/chat",
      onFile: () => undefined,
    }));
    expect(html).toContain('data-testid="overlay-nav"');
    expect(html).toContain('data-testid="overlay-tab-layout"');
    expect(html).toContain('data-testid="overlay-tab-look"');
    expect(html).toContain('data-testid="overlay-tab-audio"');
    expect(html).toContain(">Layout<");
    expect(html).toContain(">Chat look<");
    expect(html).toContain(">Audio<");
    const layout = pane(html, "layout");
    const look = pane(html, "look");
    const audio = pane(html, "audio");
    expect(layout).toContain("Other addresses");
    expect(layout).toContain('data-testid="overlay-port"');
    expect(layout).toContain("Overlay port");
    expect(layout).toContain('value="4777"');
    expect(layout).toContain("Move things around");
    expect(look).toContain("Preset");
    expect(look).toContain('id="overlay-hide-own"');
    expect(audio).toContain('data-testid="volume-mixer"');
    expect(audio).toContain("Chat beep");
    expect(audio).toContain('data-testid="mixer-speech"');
    expect(audio).toContain("Sound timers");
    expect(audio).not.toContain("Background sounds");
    expect(layout.indexOf('data-testid="overlay-tab-')).toBe(-1);
  });

  it("puts card, graph, shoutout placement, and the alerts link on the widget inspectors", () => {
    const speech = inspector("builtin.speech", { speech: DEFAULT_BUILTIN_TTS });
    expect(speech).toContain('data-testid="tts-card-settings"');
    expect(speech).toContain("Text card");
    expect(speech).toContain('data-testid="tts-card-x"');
    expect(speech).not.toContain('data-testid="tts-overlay-volume"');

    const poll = inspector("builtin.poll");
    expect(poll).toContain('data-testid="poll-graph-style"');
    expect(poll).toContain('data-testid="poll-style-horizontal"');
    expect(poll).toContain("Vertical bars");
    expect(poll).toContain("Pie chart");
    expect(poll).not.toContain("chosen on the Polls tab");

    const shoutout = inspector("builtin.shoutout");
    expect(shoutout).toContain('data-testid="shoutout-placement"');
    expect(shoutout).toContain('data-testid="shoutout-place-default"');
    expect(shoutout).toContain('data-testid="shoutout-x"');

    const alerts = inspector("builtin.alerts");
    expect(alerts).toContain('data-testid="alerts-edit-link"');
    expect(alerts).toContain("Edit text &amp; sounds");
  });

  it("keeps Speech as live controls and puts !tts audience in its own section", () => {
    const html = renderToStaticMarkup(createElement(TtsView, { panel: speechPanel() }));
    expect(html).not.toContain('data-testid="tts-card-settings"');
    expect(html).not.toContain('data-testid="tts-overlay-volume"');
    expect(html).toContain('data-testid="tts-open-card"');
    expect(html).toContain("Open the Speech widget");
    expect(html).toContain(">On the overlay<");
    expect(html).not.toContain(">On stream<");
    expect(html).toContain('class="stacked-field pronunciations"');
    expect(html).not.toContain("Lines you already saved were copied there.");
    expect(html).toContain('data-testid="tts-open-audio"');
    expect(html).toContain("Open Overlay → Audio");
    expect(html).not.toContain(">Thank-yous<");
    expect(html).toContain("Events → Alerts");
    const audience = html.indexOf('data-testid="tts-audience"');
    expect(audience).toBeGreaterThan(-1);
    expect(html.slice(audience)).toContain("Who can use !tts");
    expect(html.slice(audience)).toContain('data-testid="tts-command-audience"');
    expect(html.slice(audience)).toContain(">Twitch<");
    expect(html.slice(audience)).toContain(">YouTube<");
    expect(html.slice(audience)).toContain(">Kick<");
    const audienceSection = html.slice(audience);
    expect(audienceSection).toContain('data-testid="tts-cooldown"');
    expect(audienceSection).toContain('data-testid="tts-user-cooldown"');
    expect(audienceSection).toMatch(/data-testid="tts-cooldown"[^>]*value="4"/);
    expect(audienceSection).toMatch(/data-testid="tts-user-cooldown"[^>]*value="25"/);
    expect(audienceSection).toContain("These pauses apply to every spoken line, not only !tts. 0 turns the matching pause off.");
  });

  it("keeps the poll graph switch on Polls and links the look to Overlay", () => {
    const html = renderToStaticMarkup(createElement(PollsView, {
      screen: null,
      onStart: async () => undefined,
      onEnd: async () => undefined,
      onCancel: async () => undefined,
      onAnnounce: async () => undefined,
      onShowGraph: async () => undefined,
      onRerun: async () => undefined,
    }));
    expect(html).toContain("Show real-time graph");
    expect(html).toContain('data-testid="poll-graph-link"');
    expect(html).not.toContain('data-testid="poll-style-pie"');
  });
});

function pane(html: string, id: string): string {
  const marker = `data-testid="overlay-pane-${id}"`;
  const start = html.indexOf(marker);
  expect(start, id).toBeGreaterThanOrEqual(0);
  const rest = html.slice(start);
  const next = rest.indexOf('data-testid="overlay-pane-', marker.length);
  return next === -1 ? rest : rest.slice(0, next);
}

function inspector(type: string, extra: { speech?: typeof DEFAULT_BUILTIN_TTS } = {}): string {
  return renderToStaticMarkup(createElement(OverlayWidgetSettings, {
    widget: widget(type),
    onSettings: async () => undefined,
    onGoalReset: async () => undefined,
    onTimer: async () => undefined,
    onPickMedia: async () => null,
    speech: extra.speech,
    onSpeech: async (work) => {
      await work();
    },
    onOpenAlerts: () => undefined,
  }));
}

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
    settings: {},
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
    builtin: { ...DEFAULT_BUILTIN_TTS, cooldownMs: 4_000, userCooldownMs: 25_000 },
    speakers: [],
    library: { phase: "idle", received: 0, total: 0, message: "", installed: [] },
    catalog: [],
    characters: { folder: "", runtime: { phase: "idle", message: "", device: "", sizeMb: 0 }, voices: [], lastNote: "" },
  };
}
