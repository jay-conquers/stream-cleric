/**
 * The layout of the provisioned Python tree.
 *
 * The pinned CPython standalone archive unpacks into `<env>/python/`, so the
 * interpreter and its site-packages live one level below the environment root.
 * The runtime finds the interpreter here and the execstack repair finds the
 * installed libraries here; one module owns the shape so the two cannot drift.
 */

import path from "node:path";

/** The Python tree inside the provisioned environment (`<env>/python`). */
export const WHISPER_PYTHON_DIR = "python";

/** The interpreter, relative to the provisioned environment root. */
export function whisperPythonRelative(platform: NodeJS.Platform): string {
  return platform === "win32" ? path.join(WHISPER_PYTHON_DIR, "python.exe") : path.join(WHISPER_PYTHON_DIR, "bin", "python3");
}

/** `site-packages`, relative to the provisioned environment root. */
export function whisperSitePackagesRelative(platform: NodeJS.Platform, pythonVersion: string): string {
  if (platform === "win32") return path.join(WHISPER_PYTHON_DIR, "Lib", "site-packages");
  const [major, minor] = pythonVersion.split(".");
  return path.join(WHISPER_PYTHON_DIR, "lib", `python${major}.${minor}`, "site-packages");
}
