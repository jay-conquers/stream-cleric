import fs from "node:fs";
import { asRecord } from "../../shared/record";
import { isPreviewTestKind } from "../../shared/overlay-preview";
import { MAX_WIDGETS, type LayoutWidget, type OverlayCanvasPatch, type WidgetTransform } from "../../shared/overlay-layout";
import { LAYOUT_ZIP_BYTES, WIDGET_ZIP_BYTES } from "../../shared/widget-package";
import type { WindowIpc } from "./types";
import { handled } from "./guard";

/** Overlay layout, packages, fonts, and the OBS connection. */
export function registerOverlayIpc(deps: WindowIpc): void {
  const { ipc, dialog, runtime } = deps;
  const on = handled(ipc);
  on("app:overlay-layout-state", () => runtime.overlayLayoutState());
  on("app:overlay-layout-adopt", (presetId) => {
    if (typeof presetId !== "string" || !presetId.trim()) throw new Error("Pick a chat preset first.");
    return runtime.adoptOverlayLayout(presetId);
  });
  on("app:overlay-layout-screen", () => runtime.overlayLayoutScreen());
  on("app:overlay-layout-commit", (widgetId, transform) => {
    if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
    return runtime.commitOverlayWidget(widgetId, asWidgetTransform(transform));
  });
  on("app:overlay-layout-preview", (widgetId, transform, live) => {
    if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
    runtime.previewOverlayWidget(widgetId, asWidgetTransform(transform), live === true);
  });
  on("app:overlay-layout-settle", () => {
    runtime.settleOverlayDrag();
  });
  on("app:overlay-layout-presence", (widgetId, patch) => {
    if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
    const row = asRecord(patch) ?? {};
    return runtime.patchOverlayWidget(widgetId, {
      locked: typeof row.locked === "boolean" ? row.locked : undefined,
      hidden: typeof row.hidden === "boolean" ? row.hidden : undefined,
    });
  });
  on("app:overlay-layout-stack", (order) => runtime.saveOverlayStack(asStack(order)));
  on("app:overlay-layout-canvas", (patch) => runtime.setOverlayCanvas(asCanvasPatch(patch)));
  on("app:overlay-layout-duplicate", (widgetId) => {
    if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
    return runtime.duplicateOverlayWidget(widgetId);
  });
  on("app:overlay-layout-add", (type) => {
    if (typeof type !== "string") throw new Error("That widget is not in this library.");
    return runtime.addOverlayWidget(type);
  });
  on("app:overlay-layout-remove", (widgetId) => {
    if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
    return runtime.removeOverlayWidget(widgetId);
  });
  on("app:overlay-layout-restore", (widget) => runtime.restoreOverlayWidget(asLayoutWidget(widget)));
  on("app:overlay-layout-settings", (widgetId, settings) => {
    if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
    const row = asRecord(settings);
    if (!row) throw new Error("Those settings could not be saved.");
    return runtime.saveOverlayWidgetSettings(widgetId, row);
  });
  on("app:overlay-layout-goal-reset", (widgetId) => {
    if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not a goal.");
    return runtime.resetOverlayGoal(widgetId);
  });
  on("app:overlay-layout-timer", (widgetId, command) => {
    if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That timer is not on this layout.");
    if (command !== "start" && command !== "pause" && command !== "reset") throw new Error("That timer command is not available.");
    runtime.commandOverlayTimer(widgetId, command);
  });
  on("app:overlay-layout-preview-test", (kind, onStream) => {
    if (typeof kind !== "string" || !isPreviewTestKind(kind)) throw new Error("That preview is not available.");
    runtime.previewOverlayTest(kind, onStream === true);
  });
  on("app:overlay-preview-audio", (on) => {
    runtime.previewOverlayAudio(on === true);
  });
  on("app:overlay-widget-button", (widgetId, fieldId) => {
    if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
    if (typeof fieldId !== "string") throw new Error("That button is not on this widget.");
    runtime.pressOverlayWidgetButton(widgetId, fieldId);
  });
  on("app:overlay-widget-logs", () => runtime.overlayWidgetLogs());
  on("app:fonts", () => runtime.listFonts());
  on("app:font-install", async () => {
    const result = await dialog.showOpenDialog({
      title: "Add a font",
      properties: ["openFile"],
      filters: [{ name: "Font", extensions: ["ttf", "otf", "woff", "woff2"] }],
    });
    if (result.canceled) return null;
    const file = result.filePaths[0];
    if (!file) return null;
    return runtime.installFont(file);
  });
  on("app:overlay-layout-media", async (kind) => {
    if (kind !== "image" && kind !== "video" && kind !== "sound") throw new Error("Choose an image, a video, or a sound.");
    const result = await dialog.showOpenDialog({
      title: kind === "image" ? "Choose an image" : kind === "video" ? "Choose a video" : "Choose a sound",
      properties: ["openFile"],
      filters: kind === "image"
        ? [{ name: "Image", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }]
        : kind === "video"
          ? [{ name: "Video", extensions: ["mp4", "webm"] }]
          : [{ name: "Sound", extensions: ["mp3", "ogg", "wav"] }],
    });
    if (result.canceled) return null;
    const file = result.filePaths[0];
    if (!file) return null;
    const mediaId = await runtime.importOverlayMedia(file, kind);
    return { mediaId };
  });
  on("app:overlay-package-file", async () => {
    const result = await dialog.showOpenDialog({
      title: "Import a package",
      properties: ["openFile"],
      filters: [{ name: "Stream Cleric package", extensions: ["sc-widget", "sc-layout"] }],
    });
    if (result.canceled) return null;
    const file = result.filePaths[0];
    if (!file) return null;
    const kind = file.toLowerCase().endsWith(".sc-layout") ? "layout" : "widget";
    // The size is judged from the stat, so an oversized package is refused
    // before its bytes are read into memory.
    const limit = kind === "layout" ? LAYOUT_ZIP_BYTES : WIDGET_ZIP_BYTES;
    const stat = await fs.promises.stat(file);
    if (!stat.isFile()) throw new Error("That package could not be read.");
    if (stat.size > limit) throw new Error(`That package is ${stat.size} bytes. The limit is ${limit} bytes.`);
    const bytes = await fs.promises.readFile(file);
    return runtime.inspectOverlayPackageBytes(bytes, kind);
  });
  on("app:overlay-package-folder", async () => {
    const result = await dialog.showOpenDialog({
      title: "Import a package folder",
      properties: ["openDirectory"],
    });
    if (result.canceled) return null;
    const folder = result.filePaths[0];
    if (!folder) return null;
    return runtime.inspectOverlayPackageDirectory(folder);
  });
  on("app:overlay-package-url", (url, digest) => {
    if (typeof url !== "string" || typeof digest !== "string") throw new Error("Paste an https URL and its sha256.");
    return runtime.inspectOverlayPackageUrl(url, digest);
  });
  on("app:overlay-registry-check", () => runtime.checkOverlayRegistries());
  on("app:overlay-registry-review", (packageId) => {
    if (typeof packageId !== "string" || !packageId) throw new Error("Check for updates before installing one.");
    return runtime.reviewOverlayRegistryPackage(packageId);
  });
  on("app:overlay-package-accept", (token, acknowledged) => {
    if (typeof token !== "string" || !token) throw new Error("That package is no longer waiting.");
    return runtime.acceptOverlayPackage(token, acknowledged === true);
  });
  on("app:overlay-package-cancel", (token) => {
    if (typeof token !== "string" || !token) return;
    runtime.cancelOverlayPackage(token);
  });
  on("app:overlay-package-add", (packageId, version) => {
    if (typeof packageId !== "string" || typeof version !== "string") throw new Error("That package is not installed.");
    return runtime.addOverlayPackage(packageId, version);
  });
  on("app:overlay-package-export-widget", async (widgetId) => {
    if (typeof widgetId !== "string" || !widgetId) throw new Error("That widget is not a package.");
    const packed = await runtime.exportOverlayWidgetPackage(widgetId);
    const result = await dialog.showSaveDialog({
      title: "Export widget",
      defaultPath: packed.name,
      filters: [{ name: "Widget package", extensions: ["sc-widget"] }],
    });
    if (result.canceled || !result.filePath) return null;
    await fs.promises.writeFile(result.filePath, packed.bytes);
    return { saved: true };
  });
  on("app:overlay-package-export-fonts", () => runtime.layoutExportFonts());
  on("app:overlay-package-export-layout", async (includeFonts) => {
    const packed = await runtime.exportOverlayLayoutPackage(includeFonts === true);
    const result = await dialog.showSaveDialog({
      title: "Export layout",
      defaultPath: packed.name,
      filters: [{ name: "Layout package", extensions: ["sc-layout"] }],
    });
    if (result.canceled || !result.filePath) return null;
    await fs.promises.writeFile(result.filePath, packed.bytes);
    return { saved: true };
  });
  on("app:overlay-layout-show", (layoutId) => {
    if (typeof layoutId !== "string" || !layoutId.trim()) throw new Error("That layout is not in this file.");
    return runtime.showOverlayLayout(layoutId);
  });
  on("app:overlay-layout-copy", () => runtime.copyOverlayLayout());
  on("app:overlay-keyed-urls", () => runtime.overlayKeyedUrls());
  on("app:overlay-auth-rotate", () => runtime.rotateOverlayAuth());
  on("app:overlay-layout-scenes", (patch) => runtime.saveOverlayScenes(asScenes(patch)));
  on("app:overlay-layout-primary", (layoutId, platform) => {
    if (typeof layoutId !== "string" || !layoutId.trim()) throw new Error("That layout is not in this file.");
    const primary = platform === "youtube" || platform === "kick" || platform === "rumble" ? platform : "twitch";
    return runtime.setOverlayPrimary(layoutId, primary);
  });
  on("app:overlay-layout-everywhere", (widgetId) => {
    if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
    return runtime.useOverlayPositionEverywhere(widgetId);
  });
  on("app:obs-connection", () => runtime.obsConnection());
  on("app:obs-connection-save", (patch) => runtime.saveObsConnection(asObsPatch(patch)));
}

function asScenes(value: unknown): { defaultLayoutId?: string; transition?: "cut" | "fade"; fadeMs?: number; map?: { sceneUuid: string; sceneName: string; layoutId: string }[] } {
  const row = asRecord(value) ?? {};
  const transition = row.transition === "fade" ? "fade" : row.transition === "cut" ? "cut" : undefined;
  const fadeMs = typeof row.fadeMs === "number" && Number.isFinite(row.fadeMs) ? row.fadeMs : undefined;
  const defaultLayoutId = typeof row.defaultLayoutId === "string" ? row.defaultLayoutId : undefined;
  if (!Array.isArray(row.map)) return { defaultLayoutId, transition, fadeMs };
  const map = row.map.map((item) => {
    const entry = asRecord(item);
    if (!entry || typeof entry.sceneUuid !== "string" || typeof entry.layoutId !== "string") throw new Error("That scene is not on the list.");
    return {
      sceneUuid: entry.sceneUuid,
      sceneName: typeof entry.sceneName === "string" ? entry.sceneName : "",
      layoutId: entry.layoutId,
    };
  });
  return { defaultLayoutId, transition, fadeMs, map };
}

function asObsPatch(value: unknown): { host?: string; port?: number; password?: string; connect?: boolean; allowRemote?: boolean } {
  const row = asRecord(value) ?? {};
  return {
    host: typeof row.host === "string" ? row.host : undefined,
    port: typeof row.port === "number" && Number.isFinite(row.port) ? row.port : undefined,
    password: typeof row.password === "string" ? row.password : undefined,
    connect: typeof row.connect === "boolean" ? row.connect : undefined,
    allowRemote: typeof row.allowRemote === "boolean" ? row.allowRemote : undefined,
  };
}

function asStack(value: unknown): { id: string; z: number }[] {
  if (!Array.isArray(value)) throw new Error("Missing a layer order.");
  return value.map((item) => {
    const row = asRecord(item);
    if (!row || typeof row.id !== "string" || typeof row.z !== "number" || !Number.isFinite(row.z)) {
      throw new Error("Missing a layer order.");
    }
    return { id: row.id, z: row.z };
  });
}

function asLayoutWidget(value: unknown): LayoutWidget {
  const row = asRecord(value);
  if (!row || typeof row.id !== "string" || typeof row.type !== "string" || typeof row.name !== "string") {
    throw new Error("That widget is not on this layout.");
  }
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    z: typeof row.z === "number" ? row.z : 0,
    locked: row.locked === true,
    hidden: row.hidden === true,
    opacity: typeof row.opacity === "number" ? row.opacity : 1,
    transform: asWidgetTransform(row.transform),
    settings: asRecord(row.settings) ?? {},
    packageId: typeof row.packageId === "string" ? row.packageId : null,
  };
}

function asCanvasPatch(value: unknown): OverlayCanvasPatch {
  const row = asRecord(value) ?? {};
  const width = typeof row.width === "number" && Number.isFinite(row.width) ? row.width : undefined;
  const height = typeof row.height === "number" && Number.isFinite(row.height) ? row.height : undefined;
  const fit = row.fit === "scale" || row.fit === "keep" ? row.fit : undefined;
  return {
    snap: typeof row.snap === "boolean" ? row.snap : undefined,
    guides: typeof row.guides === "boolean" ? row.guides : undefined,
    width,
    height,
    fit,
    widgets: asCanvasWidgets(row.widgets),
  };
}

function asCanvasWidgets(value: unknown): { id: string; transform: WidgetTransform }[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_WIDGETS) throw new Error("Those widget positions could not be saved.");
  return value.map((item) => {
    const row = asRecord(item);
    if (!row || typeof row.id !== "string" || !row.id.trim()) throw new Error("Those widget positions could not be saved.");
    return { id: row.id, transform: asWidgetTransform(row.transform) };
  });
}

function asWidgetTransform(value: unknown): WidgetTransform {
  const row = asRecord(value);
  const num = (key: string): number => {
    const item = row?.[key];
    if (typeof item !== "number" || !Number.isFinite(item)) throw new Error("Missing a position.");
    return item;
  };
  if (!row) throw new Error("Missing a position.");
  return { x: num("x"), y: num("y"), width: num("width"), height: num("height"), rotation: num("rotation") };
}
