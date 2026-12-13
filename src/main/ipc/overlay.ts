import fs from "node:fs";
import { asRecord } from "../../shared/record";
import { isPreviewTestKind } from "../../shared/overlay-preview";
import { MAX_WIDGETS, type LayoutWidget, type OverlayCanvasPatch, type WidgetTransform } from "../../shared/overlay-layout";
import { LAYOUT_ZIP_BYTES, WIDGET_ZIP_BYTES } from "../../shared/widget-package";
import type { WindowIpc } from "./types";
import { guard, handled } from "./guard";

/** Overlay layout, packages, fonts, and the OBS connection. */
export function registerOverlayIpc(deps: WindowIpc): void {
  const { ipc, dialog, runtime } = deps;
  const on = handled(ipc);
  on("app:overlay-layout-state", () => runtime.overlayLayoutState());
  ipc.handle("app:overlay-layout-adopt", (_event, presetId: unknown) =>
    guard(() => {
      if (typeof presetId !== "string" || !presetId.trim()) throw new Error("Pick a chat preset first.");
      return runtime.adoptOverlayLayout(presetId);
    }),
  );
  on("app:overlay-layout-screen", () => runtime.overlayLayoutScreen());
  ipc.handle("app:overlay-layout-commit", (_event, widgetId: unknown, transform: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
      return runtime.commitOverlayWidget(widgetId, asWidgetTransform(transform));
    }),
  );
  ipc.handle("app:overlay-layout-preview", (_event, widgetId: unknown, transform: unknown, live: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
      runtime.previewOverlayWidget(widgetId, asWidgetTransform(transform), live === true);
    }),
  );
  on("app:overlay-layout-settle", () => {
    runtime.settleOverlayDrag();
  });
  ipc.handle("app:overlay-layout-presence", (_event, widgetId: unknown, patch: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
      const row = asRecord(patch) ?? {};
      return runtime.patchOverlayWidget(widgetId, {
        locked: typeof row.locked === "boolean" ? row.locked : undefined,
        hidden: typeof row.hidden === "boolean" ? row.hidden : undefined,
      });
    }),
  );
  ipc.handle("app:overlay-layout-stack", (_event, order: unknown) =>
    guard(() => runtime.saveOverlayStack(asStack(order))),
  );
  ipc.handle("app:overlay-layout-canvas", (_event, patch: unknown) =>
    guard(() => runtime.setOverlayCanvas(asCanvasPatch(patch))),
  );
  ipc.handle("app:overlay-layout-duplicate", (_event, widgetId: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
      return runtime.duplicateOverlayWidget(widgetId);
    }),
  );
  ipc.handle("app:overlay-layout-add", (_event, type: unknown) =>
    guard(() => {
      if (typeof type !== "string") throw new Error("That widget is not in this library.");
      return runtime.addOverlayWidget(type);
    }),
  );
  ipc.handle("app:overlay-layout-remove", (_event, widgetId: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
      return runtime.removeOverlayWidget(widgetId);
    }),
  );
  ipc.handle("app:overlay-layout-restore", (_event, widget: unknown) =>
    guard(() => runtime.restoreOverlayWidget(asLayoutWidget(widget))),
  );
  ipc.handle("app:overlay-layout-settings", (_event, widgetId: unknown, settings: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
      const row = asRecord(settings);
      if (!row) throw new Error("Those settings could not be saved.");
      return runtime.saveOverlayWidgetSettings(widgetId, row);
    }),
  );
  ipc.handle("app:overlay-layout-goal-reset", (_event, widgetId: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not a goal.");
      return runtime.resetOverlayGoal(widgetId);
    }),
  );
  ipc.handle("app:overlay-layout-timer", (_event, widgetId: unknown, command: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That timer is not on this layout.");
      if (command !== "start" && command !== "pause" && command !== "reset") throw new Error("That timer command is not available.");
      runtime.commandOverlayTimer(widgetId, command);
    }),
  );
  ipc.handle("app:overlay-layout-preview-test", (_event, kind: unknown, onStream: unknown) =>
    guard(() => {
      if (typeof kind !== "string" || !isPreviewTestKind(kind)) throw new Error("That preview is not available.");
      runtime.previewOverlayTest(kind, onStream === true);
    }),
  );
  ipc.handle("app:overlay-preview-audio", (_event, on: unknown) =>
    guard(() => {
      runtime.previewOverlayAudio(on === true);
    }),
  );
  ipc.handle("app:overlay-widget-button", (_event, widgetId: unknown, fieldId: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
      if (typeof fieldId !== "string") throw new Error("That button is not on this widget.");
      runtime.pressOverlayWidgetButton(widgetId, fieldId);
    }),
  );
  ipc.handle("app:overlay-widget-logs", () =>
    guard(() => runtime.overlayWidgetLogs()),
  );
  ipc.handle("app:fonts", () => guard(() => runtime.listFonts()));
  ipc.handle("app:font-install", () =>
    guard(async () => {
      const result = await dialog.showOpenDialog({
        title: "Add a font",
        properties: ["openFile"],
        filters: [{ name: "Font", extensions: ["ttf", "otf", "woff", "woff2"] }],
      });
      if (result.canceled) return null;
      const file = result.filePaths[0];
      if (!file) return null;
      return runtime.installFont(file);
    }),
  );
  ipc.handle("app:overlay-layout-media", (_event, kind: unknown) =>
    guard(async () => {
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
    }),
  );
  ipc.handle("app:overlay-package-file", () =>
    guard(async () => {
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
    }),
  );
  ipc.handle("app:overlay-package-folder", () =>
    guard(async () => {
      const result = await dialog.showOpenDialog({
        title: "Import a package folder",
        properties: ["openDirectory"],
      });
      if (result.canceled) return null;
      const folder = result.filePaths[0];
      if (!folder) return null;
      return runtime.inspectOverlayPackageDirectory(folder);
    }),
  );
  ipc.handle("app:overlay-package-url", (_event, url: unknown, digest: unknown) =>
    guard(() => {
      if (typeof url !== "string" || typeof digest !== "string") throw new Error("Paste an https URL and its sha256.");
      return runtime.inspectOverlayPackageUrl(url, digest);
    }),
  );
  ipc.handle("app:overlay-registry-check", () => guard(() => runtime.checkOverlayRegistries()));
  ipc.handle("app:overlay-registry-review", (_event, packageId: unknown) =>
    guard(() => {
      if (typeof packageId !== "string" || !packageId) throw new Error("Check for updates before installing one.");
      return runtime.reviewOverlayRegistryPackage(packageId);
    }),
  );
  ipc.handle("app:overlay-package-accept", (_event, token: unknown, acknowledged: unknown) =>
    guard(() => {
      if (typeof token !== "string" || !token) throw new Error("That package is no longer waiting.");
      return runtime.acceptOverlayPackage(token, acknowledged === true);
    }),
  );
  ipc.handle("app:overlay-package-cancel", (_event, token: unknown) =>
    guard(() => {
      if (typeof token !== "string" || !token) return;
      runtime.cancelOverlayPackage(token);
    }),
  );
  ipc.handle("app:overlay-package-add", (_event, packageId: unknown, version: unknown) =>
    guard(() => {
      if (typeof packageId !== "string" || typeof version !== "string") throw new Error("That package is not installed.");
      return runtime.addOverlayPackage(packageId, version);
    }),
  );
  ipc.handle("app:overlay-package-export-widget", (_event, widgetId: unknown) =>
    guard(async () => {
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
    }),
  );
  ipc.handle("app:overlay-package-export-fonts", () =>
    guard(() => runtime.layoutExportFonts()),
  );
  ipc.handle("app:overlay-package-export-layout", (_event, includeFonts: unknown) =>
    guard(async () => {
      const packed = await runtime.exportOverlayLayoutPackage(includeFonts === true);
      const result = await dialog.showSaveDialog({
        title: "Export layout",
        defaultPath: packed.name,
        filters: [{ name: "Layout package", extensions: ["sc-layout"] }],
      });
      if (result.canceled || !result.filePath) return null;
      await fs.promises.writeFile(result.filePath, packed.bytes);
      return { saved: true };
    }),
  );
  ipc.handle("app:overlay-layout-show", (_event, layoutId: unknown) =>
    guard(() => {
      if (typeof layoutId !== "string" || !layoutId.trim()) throw new Error("That layout is not in this file.");
      return runtime.showOverlayLayout(layoutId);
    }),
  );
  on("app:overlay-layout-copy", () => runtime.copyOverlayLayout());
  ipc.handle("app:overlay-layout-scenes", (_event, patch: unknown) =>
    guard(() => runtime.saveOverlayScenes(asScenes(patch))),
  );
  ipc.handle("app:overlay-layout-primary", (_event, layoutId: unknown, platform: unknown) =>
    guard(() => {
      if (typeof layoutId !== "string" || !layoutId.trim()) throw new Error("That layout is not in this file.");
      const primary = platform === "youtube" || platform === "kick" ? platform : "twitch";
      return runtime.setOverlayPrimary(layoutId, primary);
    }),
  );
  ipc.handle("app:overlay-layout-everywhere", (_event, widgetId: unknown) =>
    guard(() => {
      if (typeof widgetId !== "string" || !widgetId.trim()) throw new Error("That widget is not on this layout.");
      return runtime.useOverlayPositionEverywhere(widgetId);
    }),
  );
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
