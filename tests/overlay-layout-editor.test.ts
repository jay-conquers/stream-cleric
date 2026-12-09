import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OverlayLayouts } from "../src/main/overlay-layout";
import { buildLayoutShell, layoutShellScript } from "../src/main/redeems/combined-overlay";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { AdoptConfirm } from "../src/renderer/components/ChatOverlayView";
import { OverlayCanvas } from "../src/renderer/components/OverlayCanvas";
import { chatBoxRect, customChatBox, normalizeChatOverlayFile } from "../src/shared/chat-overlay";
import { ConfigGuard } from "../src/shared/config-guard";
import {
  DUPLICATE_REFUSAL,
  LIVE_DRAG_DEFAULT,
  MIN_WIDGET_PX,
  NUDGE_HINT,
  ROTATE_HINT,
  UNDO_LIMIT,
  axisLockDelta,
  clampZoom,
  commitNumber,
  dragTransform,
  CANVAS_RESOLUTIONS,
  CUSTOM_RESOLUTION,
  canvasSnapshot,
  duplicatePlan,
  emptyHistory,
  fitScale,
  keptPixels,
  layerOrder,
  nudgeTransform,
  overlayKeyAction,
  pointerDelta,
  previewVolume,
  recordEdit,
  redoEdit,
  reorderZ,
  resizeTransform,
  rotateTransform,
  resizeLayoutCanvas,
  scaledTransform,
  snapBox,
  stepNumberText,
  syncInspectorFields,
  undoEdit,
  widgetLabel,
} from "../src/shared/overlay-editor";
import {
  buildAdoptedLayout,
  cardPercentsFromSpeech,
  duplicateLayout,
  layoutFrame,
  readCanvasSize,
  resolveLayout,
  sameOverlayScreen,
  type OverlayLayoutScreen,
  type WidgetTransform,
} from "../src/shared/overlay-layout";
import { normalizeBuiltinTts } from "../src/shared/tts-builtin";
import { tempDir } from "./helpers/tmp";

const BOX: WidgetTransform = { x: 10, y: 20, width: 100, height: 80, rotation: 0 };
const keys = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };

describe("overlay editor math", () => {
  it("nudges by 1 px and by 10 px", () => {
    expect(nudgeTransform(BOX, "right", false)).toMatchObject({ x: 11, y: 20 });
    expect(nudgeTransform(BOX, "left", false)).toMatchObject({ x: 9 });
    expect(nudgeTransform(BOX, "down", false)).toMatchObject({ y: 21 });
    expect(nudgeTransform(BOX, "up", false)).toMatchObject({ y: 19 });
    expect(nudgeTransform(BOX, "left", true)).toMatchObject({ x: 0, y: 20 });
    expect(nudgeTransform(BOX, "up", true)).toMatchObject({ x: 10, y: 10 });
    expect(overlayKeyAction({ ...keys, key: "ArrowLeft", shiftKey: true })).toEqual({
      type: "nudge",
      direction: "left",
      shift: true,
    });
    expect(overlayKeyAction({ ...keys, key: "ArrowDown" })).toEqual({ type: "nudge", direction: "down", shift: false });
  });

  it("locks a shift drag to the axis with the larger movement", () => {
    expect(axisLockDelta(12, 4)).toEqual({ dx: 12, dy: 0 });
    expect(axisLockDelta(3, 9)).toEqual({ dx: 0, dy: 9 });
    expect(axisLockDelta(8, 8)).toEqual({ dx: 8, dy: 0 });
    expect(dragTransform(BOX, 12, 4, true, false)).toMatchObject({ x: 22, y: 20, width: 100, rotation: 0 });
    expect(dragTransform(BOX, 3, 9, true, false)).toMatchObject({ x: 10, y: 29 });
    expect(pointerDelta({ x: 0, y: 0 }, { x: 50, y: 20 }, 0.5)).toEqual({ dx: 100, dy: 40 });
  });

  it("leaves a locked widget out of the drag and resize result", () => {
    expect(dragTransform(BOX, 30, 10, false, true)).toEqual(BOX);
    const alerts = { x: 0, y: 0, width: 1920, height: 1080, rotation: 0 };
    expect(resizeTransform(alerts, "se", 40, 20, true)).toEqual(alerts);
    expect(resizeTransform(BOX, "se", 15, 5, false)).toMatchObject({ x: 10, y: 20, width: 115, height: 85 });
    expect(resizeTransform(BOX, "w", 90, 0, false).width).toBe(MIN_WIDGET_PX);
    expect(commitNumber(BOX, "width", "4", false)?.width).toBe(MIN_WIDGET_PX);
    expect(commitNumber(BOX, "x", "40", false)?.x).toBe(40);
    expect(commitNumber(BOX, "x", "", false)).toBeNull();
    expect(commitNumber(BOX, "x", "40", true)).toBeNull();
  });

  it("keeps the last 20 edits and clears redo on a new edit", () => {
    let history = emptyHistory();
    for (let step = 0; step < UNDO_LIMIT + 5; step += 1) {
      history = recordEdit(history, {
        kind: "transform",
        widgetId: "chat",
        before: { ...BOX, x: step },
        after: { ...BOX, x: step + 1 },
      });
    }
    expect(history.undo).toHaveLength(UNDO_LIMIT);
    const oldest = history.undo[0];
    expect(oldest?.kind).toBe("transform");
    if (oldest?.kind === "transform") expect(oldest.before.x).toBe(5);
    const undone = undoEdit(history);
    expect(undone.edit?.kind).toBe("transform");
    if (undone.edit?.kind === "transform") expect(undone.edit.before.x).toBe(UNDO_LIMIT + 4);
    expect(undone.history.redo).toHaveLength(1);
    const again = recordEdit(undone.history, {
      kind: "transform",
      widgetId: "chat",
      before: BOX,
      after: { ...BOX, x: 80 },
    });
    expect(again.redo).toEqual([]);
    const redone = redoEdit(undone.history);
    expect(redone.edit?.kind).toBe("transform");
    if (redone.edit?.kind === "transform") expect(redone.edit.after.x).toBe(UNDO_LIMIT + 5);
    expect(overlayKeyAction({ ...keys, key: "z", metaKey: true })).toEqual({ type: "undo" });
    expect(overlayKeyAction({ ...keys, key: "z", ctrlKey: true, shiftKey: true })).toEqual({ type: "redo" });
    expect(overlayKeyAction({ ...keys, key: "y", ctrlKey: true })).toEqual({ type: "redo" });
    expect(overlayKeyAction({ ...keys, key: "Escape" })).toEqual({ type: "clear" });
    expect(overlayKeyAction({ ...keys, key: "0", ctrlKey: true })).toEqual({ type: "fit" });
    expect(overlayKeyAction({ ...keys, key: "1", metaKey: true })).toEqual({ type: "actual" });
    expect(overlayKeyAction({ ...keys, key: "Delete" })).toBeNull();
  });

  it("scales the preview into the view and keeps stored pixels", () => {
    expect(fitScale(1920, 1080, 960, 540)).toBeCloseTo(0.5);
    expect(fitScale(1920, 1080, 0, 0)).toBe(1);
    expect(clampZoom(4)).toBe(2);
    expect(clampZoom(0.01)).toBe(0.25);
    expect(previewVolume("?editor=1", 0.8)).toBe(0);
    expect(previewVolume("editor=1&preset=vertical", 0.8)).toBe(0);
    expect(previewVolume("?preset=vertical", 0.4)).toBe(0.4);
    expect(previewVolume("", 1)).toBe(1);
  });
});

describe("snap, rotation, stack, and resolution math", () => {
  const box = { x: 6, y: 40, width: 100, height: 80, rotation: 0 };
  const canvas: {
    canvasWidth: number;
    canvasHeight: number;
    grid: number;
    snap: boolean;
    axisLock: "x" | "y" | null;
    mode: "move";
  } = { canvasWidth: 1920, canvasHeight: 1080, grid: 1, snap: true, axisLock: null, mode: "move" };

  it("snaps within 6 px and leaves a 7 px gap alone", () => {
    const hit = snapBox({ ...canvas, box, others: [] });
    expect(hit.transform.x).toBe(0);
    expect(hit.guides).toContainEqual({ axis: "x", at: 0 });
    const miss = snapBox({ ...canvas, box: { ...box, x: 7 }, others: [] });
    expect(miss.transform.x).toBe(7);
    expect(miss.guides.some((guide) => guide.axis === "x")).toBe(false);
    const other = { transform: { x: 200, y: 0, width: 100, height: 40, rotation: 0 }, hidden: false };
    const near = snapBox({ ...canvas, box: { ...box, x: 294 }, others: [other] });
    expect(near.transform.x).toBe(300);
    const far = snapBox({ ...canvas, box: { ...box, x: 293 }, others: [other] });
    expect(far.transform.x).toBe(293);
    const hidden = snapBox({ ...canvas, box: { ...box, x: 294 }, others: [{ ...other, hidden: true }] });
    expect(hidden.transform.x).toBe(294);
  });

  it("snaps to the grid when no guide is within 6 px, and a locked widget stays a target", () => {
    const gridded = snapBox({ ...canvas, grid: 8, box: { ...box, x: 10 }, others: [] });
    expect(gridded.transform.x).toBe(8);
    expect(gridded.guides).toEqual([]);
    const locked = { transform: { x: 200, y: 0, width: 100, height: 40, rotation: 0 }, hidden: false };
    expect(snapBox({ ...canvas, box: { ...box, x: 294 }, others: [locked] }).transform.x).toBe(300);
    const off = snapBox({ ...canvas, snap: false, box: { ...box, x: 6 }, others: [] });
    expect(off.transform).toMatchObject({ x: 6 });
    expect(off.guides).toEqual([]);
    const shift = snapBox({ ...canvas, axisLock: "x", box: { ...box, x: 6, y: 6 }, others: [] });
    expect(shift.transform.x).toBe(0);
    expect(shift.transform.y).toBe(6);
    const sideways = snapBox({ ...canvas, grid: 8, box: { ...box, x: 6, y: 220 }, others: [], axes: { x: true, y: false } });
    expect(sideways.transform).toMatchObject({ x: 0, y: 220 });
    expect(sideways.guides).toContainEqual({ axis: "x", at: 0 });
  });

  it("rotates by 15 and by 1, reorders z, and scales everything except alerts", () => {
    expect(rotateTransform(box, 15).rotation).toBe(15);
    expect(rotateTransform({ ...box, rotation: 170 }, 15).rotation).toBe(-175);
    expect(overlayKeyAction({ ...keys, key: "]" })).toEqual({ type: "rotate", degrees: 15 });
    expect(overlayKeyAction({ ...keys, key: "[", shiftKey: true })).toEqual({ type: "rotate", degrees: -1 });
    expect(overlayKeyAction({ ...keys, key: "d", metaKey: true })).toEqual({ type: "duplicate" });
    expect(commitNumber(box, "rotation", "90", false)?.rotation).toBe(90);
    const rows = [{ id: "chat", z: 1 }, { id: "alerts", z: 2 }, { id: "speech", z: 3 }];
    expect(reorderZ(rows, "chat", "forward").find((row) => row.id === "chat")?.z).toBe(2);
    expect(reorderZ(rows, "chat", "front").at(-1)).toMatchObject({ id: "chat", z: 3 });
    expect(reorderZ(rows, "speech", "back")[0]).toMatchObject({ id: "speech", z: 1 });
    const chat = { type: "builtin.chat", transform: { x: 1632, y: 0, width: 288, height: 1080, rotation: 10 } };
    const alerts = { type: "builtin.alerts", transform: { x: 0, y: 0, width: 1920, height: 1080, rotation: 0 } };
    expect(scaledTransform(chat, { width: 1920, height: 1080 }, { width: 1280, height: 720 })).toMatchObject({
      x: 1088, y: 0, width: 192, height: 720, rotation: 10,
    });
    expect(scaledTransform(alerts, { width: 1920, height: 1080 }, { width: 1280, height: 720 })).toEqual({
      x: 0, y: 0, width: 1280, height: 720, rotation: 0,
    });
    expect(keptPixels(chat, { width: 1280, height: 720 })).toEqual({ x: 1088, y: 0, width: 192, height: 720, rotation: 10 });
    expect(keptPixels(alerts, { width: 1280, height: 720 })).toEqual({ x: 0, y: 0, width: 1280, height: 720, rotation: 0 });
    expect(keptPixels({ type: "builtin.label", transform: { x: 10, y: 10, width: 200, height: 40, rotation: 0 } }, { width: 1280, height: 720 })).toEqual({
      x: 10, y: 10, width: 200, height: 40, rotation: 0,
    });
    expect(duplicatePlan({ type: "builtin.chat", name: "Chat", transform: box, z: 1 })).toEqual({ ok: false, message: DUPLICATE_REFUSAL });
    expect(duplicatePlan({ type: "label", name: "Title", transform: box, z: 4 })).toMatchObject({
      ok: true, name: "Title copy", z: 5, transform: { x: 30, y: 64 },
    });
  });

  it("keeps an uncommitted inspector field and treats an identical screen as unchanged", () => {
    const current = { x: "10", y: "20", width: "100", height: "80", rotation: "0" };
    const same = syncInspectorFields(current, { ...BOX }, new Set(["x"]));
    expect(same.x).toBe("10");
    expect(same).toBe(current);
    const typed = syncInspectorFields({ ...current, x: "42" }, { ...BOX }, new Set(["x"]));
    expect(typed.x).toBe("42");
    expect(typed.y).toBe("20");
    expect(stepNumberText("10", 1, 1)).toBe("11");
    expect(stepNumberText("10", -1, 1)).toBe("9");
    expect(stepNumberText("", 1, 1)).toBeNull();
    const screen: OverlayLayoutScreen = {
      active: true,
      layout: null,
      layouts: [{ id: "main", name: "Main" }],
      scenes: null,
      liveValues: { "twitch.game": "Final Fantasy XI" },
    };
    const copy: OverlayLayoutScreen = {
      layouts: [{ name: "Main", id: "main" }],
      active: true,
      scenes: null,
      layout: null,
      liveValues: { "twitch.game": "Final Fantasy XI" },
    };
    expect(sameOverlayScreen(screen, copy)).toBe(true);
    expect(sameOverlayScreen(screen, { ...copy, active: false })).toBe(false);
    expect(sameOverlayScreen(null, screen)).toBe(false);
  });
});

describe("overlay canvas", () => {
  const adopted = buildAdoptedLayout({
    presetId: "default",
    chatRect: { left: 1632, top: 0, width: 288, height: 1080 },
    cardX: 50,
    cardY: 8,
    cardWidth: 70,
  });
  const layout = resolveLayout(adopted, adopted.activeId);
  if (!layout) throw new Error("missing layout");
  const chat = layout.widgets.find((widget) => widget.type === "builtin.chat");
  const alerts = layout.widgets.find((widget) => widget.type === "builtin.alerts");
  if (!chat || !alerts) throw new Error("missing widgets");

  it("draws resize handles for chat and none for alerts, with live drag off", () => {
    expect(LIVE_DRAG_DEFAULT).toBe(false);
    expect(widgetLabel(alerts)).toBe("Alerts, locked");
    expect(layerOrder(layout.widgets)[0]?.z).toBeGreaterThanOrEqual(layerOrder(layout.widgets)[1]?.z ?? 0);
    const props = {
      layout,
      previewUrl: "http://127.0.0.1:4777/overlay?editor=1",
      liveDrag: LIVE_DRAG_DEFAULT,
      onLiveDrag: () => undefined,
      onCommit: async () => undefined,
      onPreview: () => undefined,
      onSettle: () => undefined,
      onPresence: async () => undefined,
      onStack: async () => undefined,
      onCanvas: async () => undefined,
      onDuplicate: async () => undefined,
      onUseEverywhere: async () => undefined,
    };
    const chatHtml = renderToStaticMarkup(createElement(OverlayCanvas, { ...props, initialSelectedId: chat.id }));
    expect(chatHtml).toContain('tabindex="0"');
    expect(chatHtml).toContain("z-index:1000");
    expect(chatHtml).toContain('role="application"');
    expect(chatHtml).toContain('aria-label="Overlay canvas"');
    expect(chatHtml).toContain('src="http://127.0.0.1:4777/overlay?editor=1"');
    expect(chatHtml).toContain('data-testid="resize-se"');
    expect(chatHtml).toContain('data-testid="resize-nw"');
    expect(chatHtml).toContain(NUDGE_HINT);
    expect(chatHtml).toContain(ROTATE_HINT);
    expect(chatHtml).toContain(">Rotation<");
    expect(chatHtml).toContain('data-testid="snap" checked=""');
    expect(chatHtml).toContain('data-testid="guides" checked=""');
    expect(chatHtml).toContain('data-testid="resolution"');
    expect(chatHtml).toContain("3840×2160 (4K)");
    expect(chatHtml).toContain("854×480 (480p)");
    expect(chatHtml).toContain("640×360 (360p)");
    expect(chatHtml).toContain("2160×3840 (4K portrait)");
    expect(chatHtml).toContain("Custom…");
    expect(chatHtml).toContain("Set the OBS browser source to 1920×1080.");
    expect(chatHtml).toContain('value="1920x1080"');
    expect(chatHtml).toContain(">Forward<");
    expect(chatHtml).toContain(">Use this position on every layout<");
    expect(chatHtml).not.toContain('disabled="">Use this position on every layout<');
    expect(chatHtml).toContain('data-testid="lock-builtin.alerts" disabled=""');
    expect(chatHtml).toContain('aria-label="Alerts, locked"');
    expect(chatHtml).not.toMatch(/data-testid="live-drag"[^>]*checked/);
    const alertsHtml = renderToStaticMarkup(createElement(OverlayCanvas, { ...props, initialSelectedId: alerts.id }));
    expect(alertsHtml).not.toContain("data-testid=\"resize-");
    expect(alertsHtml).toContain('readOnly=""');
    expect(alertsHtml).toContain('disabled="">Use this position on every layout<');
    const confirm = renderToStaticMarkup(createElement(AdoptConfirm, { url: "http://127.0.0.1:4777/overlay" }));
    expect(confirm).toContain("This writes chat, alerts, and speech into a layout at http://127.0.0.1:4777/overlay, and Cancel writes nothing.");
    expect(confirm).not.toContain("preset query");
  });

  it("mutes an editor preview in the page script and still saves chat and speech on commit", async () => {
    const alertsPage = buildAlertsPage("0.18.0").html;
    expect(alertsPage).not.toContain("editor=1");
    const script = layoutShellScript("/ws/layout", layoutFrame(adopted));
    expect(script).toContain('editorQuery = "?editor=1"');
    expect(script).toContain('get("editor") === "1"');
    expect(script).toContain("volume.set.call(this, 0)");
    expect(script).toContain("will-change");
    expect(script).toContain('payload.type === "audio-owner"');
    expect(script).toContain('search.has("layout")');
    expect(script).toContain("layout-fade");
    expect(script).toContain("restoreOutputs");
    expect(script).not.toContain(".play(");
    expect(script).not.toContain("location.reload");
    expect(script).not.toContain("prefers-reduced-motion");
    expect(script).not.toContain("SetCurrentProgramScene");
    const page = buildLayoutShell({ alertsHtml: "<p>alerts</p>", message: layoutFrame(adopted) });
    expect(page).toContain("@keyframes layout-fade");

    const dir = tempDir("cleric-layout-editor-");
    const guard = new ConfigGuard();
    let chat = normalizeChatOverlayFile(undefined);
    let speech = normalizeBuiltinTts(null);
    const broadcasts: unknown[] = [];
    const previews: unknown[] = [];
    const layouts = new OverlayLayouts({
      dir,
      guard,
      broadcast: (frame) => broadcasts.push(frame),
      preview: (frame) => previews.push(frame),
      sendTo: () => undefined,
      chatFile: () => chat,
      writeChat: async (file) => {
        chat = file;
        return file;
      },
      speech: () => speech,
      writeSpeech: async (patch) => {
        speech = { ...speech, ...patch };
      },
      pushSpeechStyle: () => undefined,
    });
    await layouts.adopt("default");
    const screen = layouts.screen();
    const chatWidget = screen.layout?.widgets.find((widget) => widget.type === "builtin.chat");
    const speechWidget = screen.layout?.widgets.find((widget) => widget.type === "builtin.speech");
    const alertsWidget = screen.layout?.widgets.find((widget) => widget.type === "builtin.alerts");
    if (!chatWidget || !speechWidget || !alertsWidget) throw new Error("missing widgets");
    const before = fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8");
    broadcasts.length = 0;

    layouts.previewWidget(chatWidget.id, { ...chatWidget.transform, x: 20 }, false);
    expect(previews).toHaveLength(1);
    expect(broadcasts).toEqual([]);
    expect(fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8")).toBe(before);
    expect(JSON.stringify(previews[0])).toContain(`"dragging":"${chatWidget.id}"`);

    layouts.previewWidget(chatWidget.id, { ...chatWidget.transform, x: 30 }, true);
    expect(broadcasts).toHaveLength(1);
    expect(JSON.stringify(broadcasts[0])).toContain(`"dragging":"${chatWidget.id}"`);
    expect(fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8")).toBe(before);

    const moved = { x: 40, y: 12, width: 400, height: 500, rotation: 0 };
    await layouts.commitWidget(chatWidget.id, moved);
    expect(chat.presets[0]?.box).toEqual(customChatBox({ left: 40, top: 12, width: 400, height: 500 }));
    expect(chatBoxRect(chat.presets[0]?.box ?? customChatBox({ left: 0, top: 0, width: 16, height: 16 })).left).toBe(40);
    const savedChat = layouts.screen().layout?.widgets.find((widget) => widget.id === chatWidget.id);
    expect(savedChat?.transform).toMatchObject(moved);
    expect(savedChat?.shared).toBe(true);

    const spoken = { x: 100, y: 40, width: 800, height: 160, rotation: 0 };
    await layouts.commitWidget(speechWidget.id, spoken);
    expect(speech.cardX).toBe(cardPercentsFromSpeech(spoken).cardX);
    expect(speech.cardY).toBe(cardPercentsFromSpeech(spoken).cardY);
    expect(speech.cardWidth).toBe(cardPercentsFromSpeech(spoken).cardWidth);
    expect(layouts.screen().layout?.widgets.find((widget) => widget.id === speechWidget.id)?.transform).toMatchObject(spoken);
    await layouts.commitWidget(speechWidget.id, { ...spoken, rotation: 12 });
    await layouts.followSpeech();
    expect(layouts.screen().layout?.widgets.find((widget) => widget.id === speechWidget.id)?.transform.rotation).toBe(12);

    const untouched = fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8");
    await expect(layouts.commitWidget(alertsWidget.id, { x: 10, y: 10, width: 100, height: 100, rotation: 0 })).rejects.toThrow(/full canvas/);
    expect(fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8")).toBe(untouched);

    const turned = { ...moved, rotation: 15 };
    await layouts.commitWidget(chatWidget.id, turned);
    expect(layouts.screen().layout?.widgets.find((widget) => widget.id === chatWidget.id)?.transform.rotation).toBe(15);
    expect(chat.presets[0]?.box).toEqual(customChatBox({ left: 40, top: 12, width: 400, height: 500 }));

    await layouts.patchPresence(chatWidget.id, { locked: true });
    await expect(layouts.commitWidget(chatWidget.id, { ...turned, x: 80 })).rejects.toThrow(/Unlock/);
    await layouts.patchPresence(chatWidget.id, { locked: false });
    await layouts.patchPresence(alertsWidget.id, { locked: false, hidden: true });
    const hiddenAlerts = layouts.screen().layout?.widgets.find((widget) => widget.id === alertsWidget.id);
    expect(hiddenAlerts?.locked).toBe(true);
    expect(hiddenAlerts?.hidden).toBe(true);
    const shell = buildLayoutShell({ alertsHtml: "<p>alerts</p>", message: { type: "layout", transition: "cut", layout: layouts.screen().layout! } });
    expect(shell).toContain('class="alerts-hidden"');

    const order = reorderZ(
      (layouts.screen().layout?.widgets ?? []).map((widget) => ({ id: widget.id, z: widget.z })),
      chatWidget.id,
      "front",
    );
    await layouts.saveStack(order);
    const stacked = layouts.screen().layout?.widgets ?? [];
    expect(Math.max(...stacked.map((widget) => widget.z))).toBe(stacked.find((widget) => widget.id === chatWidget.id)?.z);

    await layouts.setCanvas({ snap: false, guides: false });
    expect(layouts.screen().layout?.snap).toBe(false);
    expect(layouts.screen().layout?.guides).toBe(false);
    expect(() => layouts.duplicate(chatWidget.id)).toThrow(DUPLICATE_REFUSAL);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("overlay resolution", () => {
  const adopted = buildAdoptedLayout({
    presetId: "default",
    chatRect: { left: 1632, top: 0, width: 288, height: 1080 },
    cardX: 50,
    cardY: 8,
    cardWidth: 70,
  });

  it("offers every common size inside the canvas limits", () => {
    expect(CANVAS_RESOLUTIONS.map((item) => item.id)).toEqual([
      "3840x2160",
      "2560x1440",
      "1920x1080",
      "1600x900",
      "1280x720",
      "1024x576",
      "854x480",
      "640x360",
      "2160x3840",
      "1440x2560",
      "1080x1920",
      "720x1280",
    ]);
    for (const item of CANVAS_RESOLUTIONS) {
      expect(readCanvasSize(item.width, item.height)).toEqual({ width: item.width, height: item.height });
    }
    expect(CUSTOM_RESOLUTION).toBe("custom");
  });

  it("scales one layout to 4K, keeps pixels at 480p, and leaves the other layout alone", () => {
    const copied = duplicateLayout(adopted, "main");
    const otherId = copied.layouts.find((layout) => layout.id !== "main")?.id;
    if (!otherId) throw new Error("missing copy");
    const sharedChat = copied.sharedWidgets.find((widget) => widget.type === "builtin.chat");
    if (!sharedChat) throw new Error("missing chat");

    const fourK = resizeLayoutCanvas(copied, "main", { width: 3840, height: 2160 }, { fit: "scale" });
    const main = resolveLayout(fourK, "main");
    const other = resolveLayout(fourK, otherId);
    const chat = main?.widgets.find((widget) => widget.type === "builtin.chat");
    const alerts = main?.widgets.find((widget) => widget.type === "builtin.alerts");
    expect(main).toMatchObject({ width: 3840, height: 2160 });
    expect(chat?.transform).toMatchObject({ x: 3264, y: 0, width: 576, height: 2160, rotation: 0 });
    expect(alerts?.transform).toEqual({ x: 0, y: 0, width: 3840, height: 2160, rotation: 0 });
    expect(other).toMatchObject({ width: 1920, height: 1080 });
    expect(other?.widgets.find((widget) => widget.type === "builtin.chat")?.transform).toMatchObject({
      x: 1632, width: 288, height: 1080,
    });
    expect(other?.widgets.find((widget) => widget.type === "builtin.alerts")?.transform).toEqual({
      x: 0, y: 0, width: 1920, height: 1080, rotation: 0,
    });
    expect(fourK.sharedWidgets.find((widget) => widget.id === sharedChat.id)?.transform).toEqual(sharedChat.transform);
    expect(fourK.layouts.find((layout) => layout.id === "main")?.overrides.some((item) => item.id === sharedChat.id)).toBe(true);
    expect(fourK.layouts.find((layout) => layout.id === otherId)?.overrides).toEqual([]);

    const custom = resizeLayoutCanvas(fourK, otherId, readCanvasSize("1600", "900"), { fit: "keep" });
    expect(resolveLayout(custom, otherId)).toMatchObject({ width: 1600, height: 900 });
    expect(resolveLayout(custom, "main")).toMatchObject({ width: 3840, height: 2160 });
    const keptOnCustom = resolveLayout(custom, otherId)?.widgets.find((widget) => widget.type === "builtin.chat")?.transform;
    expect(keptOnCustom).toMatchObject({ x: 1360, y: 0, width: 240, height: 900 });
    expect(keptOnCustom && keptOnCustom.x + keptOnCustom.width).toBeLessThanOrEqual(1600);
    expect(keptOnCustom && keptOnCustom.y + keptOnCustom.height).toBeLessThanOrEqual(900);

    const sd = resizeLayoutCanvas(copied, "main", { width: 854, height: 480 }, { fit: "scale" });
    const sdChat = resolveLayout(sd, "main")?.widgets.find((widget) => widget.type === "builtin.chat");
    expect(sdChat?.transform).toMatchObject({ x: 726, y: 0, width: 128, height: 480 });
    expect(resolveLayout(sd, "main")?.widgets.find((widget) => widget.type === "builtin.alerts")?.transform).toEqual({
      x: 0, y: 0, width: 854, height: 480, rotation: 0,
    });
    const kept = resizeLayoutCanvas(copied, "main", { width: 854, height: 480 }, { fit: "keep" });
    const keptChat = resolveLayout(kept, "main")?.widgets.find((widget) => widget.type === "builtin.chat");
    expect(keptChat?.transform).toMatchObject({ x: 726, y: 0, width: 128, height: 480 });
    expect((keptChat?.transform.x ?? 0) + (keptChat?.transform.width ?? 0)).toBeLessThanOrEqual(854);
    expect((keptChat?.transform.y ?? 0) + (keptChat?.transform.height ?? 0)).toBeLessThanOrEqual(480);
    expect(resolveLayout(kept, otherId)?.widgets.find((widget) => widget.type === "builtin.chat")?.transform.height).toBe(1080);
    expect(() => resizeLayoutCanvas(copied, "main", { width: 100, height: 100 }, { fit: "scale" })).toThrow(/360 to 3840/);
  });

  it("lands every widget on the canvas, and does not stretch a landscape to portrait scale", () => {
    const hd = { width: 1920, height: 1080 };
    const shoutout = { type: "builtin.shoutout", transform: { x: 1200, y: 600, width: 640, height: 420, rotation: 0 } };
    const label = { type: "builtin.label", transform: { x: 40, y: 40, width: 480, height: 80, rotation: 0 } };
    const chat = { type: "builtin.chat", transform: { x: 1632, y: 0, width: 288, height: 1080, rotation: 0 } };
    const onCanvas = (box: { x: number; y: number; width: number; height: number }, canvas: { width: number; height: number }) => {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(canvas.width);
      expect(box.y + box.height).toBeLessThanOrEqual(canvas.height);
    };
    const sameShape = (box: { width: number; height: number }, original: { width: number; height: number }) => {
      expect(box.width / box.height).toBeCloseTo(original.width / original.height, 1);
    };

    const hd720 = { width: 1280, height: 720 };
    for (const widget of [shoutout, label, chat]) {
      const scaled = scaledTransform(widget, hd, hd720);
      onCanvas(scaled, hd720);
      sameShape(scaled, widget.transform);
    }

    const sd = { width: 854, height: 480 };
    const kept = keptPixels(shoutout, sd);
    onCanvas(kept, sd);
    sameShape(kept, shoutout.transform);
    expect(kept).toMatchObject({ width: 640, height: 420 });

    const portrait = { width: 1080, height: 1920 };
    const fitted = scaledTransform(shoutout, hd, portrait);
    onCanvas(fitted, portrait);
    sameShape(fitted, shoutout.transform);
    expect(fitted).toMatchObject({ width: 640, height: 420 });

    const back = scaledTransform({ type: shoutout.type, transform: fitted }, portrait, hd);
    onCanvas(back, hd);
    sameShape(back, shoutout.transform);

    const hung = scaledTransform(
      { type: "builtin.shoutout", transform: { x: 1463, y: 200, width: 707, height: 400, rotation: 0 } },
      hd,
      hd,
    );
    onCanvas(hung, hd);
  });

  it("records a resolution change so undo restores the previous canvas", () => {
    const before = canvasSnapshot(resolveLayout(adopted, "main")!);
    const next = resizeLayoutCanvas(adopted, "main", { width: 1280, height: 720 }, { fit: "scale" });
    const after = canvasSnapshot(resolveLayout(next, "main")!);
    const history = recordEdit(emptyHistory(), { kind: "canvas", before, after });
    const undone = undoEdit(history);
    expect(undone.edit).toMatchObject({ kind: "canvas" });
    if (undone.edit?.kind !== "canvas") throw new Error("missing canvas edit");
    const restored = resizeLayoutCanvas(next, "main", { width: undone.edit.before.width, height: undone.edit.before.height }, {
      widgets: undone.edit.before.widgets,
    });
    expect(resolveLayout(restored, "main")).toMatchObject({ width: 1920, height: 1080 });
    expect(resolveLayout(restored, "main")?.widgets.find((widget) => widget.type === "builtin.chat")?.transform).toMatchObject({
      x: 1632, width: 288, height: 1080,
    });
  });

  it("saves a 480p layout to disk, scales chat, and does not resize the other layout", async () => {
    const dir = tempDir("cleric-layout-resolution-");
    const guard = new ConfigGuard();
    let chat = normalizeChatOverlayFile(undefined);
    let speech = normalizeBuiltinTts(null);
    const broadcasts: unknown[] = [];
    const layouts = new OverlayLayouts({
      dir,
      guard,
      broadcast: (frame) => broadcasts.push(frame),
      preview: () => undefined,
      sendTo: () => undefined,
      chatFile: () => chat,
      writeChat: async (file) => {
        chat = file;
        return file;
      },
      speech: () => speech,
      writeSpeech: async (patch) => {
        speech = { ...speech, ...patch };
      },
      pushSpeechStyle: () => undefined,
    });
    await layouts.adopt("default");
    await layouts.copyLayout();
    const beforeSpeech = { cardX: speech.cardX, cardY: speech.cardY, cardWidth: speech.cardWidth };
    broadcasts.length = 0;
    const screen = await layouts.setCanvas({ width: 854, height: 480, fit: "scale" });
    expect(screen.layout).toMatchObject({ width: 854, height: 480 });
    const chatWidget = screen.layout?.widgets.find((widget) => widget.type === "builtin.chat");
    const alertsWidget = screen.layout?.widgets.find((widget) => widget.type === "builtin.alerts");
    expect(chatWidget?.transform).toMatchObject({ x: 726, width: 128, height: 480 });
    expect(alertsWidget?.transform).toEqual({ x: 0, y: 0, width: 854, height: 480, rotation: 0 });
    expect(chat.presets[0]?.box).toMatchObject({ preset: "custom", unit: "px", x: 726, width: 128, height: 480 });
    const disk = JSON.parse(fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8")) as {
      layouts: { id: string; width: number; height: number }[];
    };
    const copy = disk.layouts.find((layout) => layout.id !== "main");
    expect(copy).toMatchObject({ width: 1920, height: 1080 });
    expect(JSON.stringify(broadcasts.at(-1))).toContain('"width":854');
    expect(JSON.stringify(broadcasts.at(-1))).toContain('"height":480');
    const page = buildLayoutShell({
      alertsHtml: "<p>alerts</p>",
      message: { type: "layout", transition: "cut", layout: screen.layout! },
    });
    expect(page).toContain("width: 854px");
    expect(page).toContain("height: 480px");
    await expect(layouts.setCanvas({ width: 100, height: 480, fit: "keep" })).rejects.toThrow(/360 to 3840/);
    expect(layouts.screen().layout).toMatchObject({ width: 854, height: 480 });
    const kept = await layouts.setCanvas({ width: 1280, height: 720, fit: "keep" });
    expect(kept.layout?.widgets.find((widget) => widget.type === "builtin.chat")?.transform).toMatchObject({
      x: 726, width: 128, height: 480,
    });
    expect(speech.cardX === beforeSpeech.cardX && speech.cardWidth === beforeSpeech.cardWidth).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
