// @vitest-environment happy-dom
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { launchBrowser, prepareBrowserTest, skipBrowserTest } from "./helpers/browser";
import { loadTtsSettings, saveTtsSettings } from "../src/main/tts/settings-file";
import { buildTtsOverlayPage } from "../src/main/redeems/combined-overlay";
import { applyPageTickets } from "../src/main/overlay-documents";
import { SpeechCardSettings } from "../src/renderer/components/SpeechCardSettings";
import {
  applySpeechFrame,
  ttsBoxShadow,
  ttsCardBoxSize,
  ttsFillBackground,
  ttsMotionTransition,
  ttsOutline,
  ttsTextShadow,
} from "../src/shared/tts-card-style";
import { DEFAULT_BUILTIN_TTS, normalizeBuiltinTts, ttsCardLayout, type BuiltinTtsSettings } from "../src/shared/tts-builtin";

describe("speech card style defaults", () => {
  it("keeps an older tts.json on the plain line and writes only the fields that changed", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-tts-style-"));
    const file = path.join(dir, "tts.json");
    fs.writeFileSync(file, `${JSON.stringify({
      piperBin: "/opt/piper/piper",
      modelPath: "/voices/a.onnx",
      cardFontId: "b".repeat(32),
      cardImagePath: "/tmp/card.png",
      cardPlate: false,
      cardBadge: false,
      cardProgress: false,
      cardMotion: false,
    })}\n`);
    const older = loadTtsSettings(file);
    expect(older.piperBin).toBe("/opt/piper/piper");
    expect(older.modelPath).toBe("/voices/a.onnx");
    expect(older.cardFontId).toBe("b".repeat(32));
    expect(older.cardImagePath).toBe("/tmp/card.png");
    expect(older.cardPlateOpacity).toBe(1);
    expect(older.cardPlateRadius).toBe(8);
    expect(older.cardWidthMode).toBe("fixed");
    expect(older.cardOutline).toBe(false);
    expect(older.cardOutlineColor).toBe("#000000");
    expect(older.cardOutlineWidth).toBe(2);
    expect(older.cardInset).toBe(false);
    expect(older.cardInsetColor).toBe("#ffffff");
    expect(older.cardInsetWidth).toBe(2);
    expect(older.cardShadow).toBe("soft");
    expect(older.cardShadowColor).toBe("#000000");
    expect(older.cardShadowOffset).toBe(4);
    expect(older.cardBadgeSize).toBe(12);
    expect(older.cardBadgeColor).toBe("#111111");
    expect(older.cardLineHeight).toBe(1.25);
    expect(older.cardMotionStyle).toBe("smooth");
    expect(ttsCardLayout(older, false).legacy).toBe(true);
    const plain = { cardPlate: false, cardBadge: false, cardProgress: false, cardMotion: false };
    expect(ttsCardLayout(normalizeBuiltinTts({ ...plain, cardPlateRadius: 0, cardPlateOpacity: 0.2 }), false).legacy).toBe(true);
    expect(ttsCardLayout(normalizeBuiltinTts({ ...plain, cardLineHeight: 1.4 }), false).legacy).toBe(false);
    expect(ttsCardLayout(normalizeBuiltinTts({ ...plain, cardShadow: "none" }), false).legacy).toBe(false);
    expect(ttsCardLayout(normalizeBuiltinTts({ ...plain, cardWidthMode: "fit" }), false).legacy).toBe(false);
    expect(ttsCardLayout(normalizeBuiltinTts({ ...plain, cardOutline: true }), false).legacy).toBe(false);

    const tuned = normalizeBuiltinTts({
      ...older,
      cardPlateOpacity: 2,
      cardPlateRadius: 0,
      cardWidthMode: "fit",
      cardOutline: true,
      cardOutlineColor: "#111111",
      cardOutlineWidth: 3,
      cardInset: true,
      cardInsetColor: "#eeeeee",
      cardInsetWidth: 1,
      cardShadow: "hard",
      cardShadowColor: "#000000",
      cardShadowOffset: 4,
      cardBadgeSize: 9,
      cardBadgeColor: "#222222",
      cardLineHeight: 1.234,
      cardMotionStyle: "stepped",
    });
    expect(tuned.cardPlateOpacity).toBe(1);
    expect(tuned.cardPlateRadius).toBe(0);
    expect(tuned.cardBadgeSize).toBe(10);
    expect(tuned.cardLineHeight).toBe(1.23);
    expect(tuned.piperBin).toBe("/opt/piper/piper");
    await saveTtsSettings(file, { ...older, cardPlateRadius: 0, cardLineHeight: 1.6, cardShadow: "none" });
    const saved = JSON.parse(fs.readFileSync(file, "utf8")) as BuiltinTtsSettings;
    expect(saved.piperBin).toBe("/opt/piper/piper");
    expect(saved.modelPath).toBe("/voices/a.onnx");
    expect(saved.cardFontId).toBe("b".repeat(32));
    expect(saved.cardImagePath).toBe("/tmp/card.png");
    expect(saved.cardPlateRadius).toBe(0);
    expect(saved.cardLineHeight).toBe(1.6);
    expect(saved.cardShadow).toBe("none");
    expect(saved.cardPlateOpacity).toBe(1);
    expect(saved.cardMotionStyle).toBe("smooth");
    expect(loadTtsSettings(file).cardFontId).toBe("b".repeat(32));
    expect(normalizeBuiltinTts({ cardShadow: "drop", cardWidthMode: "shrink", cardMotionStyle: "pixel", cardPlateOpacity: "nope" })).toMatchObject({
      cardShadow: "soft",
      cardWidthMode: "fixed",
      cardMotionStyle: "smooth",
      cardPlateOpacity: 1,
    });
  });

  it("paints a solid rounded plate until a setting moves, then a sharp translucent card", () => {
    expect(ttsFillBackground("#1c1c1f", 1)).toBe("#1c1c1f");
    expect(ttsFillBackground("#1c1c1f", 0.4)).toBe("rgba(28, 28, 31, 0.4)");
    expect(ttsTextShadow("soft")).toBe("0 2px 6px #000");
    expect(ttsTextShadow("none")).toBe("none");
    expect(ttsOutline(false, 2, "#000000")).toBe("none");
    expect(ttsOutline(true, 3, "#000000")).toBe("3px solid #000000");
    expect(ttsBoxShadow({
      inset: false,
      insetWidth: 2,
      insetColor: "#ffffff",
      shadow: "soft",
      shadowOffset: 4,
      shadowColor: "#000000",
    })).toBe("none");
    expect(ttsBoxShadow({
      inset: true,
      insetWidth: 2,
      insetColor: "#ffffff",
      shadow: "hard",
      shadowOffset: 4,
      shadowColor: "#000000",
    })).toBe("inset 0 0 0 2px #ffffff, 4px 4px 0 #000000");
    expect(ttsMotionTransition("smooth")).toBe("opacity 0.25s ease, transform 0.25s ease");
    expect(ttsMotionTransition("stepped")).toBe("opacity 0.25s steps(4, end), transform 0.25s steps(4, end)");
    expect(ttsCardBoxSize({ image: false, widthMode: "fixed", widthPercent: 70, maxWidthPx: 560 })).toEqual({
      width: "70%",
      maxWidth: "560px",
    });
    expect(ttsCardBoxSize({ image: false, widthMode: "fit", widthPercent: 70, maxWidthPx: 560 })).toEqual({
      width: "fit-content",
      maxWidth: "min(70%, 560px)",
    });
    const card = document.createElement("div");
    applySpeechFrame(card);
    expect(card.style.width).toBe("100%");
    expect(card.style.height).toBe("100%");
    card.setAttribute("data-width-mode", "fit");
    applySpeechFrame(card);
    expect(card.style.width).toBe("fit-content");
    expect(card.style.maxWidth).toBe("100%");
    expect(card.style.height).toBe("auto");

    const layout = ttsCardLayout(normalizeBuiltinTts({
      cardPlateOpacity: 0.4,
      cardPlateRadius: 0,
      cardWidthMode: "fit",
      cardOutline: true,
      cardOutlineColor: "#000000",
      cardOutlineWidth: 3,
      cardInset: true,
      cardInsetColor: "#ffffff",
      cardInsetWidth: 2,
      cardShadow: "hard",
      cardShadowOffset: 4,
      cardShadowColor: "#000000",
      cardBadgeSize: 18,
      cardBadgeColor: "#abcdef",
      cardLineHeight: 1.5,
      cardMotionStyle: "stepped",
    }), false);
    expect(layout.legacy).toBe(false);
    expect(layout).toMatchObject({
      plateOpacity: 0.4,
      plateRadius: 0,
      widthMode: "fit",
      outline: true,
      outlineWidth: 3,
      inset: true,
      shadow: "hard",
      shadowOffset: 4,
      badgeSize: 18,
      badgeColor: "#abcdef",
      lineHeight: 1.5,
      motionStyle: "stepped",
    });
  });
});

describe("speech card controls", () => {
  it("shows the neutral controls and paints a custom sample", () => {
    const plain = renderToStaticMarkup(createElement(SpeechCardSettings, {
      saved: DEFAULT_BUILTIN_TTS,
      run: async (work) => { await work(); },
    }));
    const plainDeep = advanced(plain);
    expect(inputValue(plainDeep, "tts-fill-opacity")).toBe("100");
    expect(inputValue(plainDeep, "tts-plate-radius")).toBe("8");
    expect(inputValue(plainDeep, "tts-badge-size")).toBe("12");
    expect(inputValue(plainDeep, "tts-line-height")).toBe("1.25");
    expect(selectValue(plainDeep, "tts-shadow")).toBe("soft");
    expect(selectValue(plainDeep, "tts-motion-style")).toBe("smooth");
    expect(checked(plainDeep, "tts-width-fit")).toBe(false);
    expect(checked(plainDeep, "tts-outline")).toBe(false);
    expect(plainDeep).not.toContain("data-testid=\"tts-outline-width\"");
    expect(plainDeep).not.toContain("data-testid=\"tts-shadow-offset\"");
    expect(plain).toContain('data-testid="tts-preview-badge"');
    expect(plain).toContain("#111111");
    expect(plain).toContain('data-motion="smooth"');
    expect(plain).toContain("tts-preview-motion");
    expect(cardStyle(plain)).toMatch(/border-radius:\s*4px/);
    expect(cardStyle(plain)).toContain("#1c1c1f");
    expect(cardStyle(plain)).not.toContain("rgba(");
    expect(boxStyle(plain)).not.toContain("fit-content");
    expect(plain).not.toContain("maroon");
    expect(plain).not.toContain("cream");

    const custom = renderToStaticMarkup(createElement(SpeechCardSettings, {
      saved: {
        ...DEFAULT_BUILTIN_TTS,
        cardPlateOpacity: 0.4,
        cardPlateRadius: 0,
        cardWidthMode: "fit",
        cardOutline: true,
        cardOutlineColor: "#000000",
        cardOutlineWidth: 4,
        cardInset: true,
        cardInsetColor: "#ffffff",
        cardInsetWidth: 4,
        cardShadow: "hard",
        cardShadowColor: "#000000",
        cardShadowOffset: 8,
        cardBadgeSize: 20,
        cardBadgeColor: "#abcdef",
        cardLineHeight: 1.5,
        cardMotion: true,
        cardMotionStyle: "stepped",
      },
      run: async (work) => { await work(); },
    }));
    const customDeep = advanced(custom);
    expect(inputValue(customDeep, "tts-fill-opacity")).toBe("40");
    expect(inputValue(customDeep, "tts-plate-radius")).toBe("0");
    expect(inputValue(customDeep, "tts-badge-size")).toBe("20");
    expect(inputValue(customDeep, "tts-line-height")).toBe("1.5");
    expect(selectValue(customDeep, "tts-shadow")).toBe("hard");
    expect(selectValue(customDeep, "tts-motion-style")).toBe("stepped");
    expect(checked(customDeep, "tts-width-fit")).toBe(true);
    expect(customDeep).toContain("data-testid=\"tts-outline-width\"");
    expect(customDeep).toContain("data-testid=\"tts-shadow-offset\"");
    const style = cardStyle(custom);
    expect(boxStyle(custom)).toContain("fit-content");
    expect(style).toContain("rgba(28, 28, 31, 0.4)");
    expect(style).toMatch(/border-radius:\s*0(?:px)?(?:;|")/);
    expect(style).toMatch(/outline:\s*1px solid #000000/);
    expect(style).toContain("inset 0 0 0 1px #ffffff");
    expect(custom).toContain("#abcdef");
    expect(style).toMatch(/line-height:\s*1\.5/);
    expect(custom).toContain('data-motion="stepped"');
  });
});

describe("speech card advanced disclosure", () => {
  it("keeps the everyday fields on the surface and the styling behind a closed Advanced", () => {
    const html = renderToStaticMarkup(createElement(SpeechCardSettings, {
      saved: DEFAULT_BUILTIN_TTS,
      run: async (work) => { await work(); },
    }));
    const page = document.createElement("div");
    page.innerHTML = html;
    const deep = page.querySelector<HTMLDetailsElement>('[data-testid="tts-card-advanced"]');
    expect(deep, "tts-card-advanced").not.toBeNull();
    expect(deep?.tagName).toBe("DETAILS");
    expect(deep?.className).toContain("more-disclosure");
    expect(deep?.open).toBe(false);
    expect(deep?.hasAttribute("open")).toBe(false);
    expect(deep?.querySelector("summary")?.textContent).toBe("Advanced");

    const surface = ["Show the card", "Text size", "Text color", "Horizontal", "From top", "Width"];
    for (const text of surface) {
      const field = labelField(page, text);
      expect(field, text).not.toBeNull();
      expect(field?.closest("details"), text).toBeNull();
    }
    expect(page.querySelector('[data-testid="tts-card-x"]')?.closest("details")).toBeNull();
    expect(page.querySelector('[data-testid="tts-card-y"]')?.closest("details")).toBeNull();

    for (const text of ["Card image", "Colored plate", "Shadow", "Platform badge"]) {
      const field = labelField(deep!, text);
      expect(field, text).not.toBeNull();
      expect(field?.closest("details"), text).toBe(deep);
    }
    for (const testId of ["tts-fill-opacity", "tts-shadow", "tts-badge-size"]) {
      const field = page.querySelector(`[data-testid="${testId}"]`);
      expect(field, testId).not.toBeNull();
      expect(field?.closest("details"), testId).toBe(deep);
    }

    // Nothing but the six everyday controls sits outside the disclosure.
    const outside = [...page.querySelectorAll("input, select")].filter((node) => !deep?.contains(node));
    for (const control of outside) {
      const label = control.closest("label")?.textContent?.trim() ?? "";
      expect(surface.some((text) => label.startsWith(text)), label).toBe(true);
    }
  });
});

describe("overlay speech card", () => {
  const timers: ReturnType<typeof setInterval>[] = [];
  const realInterval = globalThis.setInterval;

  afterEach(() => {
    for (const id of timers) clearInterval(id);
    timers.length = 0;
    globalThis.setInterval = realInterval;
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
    window.__layoutSpeechFrame = false;
    window.__layoutSpeechHidden = false;
  });

  it("paints the saved card on the overlay page", async () => {
    const socket = bootOverlay(timers, realInterval);
    const card = document.getElementById("tts-card");
    if (!card) throw new Error("speech card did not mount");
    socket.receive({ type: "tts-card", ...ttsCardLayout(DEFAULT_BUILTIN_TTS, false) });
    const message = document.getElementById("tts-card-message");
    const badge = document.getElementById("tts-card-badge");
    if (!message || !badge) throw new Error("speech card text did not mount");

    expect(card.style.width).toBe("70%");
    expect(card.style.maxWidth).toBe("560px");
    expect(card.style.backgroundColor || card.style.background).toMatch(/#1c1c1f|rgb\(28,\s*28,\s*31\)/);
    expect(card.style.borderRadius).toBe("8px");
    expect(card.style.lineHeight).toBe("1.25");
    expect(card.style.textShadow.replace(/\s+/g, " ")).toMatch(/0 2px 6px (#000|#000000|rgb\(0,\s*0,\s*0\))/);
    expect(card.style.outline === "" || card.style.outline === "none" || card.style.outlineStyle === "none").toBe(true);
    expect(card.style.boxShadow === "" || card.style.boxShadow === "none").toBe(true);
    expect(message.style.lineHeight).toBe("1.25");
    expect(badge.style.fontSize).toBe("12px");
    expect(badge.style.color).toMatch(/#111111|rgb\(17,\s*17,\s*17\)/);
    expect(card.getAttribute("data-width-mode")).toBe("fixed");

    const retro = normalizeBuiltinTts({
      cardPlateFill: "#1c1c1f",
      cardPlateOpacity: 0.4,
      cardPlateRadius: 0,
      cardWidthMode: "fit",
      cardOutline: true,
      cardOutlineColor: "#000000",
      cardOutlineWidth: 3,
      cardInset: true,
      cardInsetColor: "#ffffff",
      cardInsetWidth: 2,
      cardShadow: "hard",
      cardShadowColor: "#000000",
      cardShadowOffset: 4,
      cardBadgeSize: 18,
      cardBadgeColor: "#abcdef",
      cardLineHeight: 1.5,
      cardMotion: true,
      cardMotionStyle: "stepped",
    });
    socket.receive({
      type: "tts-show",
      id: "line-1",
      user: "Viewer",
      text: "Hi",
      platform: "test",
      audio: "clip.wav",
      volume: 1,
      card: ttsCardLayout(retro, false),
    });
    expect(card.style.width).toBe("fit-content");
    expect(card.style.maxWidth).toBe("min(70%, 560px)");
    expect(card.style.borderRadius).toBe("0px");
    expect(card.style.backgroundColor || card.style.background).toContain("0.4");
    expect(card.style.outline).toContain("3px");
    expect(card.style.outline).toMatch(/#000000|rgb\(0,\s*0,\s*0\)/);
    expect(card.style.boxShadow).toContain("4px 4px 0");
    expect(card.style.boxShadow).toContain("inset");
    expect(card.style.textShadow).toBe("none");
    expect(message.style.lineHeight).toBe("1.5");
    expect(message.textContent).toContain("Hi");
    expect(badge.textContent).toBe("TEST");
    expect(badge.style.fontSize).toBe("18px");
    expect(badge.style.color).toMatch(/#abcdef|rgb\(171,\s*205,\s*239\)/);
    expect(card.getAttribute("data-width-mode")).toBe("fit");
    await flushFrames();
    expect(card.style.transition).toContain("steps(4, end)");

    window.__layoutSpeechFrame = true;
    socket.receive({ type: "tts-card", ...ttsCardLayout(retro, false) });
    expect(card.style.width).toBe("fit-content");
    expect(card.style.maxWidth).toBe("100%");
    expect(card.style.height).toBe("auto");

    window.__layoutSpeechFrame = false;
    const plain = normalizeBuiltinTts({ cardPlate: false, cardBadge: false, cardProgress: false, cardMotion: false });
    socket.receive({ type: "tts-card", ...ttsCardLayout(plain, false) });
    expect(ttsCardLayout(plain, false).legacy).toBe(true);
    expect(card.style.textShadow.replace(/\s+/g, " ")).toMatch(/0 2px 6px (#000|#000000|rgb\(0,\s*0,\s*0\))/);
    expect(card.getAttribute("data-width-mode")).toBe("fixed");
  });
});

describe("overlay speech socket liveness", () => {
  const timers: ReturnType<typeof setInterval>[] = [];
  const realInterval = globalThis.setInterval;

  beforeEach(() => {
    TtsSocket.current = null;
    TtsSocket.all = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    TtsSocket.current = null;
    TtsSocket.all = [];
    document.body.innerHTML = "";
    window.__scSpeechHeld = null;
    window.__scClipBusy = false;
    window.__scStreamAlertBusy = false;
    window.__layoutSpeechFrame = false;
    window.__layoutSpeechHidden = false;
  });

  it("drops a silent speech socket and reconnects with backoff", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const first = bootOverlay(timers, realInterval, { wrapTimers: false });
    first.open();
    vi.advanceTimersByTime(12_000);
    expect(first.readyState).toBe(TtsSocket.CLOSED);
    expect(TtsSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(500);
    expect(TtsSocket.all).toHaveLength(2);
    expect(TtsSocket.all[1]).not.toBe(first);
  });

  it("keeps a speech socket alive when a pong resets the silence clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const socket = bootOverlay(timers, realInterval, { wrapTimers: false });
    socket.open();
    vi.advanceTimersByTime(5_000);
    expect(socket.sent.some((text) => (JSON.parse(text) as { type?: string }).type === "tts-ping")).toBe(true);
    vi.advanceTimersByTime(6_000);
    socket.receive({ type: "tts-pong" });
    vi.advanceTimersByTime(11_999);
    expect(socket.readyState).toBe(TtsSocket.OPEN);
    vi.advanceTimersByTime(1);
    expect(socket.readyState).toBe(TtsSocket.CLOSED);
  });

  it("schedules a reconnect when the speech socket closes", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const first = bootOverlay(timers, realInterval, { wrapTimers: false });
    first.open();
    first.fail();
    expect(TtsSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(500);
    expect(TtsSocket.all).toHaveLength(2);
  });

  it("drops a speech socket that never finishes connecting", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const first = bootOverlay(timers, realInterval, { wrapTimers: false });
    vi.advanceTimersByTime(8_000);
    expect(first.readyState).toBe(TtsSocket.CLOSED);
    expect(TtsSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(500);
    expect(TtsSocket.all).toHaveLength(2);
  });
});

function inputValue(html: string, testId: string): string {
  const tag = html.match(new RegExp(`<input\\b[^>]*data-testid="${testId}"[^>]*>`))?.[0];
  const value = tag ? /value="([^"]*)"/.exec(tag)?.[1] : undefined;
  if (value == null) throw new Error(`missing ${testId}`);
  return value;
}

function selectValue(html: string, testId: string): string {
  const start = html.indexOf(`data-testid="${testId}"`);
  if (start < 0) throw new Error(`missing ${testId}`);
  const slice = html.slice(Math.max(0, start - 80), start + 700);
  const selected = slice.match(/<option\b[^>]*value="([^"]*)"[^>]*\bselected\b/) ?? slice.match(/<option\b[^>]*\bselected\b[^>]*value="([^"]*)"/);
  if (selected?.[1]) return selected[1];
  const onSelect = slice.match(new RegExp(`data-testid="${testId}"[^>]*value="([^"]*)"`));
  if (onSelect?.[1]) return onSelect[1];
  throw new Error(`no value for ${testId}: ${slice.slice(0, 240)}`);
}

function checked(html: string, id: string): boolean {
  const tag = html.match(new RegExp(`<input\\b[^>]*id="${id}"[^>]*>`))?.[0];
  if (!tag) throw new Error(`missing ${id}`);
  return /\bchecked\b/.test(tag);
}

function cardStyle(html: string): string {
  const tag = html.match(/<div\b[^>]*data-testid="tts-preview-card"[^>]*>/)?.[0];
  if (!tag) throw new Error("missing preview card");
  return tag;
}

function boxStyle(html: string): string {
  const tag = html.match(/<div\b[^>]*data-testid="tts-preview-box"[^>]*>/)?.[0];
  if (!tag) throw new Error("missing preview box");
  return tag;
}

function advanced(html: string): string {
  const start = html.indexOf('data-testid="tts-card-advanced"');
  if (start < 0) throw new Error("missing tts-card-advanced");
  const end = html.indexOf("</details>", start);
  if (end < 0) throw new Error("unterminated tts-card-advanced");
  return html.slice(start, end);
}

function labelField(root: ParentNode, text: string): HTMLElement | null {
  const label = [...root.querySelectorAll("label")].find((node) => node.textContent?.trim().startsWith(text));
  return label ?? null;
}

class TtsSocket {
  static current: TtsSocket | null = null;
  static all: TtsSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  readyState = TtsSocket.CONNECTING;
  url: string;
  readonly sent: string[] = [];
  constructor(url: string) {
    this.url = url;
    TtsSocket.current = this;
    TtsSocket.all.push(this);
  }
  send(text?: string): void {
    if (typeof text === "string") this.sent.push(text);
  }
  close(): void {
    this.readyState = TtsSocket.CLOSED;
  }
  open(): void {
    this.readyState = TtsSocket.OPEN;
    this.onopen?.();
  }
  receive(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  fail(): void {
    this.readyState = TtsSocket.CLOSED;
    this.onclose?.();
  }
}

function bootOverlay(
  timers: ReturnType<typeof setInterval>[],
  realInterval: typeof setInterval,
  options?: { wrapTimers?: boolean },
): TtsSocket {
  vi.stubGlobal("WebSocket", TtsSocket);
  vi.stubGlobal("fetch", () => Promise.resolve({ json: () => Promise.resolve({ fonts: [] }) }));
  HTMLMediaElement.prototype.play = () => new Promise(() => undefined);
  if (options?.wrapTimers !== false) {
    globalThis.setInterval = ((handler: TimerHandler, timeout?: number) => {
      const id = realInterval(handler, timeout);
      timers.push(id as unknown as ReturnType<typeof setInterval>);
      return id;
    }) as typeof setInterval;
  }
  const html = applyPageTickets(buildTtsOverlayPage(""), {});
  const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? html;
  document.body.innerHTML = body.replace(/<script[\s\S]*<\/script>/i, "");
  const script = html.match(/<script>\n([\s\S]*?)\n<\/script>/)?.[1];
  if (!script) throw new Error("speech script missing");
  expect(script).toContain("opacity 0.25s");
  expect(script).toContain("steps(4, end)");
  new Function(script)();
  const socket = TtsSocket.current;
  if (!socket) throw new Error("speech socket missing");
  return socket;
}

const browserSearch = prepareBrowserTest();

describe("overlay speech card in a browser", () => {
  it.skipIf(skipBrowserTest(browserSearch))("shrinks a short line and keeps a long line at the plate max", async () => {
    const browser = await launchBrowser(browserSearch);
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 1920, height: 1080 });
      const retro = normalizeBuiltinTts({
        cardPlateOpacity: 0.4,
        cardPlateRadius: 0,
        cardWidthMode: "fit",
        cardOutline: true,
        cardOutlineColor: "#000000",
        cardOutlineWidth: 3,
        cardInset: true,
        cardInsetColor: "#ffffff",
        cardInsetWidth: 2,
        cardShadow: "hard",
        cardShadowColor: "#000000",
        cardShadowOffset: 4,
        cardBadgeSize: 18,
        cardBadgeColor: "#abcdef",
        cardLineHeight: 1.5,
        cardMotion: true,
        cardMotionStyle: "stepped",
      });
      const html = applyPageTickets(buildTtsOverlayPage(""), {}).replace(/<body[^>]*>/, (open) => `${open}<script>
        window.WebSocket = function Socket(url) { window.__tts = this; this.url = url; this.readyState = 1; this.onmessage = null; };
        window.WebSocket.prototype.send = function () {};
        window.WebSocket.prototype.close = function () {};
        HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
        Object.defineProperty(HTMLMediaElement.prototype, "src", { set() {}, get() { return ""; } });
      </script>`);
      await page.setContent(html, { waitUntil: "domcontentloaded" });
      const show = (text: string) => page.evaluate((payload) => {
        const socket = (window as unknown as { __tts?: { onmessage: ((event: { data: string }) => void) | null } }).__tts;
        if (!socket?.onmessage) throw new Error("speech socket missing");
        socket.onmessage({ data: JSON.stringify(payload) });
        return new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
      }, {
        type: "tts-show",
        id: "line",
        user: "Viewer",
        text,
        platform: "test",
        audio: "clip.wav",
        volume: 1,
        card: ttsCardLayout(retro, false),
      });
      const measure = () => page.evaluate(() => {
        const card = document.getElementById("tts-card");
        const badge = document.getElementById("tts-card-badge");
        const message = document.getElementById("tts-card-message");
        if (!card || !badge || !message) throw new Error("missing card");
        const style = getComputedStyle(card);
        const badgeStyle = getComputedStyle(badge);
        return {
          width: card.offsetWidth,
          radius: style.borderRadius,
          background: style.backgroundColor,
          outlineWidth: style.outlineWidth,
          shadow: style.boxShadow,
          lineHeight: style.lineHeight,
          badgeSize: badgeStyle.fontSize,
          badgeColor: badgeStyle.color,
          transition: style.transition,
          text: message.textContent ?? "",
        };
      });
      await show("Hi");
      const short = await measure();
      await show(`${"alpha ".repeat(40)}end`);
      const long = await measure();
      expect(short.width).toBeLessThan(480);
      expect(long.width).toBeGreaterThan(520);
      expect(long.width).toBeLessThanOrEqual(560);
      expect(short.radius).toBe("0px");
      expect(short.background).toContain("0.4");
      expect(short.outlineWidth).toBe("3px");
      expect(short.shadow).toContain("4px 4px 0px");
      expect(short.lineHeight).toBe("63px");
      expect(short.badgeSize).toBe("18px");
      expect(short.badgeColor).toBe("rgb(171, 205, 239)");
      expect(short.transition).toContain("steps(4)");
      expect(short.text).toContain("Hi");
    } finally {
      await browser.close();
    }
  });
});

function flushFrames(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
}
