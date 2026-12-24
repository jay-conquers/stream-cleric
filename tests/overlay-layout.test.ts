import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OverlayLayouts, activeLayoutCanvas, overlayLayoutPath, readOverlayLayout, saveOverlayLayout } from "../src/main/overlay-layout";
import { normalizeChatOverlayFile } from "../src/shared/chat-overlay";
import { normalizeBuiltinTts } from "../src/shared/tts-builtin";
import { ConfigGuard } from "../src/shared/config-guard";
import {
  MAX_CANVAS,
  MIN_CANVAS,
  canvasSizeProblem,
  layoutIdForScene,
  layoutMessage,
  normalizeOverlayLayout,
  positionSharedWidget,
  resolveLayout,
  sceneLayoutMessage,
  setLayoutPrimary,
  useSharedPositionOnEveryLayout,
  type OverlayLayoutFile,
  type WidgetTransform,
} from "../src/shared/overlay-layout";
import { tempDir } from "./helpers/tmp";

const CHAT = "6f1c0b3e-7a0d-4e1a-9c2b-1d5e8a0b7c11";
const ALERTS = "6f1c0b3e-7a0d-4e1a-9c2b-1d5e8a0b7c22";
const SPEECH = "6f1c0b3e-7a0d-4e1a-9c2b-1d5e8a0b7c33";
const LIVE = "b6c1e2a0-0000-4000-8000-000000000001";
const BRB = "b6c1e2a0-0000-4000-8000-000000000002";

function widgetId(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

function ready(value: unknown): OverlayLayoutFile {
  const result = normalizeOverlayLayout(value);
  expect(result.ok, result.ok ? "" : result.message).toBe(true);
  if (!result.ok) throw new Error(result.message);
  return result.file;
}

function passwordKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((item) => passwordKey(item));
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, item]) => key === "password" || passwordKey(item));
}

describe("overlay layout normalizer", () => {
  it("keeps the documented layout, treats an empty widget list as a blank canvas, and refuses anything that is not version 1", () => {
    const documented = ready({
      version: 1,
      activeId: "main",
      layouts: [
        {
          id: "main",
          name: "Main",
          width: 1920,
          height: 1080,
          grid: 8,
          snap: true,
          guides: true,
          widgets: [
            {
              id: CHAT,
              type: "builtin.chat",
              name: "Chat",
              z: 1,
              locked: false,
              hidden: false,
              opacity: 1,
              transform: { x: 1632, y: 0, width: 288, height: 1080, rotation: 0 },
              settings: { presetId: "default" },
              packageId: null,
            },
          ],
        },
      ],
    });
    expect(documented.layouts[0]?.widgets[0]?.transform).toEqual({ x: 1632, y: 0, width: 288, height: 1080, rotation: 0 });
    expect(documented.layouts[0]?.widgets[0]?.settings).toEqual({ presetId: "default" });
    expect(documented.sharedWidgets).toEqual([]);
    expect(documented.layouts[0]?.primaryPlatform).toBe("twitch");
    expect(documented.scenes).toEqual({ defaultLayoutId: "main", transition: "cut", fadeMs: 200, map: [] });
    const youtube = setLayoutPrimary(documented, "main", "youtube");
    expect(youtube.layouts[0]?.primaryPlatform).toBe("youtube");
    expect(resolveLayout(youtube, "main")?.primaryPlatform).toBe("youtube");
    const junk = ready({ version: 1, layouts: [{ id: "main", name: "Main", widgets: [], primaryPlatform: "mixer" }] });
    expect(junk.layouts[0]?.primaryPlatform).toBe("twitch");
    expect(normalizeOverlayLayout(documented)).toEqual({ ok: true, file: documented });

    const blank = ready({ version: 1, layouts: [{ id: "main", name: "Main", widgets: [] }] });
    expect(blank.layouts[0]?.widgets).toEqual([]);
    expect(blank.activeId).toBe("main");

    const adopted = ready({ version: 1 });
    expect(adopted.layouts).toEqual([]);
    expect(adopted.activeId).toBe("");

    expect(normalizeOverlayLayout({})).toMatchObject({ ok: false, reason: "version" });
    expect(normalizeOverlayLayout(null)).toMatchObject({ ok: false, reason: "shape" });
    const newer = normalizeOverlayLayout({ version: 2, layouts: [{ id: "main", widgets: [] }] });
    expect(newer.ok).toBe(false);
    if (!newer.ok) expect(newer.message).toContain("version 2");
  });

  it("drops a second chat, alerts, or speech widget, extra package widgets, and widgets past 32, and refuses a 33rd layout", () => {
    const file = ready({
      version: 1,
      sharedWidgets: [
        { id: CHAT, type: "builtin.chat", name: "Shared chat", transform: { x: 1, y: 2, width: 288, height: 400, rotation: 0 } },
      ],
      layouts: [
        {
          id: "Main",
          name: "Main",
          sharedIds: [CHAT, CHAT],
          widgets: [
            { id: widgetId(2), type: "builtin.chat", name: "Local chat" },
            { id: ALERTS, type: "builtin.alerts", name: "First alerts" },
            { id: widgetId(3), type: "builtin.alerts", name: "Second alerts" },
            { id: SPEECH, type: "builtin.speech", name: "Speech" },
            { id: widgetId(4), type: "builtin.speech", name: "Speech again" },
            { id: ALERTS, type: "builtin.label", name: "Same id as alerts" },
            { id: "not-a-uuid", type: "builtin.label", name: "Bad id" },
          ],
        },
        { id: "main", name: "Duplicate slug" },
      ],
    });
    expect(file.layouts).toHaveLength(1);
    const main = file.layouts[0];
    expect(main?.id).toBe("main");
    expect(main?.sharedIds).toEqual([CHAT]);
    expect(main?.widgets.map((widget) => widget.name)).toEqual(["First alerts", "Speech"]);
    expect(main?.widgets.some((widget) => widget.name === "Bad id")).toBe(false);
    expect(main?.widgets.find((widget) => widget.type === "builtin.alerts")?.locked).toBe(true);

    const labels = Array.from({ length: 33 }, (_, index) => ({
      id: widgetId(index + 1),
      type: "builtin.label",
      name: `Label ${index + 1}`,
    }));
    const capped = ready({ version: 1, layouts: [{ id: "main", widgets: labels }] });
    expect(capped.layouts[0]?.widgets).toHaveLength(32);
    expect(capped.layouts[0]?.widgets[0]?.name).toBe("Label 1");
    expect(capped.layouts[0]?.widgets.some((widget) => widget.name === "Label 33")).toBe(false);

    const packages = Array.from({ length: 9 }, (_, index) => ({
      id: widgetId(index + 1),
      type: "clock.face",
      packageId: "clock.face",
      name: `Clock ${index + 1}`,
    }));
    const packageLayout = ready({ version: 1, layouts: [{ id: "main", widgets: packages }] });
    expect(packageLayout.layouts[0]?.widgets).toHaveLength(8);
    expect(packageLayout.layouts[0]?.widgets[7]?.name).toBe("Clock 8");

    const layouts = Array.from({ length: 33 }, (_, index) => ({ id: `layout-${index + 1}`, name: `Layout ${index + 1}` }));
    const refused = normalizeOverlayLayout({ version: 1, layouts });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.reason).toBe("layout-cap");
      expect(refused.message).toContain("33");
      expect(refused.message).toContain("32");
    }
  });

  it("wraps rotation, locks alerts to the canvas, and strips settings that are not part of the widget", () => {
    const input = {
      version: 1,
      password: "hunter2",
      layouts: [
        {
          id: "main",
          width: 1280,
          height: 720,
          widgets: [
            {
              id: CHAT,
              type: "builtin.chat",
              transform: { x: 5000, y: -5000, width: 4, height: 5000, rotation: 190 },
              settings: { presetId: "Vertical", password: "nested", extra: true },
            },
            {
              id: ALERTS,
              type: "builtin.alerts",
              locked: false,
              hidden: true,
              transform: { x: 10, y: 10, width: 100, height: 100, rotation: 15 },
            },
            {
              id: widgetId(4),
              type: "builtin.nope",
              name: "Later",
              settings: { note: "keep me" },
            },
            {
              id: widgetId(5),
              type: "clock.face",
              packageId: "https://evil.example/widget",
              settings: { blob: "x".repeat(40_000) },
            },
            {
              id: widgetId(6),
              type: "clock.face",
              packageId: "clock.face",
              name: "Installed clock",
            },
          ],
        },
      ],
    };
    const snapshot = structuredClone(input);
    const file = ready(input);
    expect(input).toEqual(snapshot);
    expect(passwordKey(file)).toBe(false);

    const chat = file.layouts[0]?.widgets.find((widget) => widget.id === CHAT);
    expect(chat?.transform).toEqual({ x: 2560, y: -1440, width: 16, height: 1440, rotation: -170 });
    expect(chat?.settings).toEqual({ presetId: "vertical" });

    const turned = ready({
      version: 1,
      layouts: [{
        id: "main",
        widgets: [
          { id: widgetId(1), type: "builtin.label", transform: { rotation: 180 } },
          { id: widgetId(2), type: "builtin.label", transform: { rotation: -180 } },
          { id: widgetId(3), type: "builtin.label", transform: { rotation: 540 } },
          { id: widgetId(4), type: "builtin.label", transform: { rotation: -190 } },
        ],
      }],
    });
    expect(turned.layouts[0]?.widgets.map((widget) => widget.transform.rotation)).toEqual([180, -180, 180, 170]);
    expect(turned.layouts[0]?.widgets[0]?.settings).toMatchObject({ text: "Label", fontId: "", smoothing: true, color: "#ffffff" });
    const comic = ready({
      version: 1,
      layouts: [{ id: "main", widgets: [{ id: widgetId(1), type: "builtin.label", settings: { fontFamily: "Comic Sans MS, url(http://example.invalid/a.woff)" } }] }],
    });
    expect(comic.layouts[0]?.widgets[0]?.settings.fontId).toBe("");
    const kept = "c".repeat(32);
    const stored = ready({
      version: 1,
      layouts: [{ id: "main", widgets: [{ id: widgetId(1), type: "builtin.label", settings: { fontId: kept, smoothing: false } }] }],
    });
    expect(stored.layouts[0]?.widgets[0]?.settings).toMatchObject({ fontId: kept, smoothing: false });

    const alerts = file.layouts[0]?.widgets.find((widget) => widget.id === ALERTS);
    expect(alerts?.transform).toEqual({ x: 0, y: 0, width: 1280, height: 720, rotation: 0 });
    expect(alerts?.locked).toBe(true);
    expect(alerts?.hidden).toBe(true);

    const unknown = file.layouts[0]?.widgets.find((widget) => widget.id === widgetId(4));
    expect(unknown?.type).toBe("builtin.nope");
    expect(unknown?.settings).toEqual({ note: "keep me" });
    expect(resolveLayout(file, "main")?.widgets.find((widget) => widget.id === widgetId(4))?.placeholder).toBe(true);

    const hostile = file.layouts[0]?.widgets.find((widget) => widget.id === widgetId(5));
    expect(hostile?.packageId).toBeNull();
    expect(hostile?.settings).toEqual({});
    expect(resolveLayout(file, "main")?.widgets.find((widget) => widget.id === widgetId(5))?.placeholder).toBe(true);

    const clock = resolveLayout(file, "main")?.widgets.find((widget) => widget.id === widgetId(6));
    expect(clock?.placeholder).toBe(true);
    expect(clock?.packageId).toBe("clock.face");
    expect(resolveLayout(file, "main", { installedPackageIds: ["clock.face"] })?.widgets.find((widget) => widget.id === widgetId(6))?.placeholder).toBe(false);
  });

  it("stores a shared position per layout, and alerts stay the full canvas of each layout", () => {
    const sharedTransform: WidgetTransform = { x: 1632, y: 0, width: 288, height: 1080, rotation: 0 };
    const file = ready({
      version: 1,
      activeId: "main",
      sharedWidgets: [
        { id: CHAT, type: "builtin.chat", name: "Chat", transform: sharedTransform },
        { id: ALERTS, type: "builtin.alerts", name: "Alerts", transform: { x: 12, y: 12, width: 40, height: 40, rotation: 20 } },
      ],
      layouts: [
        { id: "main", name: "Main", width: 1920, height: 1080, sharedIds: [CHAT, ALERTS] },
        {
          id: "live",
          name: "Live",
          width: 1280,
          height: 720,
          sharedIds: [CHAT, ALERTS],
          overrides: [
            { id: CHAT, transform: { x: 0, y: 0, width: 400, height: 720, rotation: 0 } },
            { id: ALERTS, transform: { x: 8, y: 8, width: 80, height: 80, rotation: 10 } },
          ],
        },
      ],
    });
    expect(resolveLayout(file, "main")?.widgets.find((widget) => widget.id === CHAT)?.transform).toEqual(sharedTransform);
    expect(resolveLayout(file, "live")?.widgets.find((widget) => widget.id === CHAT)?.transform.x).toBe(0);
    expect(file.layouts.find((layout) => layout.id === "live")?.overrides.map((item) => item.id)).toEqual([CHAT]);

    const moved = positionSharedWidget(file, "main", CHAT, { x: 100, y: 0, width: 288, height: 1080, rotation: 0 });
    expect(file.sharedWidgets[0]?.transform).toEqual(sharedTransform);
    expect(moved.sharedWidgets[0]?.transform).toEqual(sharedTransform);
    expect(moved.layouts.find((layout) => layout.id === "main")?.overrides[0]?.transform.x).toBe(100);
    expect(moved.layouts.find((layout) => layout.id === "live")?.overrides[0]?.transform.x).toBe(0);

    const everywhere = useSharedPositionOnEveryLayout(moved, "live", CHAT);
    expect(everywhere.sharedWidgets[0]?.transform.x).toBe(0);
    expect(everywhere.layouts.every((layout) => layout.overrides.length === 0)).toBe(true);
    expect(resolveLayout(everywhere, "main")?.widgets.find((widget) => widget.id === CHAT)?.transform.x).toBe(0);
    expect(resolveLayout(everywhere, "live")?.widgets.find((widget) => widget.id === CHAT)?.transform.x).toBe(0);

    expect(positionSharedWidget(file, "main", ALERTS, { x: 50, y: 50, width: 200, height: 200, rotation: 5 }).layouts[0]?.overrides).toEqual([]);
    expect(resolveLayout(file, "main")?.widgets.find((widget) => widget.id === ALERTS)?.transform).toEqual({
      x: 0, y: 0, width: 1920, height: 1080, rotation: 0,
    });
    expect(resolveLayout(file, "live")?.widgets.find((widget) => widget.id === ALERTS)?.transform).toEqual({
      x: 0, y: 0, width: 1280, height: 720, rotation: 0,
    });
    expect(resolveLayout(file, "main")?.widgets.find((widget) => widget.id === ALERTS)?.locked).toBe(true);
  });

  it("picks a scene by uuid, then name, then the default, and omits fadeMs on a cut", () => {
    const input = {
      version: 1,
      password: "do-not-broadcast",
      activeId: "main",
      layouts: [
        { id: "main", name: "Main" },
        { id: "live", name: "Live" },
        { id: "brb", name: "BRB" },
      ],
      scenes: {
        defaultLayoutId: "missing",
        transition: "fade",
        fadeMs: 10,
        map: [
          { sceneUuid: LIVE, sceneName: "Live", layoutId: "live" },
          { sceneUuid: BRB, sceneName: "Live", layoutId: "no-such-layout" },
        ],
      },
    };
    const file = ready(input);
    expect(file.scenes.defaultLayoutId).toBe("main");
    expect(file.scenes.fadeMs).toBe(50);
    expect(file.scenes.map[1]?.layoutId).toBe("main");
    expect(layoutIdForScene(file, { sceneUuid: LIVE, sceneName: "Live" })).toBe("live");
    expect(layoutIdForScene(file, { sceneUuid: "00000000-0000-4000-8000-000000000099", sceneName: "Live" })).toBe("live");
    expect(layoutIdForScene(file, { sceneName: "Other" })).toBe("main");

    const fade = sceneLayoutMessage(file, { sceneUuid: LIVE }, "main");
    expect(fade).toMatchObject({ type: "layout", transition: "fade", fadeMs: 50 });
    expect(fade?.layout.id).toBe("live");
    expect(sceneLayoutMessage(file, { sceneUuid: LIVE }, "live")).toBeNull();
    expect(passwordKey(fade)).toBe(false);

    const cutFile = ready({ ...input, scenes: { ...input.scenes, transition: "cut", fadeMs: 900 } });
    const cut = layoutMessage(cutFile, "brb");
    expect(cut?.transition).toBe("cut");
    expect(cut).not.toHaveProperty("fadeMs");
    expect(cutFile.scenes.fadeMs).toBe(500);
    expect(passwordKey(cut)).toBe(false);
  });
});

describe("overlay layout file", () => {
  it("leaves a missing file missing and writes a normalized file only on save", async () => {
    const dir = tempDir("cleric-layout-");
    const guard = new ConfigGuard();
    expect(readOverlayLayout(dir, guard)).toEqual({ status: "missing" });
    expect(fs.existsSync(overlayLayoutPath(dir))).toBe(false);

    const saved = await saveOverlayLayout(dir, {
      version: 1,
      password: "hunter2",
      layouts: [{ id: "main", name: "Main", widgets: [{ id: CHAT, type: "builtin.chat", settings: { presetId: "default", password: "nope" } }] }],
    }, guard);
    expect(passwordKey(saved)).toBe(false);
    const text = fs.readFileSync(overlayLayoutPath(dir), "utf8");
    expect(text.startsWith("{\n  \"version\": 1")).toBe(true);
    expect(readOverlayLayout(dir, guard)).toEqual({ status: "ready", file: saved });
    await expect(saveOverlayLayout(dir, { version: 9 }, guard)).rejects.toThrow(/version 9/);
    expect(JSON.parse(fs.readFileSync(overlayLayoutPath(dir), "utf8")).version).toBe(1);
  });

  it("does not rewrite a newer file or a file with 33 layouts", async () => {
    const dir = tempDir("cleric-layout-");
    const guard = new ConfigGuard();
    const file = overlayLayoutPath(dir);
    const newer = `${JSON.stringify({ version: 2, layouts: [{ id: "main" }] })}\n`;
    fs.writeFileSync(file, newer);
    const read = readOverlayLayout(dir, guard);
    expect(read.status).toBe("refused");
    if (read.status === "refused") expect(read.notice).toContain("version 2");
    expect(fs.readFileSync(file, "utf8")).toBe(newer);
    await expect(saveOverlayLayout(dir, { version: 1, layouts: [{ id: "main" }] }, guard)).rejects.toThrow(/version 2/);
    expect(fs.readFileSync(file, "utf8")).toBe(newer);

    const other = tempDir("cleric-layout-");
    const otherGuard = new ConfigGuard();
    const layouts = Array.from({ length: 33 }, (_, index) => ({ id: `layout-${index + 1}` }));
    const body = `${JSON.stringify({ version: 1, layouts })}\n`;
    fs.writeFileSync(overlayLayoutPath(other), body);
    const refused = readOverlayLayout(other, otherGuard);
    expect(refused.status).toBe("refused");
    if (refused.status === "refused") expect(refused.notice).toContain("33");
    expect(fs.readFileSync(overlayLayoutPath(other), "utf8")).toBe(body);
    await expect(saveOverlayLayout(other, { version: 1, layouts: [{ id: "main" }] }, otherGuard)).rejects.toThrow(/33/);
    expect(fs.readFileSync(overlayLayoutPath(other), "utf8")).toBe(body);
  });

  it("reads a hand-written rotation into memory and leaves those bytes on disk", () => {
    const dir = tempDir("cleric-layout-");
    const body = {
      version: 1,
      layouts: [{ id: "main", widgets: [{ id: CHAT, type: "builtin.chat", transform: { rotation: 190 } }] }],
    };
    fs.writeFileSync(overlayLayoutPath(dir), JSON.stringify(body));
    const read = readOverlayLayout(dir, new ConfigGuard());
    expect(read.status).toBe("ready");
    if (read.status === "ready") expect(read.file.layouts[0]?.widgets[0]?.transform.rotation).toBe(-170);
    expect(JSON.parse(fs.readFileSync(overlayLayoutPath(dir), "utf8")).layouts[0].widgets[0].transform.rotation).toBe(190);
  });

  it("names the layout file and the OBS password file when the JSON cannot be used", () => {
    const dir = tempDir("cleric-layout-");
    fs.writeFileSync(overlayLayoutPath(dir), "not json");
    const layout = readOverlayLayout(dir, new ConfigGuard());
    expect(layout.status).toBe("refused");
    if (layout.status === "refused") expect(layout.notice).toContain("the overlay layout (overlay-layout.json)");

    const obs = path.join(dir, "obs-websocket.json");
    fs.writeFileSync(obs, "not json");
    const password = new ConfigGuard().readUserJson(obs);
    expect(password.kind).toBe("corrupt");
    if (password.kind === "corrupt") expect(password.notice).toContain("the OBS WebSocket password (obs-websocket.json)");
  });

  it("keeps 4K and 480p and clamps only the edges outside 360 to 3840", () => {
    expect(MIN_CANVAS).toBe(360);
    expect(MAX_CANVAS).toBe(3840);
    const fourK = ready({ version: 1, layouts: [{ id: "main", name: "Main", width: 3840, height: 2160, widgets: [] }] });
    expect(fourK.layouts[0]).toMatchObject({ width: 3840, height: 2160 });
    const portrait = ready({ version: 1, layouts: [{ id: "main", name: "Main", width: 2160, height: 3840, widgets: [] }] });
    expect(portrait.layouts[0]).toMatchObject({ width: 2160, height: 3840 });
    const sd = ready({ version: 1, layouts: [{ id: "main", name: "Main", width: 854, height: 480, widgets: [] }] });
    expect(sd.layouts[0]).toMatchObject({ width: 854, height: 480 });
    const low = ready({ version: 1, layouts: [{ id: "main", name: "Main", width: 640, height: 360, widgets: [] }] });
    expect(low.layouts[0]).toMatchObject({ width: 640, height: 360 });
    const classic = ready({ version: 1, layouts: [{ id: "main", name: "Main", width: 1920, height: 1080, widgets: [] }] });
    expect(classic.layouts[0]).toMatchObject({ width: 1920, height: 1080 });
    expect(ready({ version: 1, layouts: [{ id: "main", width: 200, height: 100, widgets: [] }] }).layouts[0]).toMatchObject({
      width: 360,
      height: 360,
    });
    expect(ready({ version: 1, layouts: [{ id: "main", width: 8000, height: 5000, widgets: [] }] }).layouts[0]).toMatchObject({
      width: 3840,
      height: 3840,
    });
  });

  it("names an invalid custom size and reads the open layout's canvas", async () => {
    expect(canvasSizeProblem("", "")).toBe("Enter a width and a height.");
    expect(canvasSizeProblem("12.5", "480")).toBe("Width must be a whole number.");
    expect(canvasSizeProblem("854", "nope")).toBe("Height must be a whole number.");
    expect(canvasSizeProblem("-1", "480")).toBe("Width must be a whole number.");
    expect(canvasSizeProblem(100, 480)).toBe("Width must be from 360 to 3840.");
    expect(canvasSizeProblem(854, 200)).toBe("Height must be from 360 to 3840.");
    expect(canvasSizeProblem(4000, 2160)).toBe("Width must be from 360 to 3840.");
    expect(canvasSizeProblem("854", "480")).toBeNull();
    expect(canvasSizeProblem(3840, 2160)).toBeNull();
    expect(canvasSizeProblem(640, 360)).toBeNull();

    const dir = tempDir("cleric-layout-");
    expect(activeLayoutCanvas(dir)).toBeNull();
    const saved = await saveOverlayLayout(dir, ready({
      version: 1,
      activeId: "main",
      layouts: [
        { id: "main", name: "Main", width: 854, height: 480, widgets: [] },
        { id: "brb", name: "Break", width: 1920, height: 1080, widgets: [] },
      ],
    }), new ConfigGuard());
    expect(saved.layouts[1]).toMatchObject({ id: "brb", width: 1920, height: 1080 });
    expect(activeLayoutCanvas(dir)).toEqual({ width: 854, height: 480 });
  });
});

/** The layout service over one temp dir, with the chat and speech seams its writes touch. */
function layoutService(dir: string, guard: ConfigGuard): OverlayLayouts {
  return new OverlayLayouts({
    dir,
    guard,
    broadcast: () => undefined,
    preview: () => undefined,
    sendTo: () => undefined,
    chatFile: () => normalizeChatOverlayFile(undefined),
    writeChat: async (file) => file,
    speech: () => normalizeBuiltinTts(null),
    writeSpeech: async () => undefined,
    pushSpeechStyle: () => undefined,
  });
}

/** Two layouts, a scene binding to each, and BRB as the default. */
async function seedLayouts(dir: string, guard: ConfigGuard): Promise<void> {
  await saveOverlayLayout(dir, {
    version: 1,
    activeId: "main",
    layouts: [
      { id: "main", name: "Main", width: 1920, height: 1080, widgets: [] },
      {
        id: "brb",
        name: "BRB",
        width: 1920,
        height: 1080,
        widgets: [{ id: CHAT, type: "builtin.chat", name: "Chat", settings: { presetId: "default" } }],
      },
    ],
    sharedWidgets: [],
    scenes: {
      defaultLayoutId: "brb",
      transition: "cut",
      fadeMs: 200,
      map: [
        { sceneUuid: LIVE, sceneName: "Live", layoutId: "brb" },
        { sceneUuid: BRB, sceneName: "BRB", layoutId: "main" },
      ],
    },
  }, guard);
}

describe("overlay layout authoring", () => {
  it("duplicates any saved layout under a fresh id and a derived, uniquified name, and does not make it active", async () => {
    const dir = tempDir("cleric-layout-authoring-");
    const guard = new ConfigGuard();
    await seedLayouts(dir, guard);
    const layouts = layoutService(dir, guard);

    const first = await layouts.duplicateLayout("brb");
    const copy = first.layouts.find((item) => item.name === "BRB copy");
    expect(copy).toBeDefined();
    expect(first.active).toBe(true);
    expect(first.layouts.map((item) => item.id)).toContain("main");
    expect(readOverlayLayout(dir, guard)).toMatchObject({ status: "ready", file: { activeId: "main" } });

    const saved = readOverlayLayout(dir, guard);
    expect(saved.status).toBe("ready");
    if (saved.status !== "ready") return;
    expect(saved.file.activeId).toBe("main");
    expect(saved.file.layouts.map((item) => item.name)).toEqual(["Main", "BRB", "BRB copy"]);
    const original = saved.file.layouts.find((item) => item.id === "brb");
    const duplicated = saved.file.layouts.find((item) => item.id !== "main" && item.id !== "brb");
    // The copy owns its own widgets, and the source keeps its own.
    expect(duplicated?.widgets[0]?.id).not.toBe(original?.widgets[0]?.id);
    expect(duplicated?.widgets[0]?.type).toBe("builtin.chat");

    const second = await layouts.duplicateLayout("brb");
    expect(second.layouts.map((item) => item.name)).toEqual(["Main", "BRB", "BRB copy", "BRB copy 2"]);
    await expect(layouts.duplicateLayout("gone")).rejects.toThrow("That layout is not in this file.");
  });

  it("creates a layout from a saved source under the caller's name, without a layout body", async () => {
    const dir = tempDir("cleric-layout-authoring-");
    const guard = new ConfigGuard();
    await seedLayouts(dir, guard);
    const layouts = layoutService(dir, guard);
    const screen = await layouts.createLayout("main", "Just chatting");
    expect(screen.active).toBe(true);
    expect(screen.layouts.map((item) => item.name)).toEqual(["Main", "BRB", "Just chatting"]);
    const saved = readOverlayLayout(dir, guard);
    if (saved.status === "ready") expect(saved.file.activeId).toBe("main");
    await expect(layouts.createLayout("main", "  ")).rejects.toThrow("Every layout needs a name.");
    await expect(layouts.createLayout("gone", "Copy")).rejects.toThrow("That layout is not in this file.");
  });

  it("renames any saved layout, including the one that is showing, and caps the name", async () => {
    const dir = tempDir("cleric-layout-authoring-");
    const guard = new ConfigGuard();
    await seedLayouts(dir, guard);
    const layouts = layoutService(dir, guard);
    const renamed = await layouts.renameLayout("main", "  Main camera  ");
    expect(renamed.layouts.find((item) => item.id === "main")?.name).toBe("Main camera");
    const long = await layouts.renameLayout("brb", "x".repeat(120));
    expect(long.layouts.find((item) => item.id === "brb")?.name).toHaveLength(80);
    await expect(layouts.renameLayout("gone", "Nope")).rejects.toThrow("That layout is not in this file.");
    await expect(layouts.renameLayout("brb", "")).rejects.toThrow("Every layout needs a name.");
    const saved = readOverlayLayout(dir, guard);
    if (saved.status === "ready") expect(saved.file.layouts.find((item) => item.id === "main")?.name).toBe("Main camera");
  });

  it("deletes a saved layout with its bindings and its default, and refuses the showing layout and the last layout", async () => {
    const dir = tempDir("cleric-layout-authoring-");
    const guard = new ConfigGuard();
    await seedLayouts(dir, guard);
    const layouts = layoutService(dir, guard);

    await expect(layouts.deleteLayout("main")).rejects.toThrow("That layout is showing. Show a different layout first.");

    const screen = await layouts.deleteLayout("brb");
    expect(screen.layouts.map((item) => item.id)).toEqual(["main"]);
    const saved = readOverlayLayout(dir, guard);
    expect(saved.status).toBe("ready");
    if (saved.status !== "ready") return;
    // Nothing points at the deleted layout any more, and the default moved to a layout that exists.
    expect(saved.file.scenes.map).toEqual([{ sceneUuid: BRB, sceneName: "BRB", layoutId: "main" }]);
    expect(saved.file.scenes.defaultLayoutId).toBe("main");
    expect(saved.file.activeId).toBe("main");

    await expect(layouts.deleteLayout("main")).rejects.toThrow("The last layout cannot be deleted.");
    await expect(layouts.deleteLayout("gone")).rejects.toThrow("That layout is not in this file.");
  });
});
