import path from "node:path";
import { defaultConfigGuard, type ConfigGuard } from "../shared/config-guard";
import { normalizeOverlayLayout, type OverlayLayoutFile } from "../shared/overlay-layout";
import { writePrivateJson } from "../shared/private-file";

/**
 * Read and save `overlay-layout.json` beside the other config files.
 * Nothing in the running desk calls this yet. A missing file stays missing,
 * and `GET /overlay` keeps serving the page it serves today.
 */

const USING = "the current overlay";

export function overlayLayoutPath(dir: string): string {
  return path.join(dir, "overlay-layout.json");
}

export type OverlayLayoutLoad =
  | { status: "missing" }
  | { status: "ready"; file: OverlayLayoutFile }
  | { status: "refused"; notice: string };

export function readOverlayLayout(dir: string, guard: ConfigGuard = defaultConfigGuard): OverlayLayoutLoad {
  const file = overlayLayoutPath(dir);
  const read = guard.readUserJson(file, { using: USING });
  if (read.kind === "missing") return { status: "missing" };
  if (read.kind !== "ok") return { status: "refused", notice: read.notice };
  const normalized = normalizeOverlayLayout(read.value);
  if (!normalized.ok) {
    guard.protectFile(file, normalized.message);
    return { status: "refused", notice: normalized.message };
  }
  return { status: "ready", file: normalized.file };
}

export async function saveOverlayLayout(
  dir: string,
  value: unknown,
  guard: ConfigGuard = defaultConfigGuard,
): Promise<OverlayLayoutFile> {
  const file = overlayLayoutPath(dir);
  guard.assertCanReplace(file);
  const current = guard.readUserJson(file, { using: USING });
  if (current.kind === "blocked") throw new Error(current.notice);
  if (current.kind === "ok") {
    const onDisk = normalizeOverlayLayout(current.value);
    if (!onDisk.ok) {
      guard.protectFile(file, onDisk.message);
      throw new Error(onDisk.message);
    }
  }
  const next = normalizeOverlayLayout(value);
  if (!next.ok) throw new Error(next.message);
  await writePrivateJson(file, next.file);
  guard.markReplaced(file);
  return next.file;
}
