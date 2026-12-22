/**
 * The highlights source picker: list the video files in the remembered
 * recordings folder. This module is filesystem-only (no Electron), so the
 * desk's IPC layer and a later headless seam can share it.
 */

import fs from "node:fs";
import path from "node:path";
import { HIGHLIGHTS_VIDEO_EXTENSIONS, type HighlightsSourceFile, type HighlightsSourceListing } from "../../shared/highlights";

/** True when `name` has one of the extensions the source picker lists. */
export function isHighlightsVideo(name: string): boolean {
  const lower = name.toLowerCase();
  return HIGHLIGHTS_VIDEO_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

/** List recordings newest first. A missing folder is a note on the listing, not a thrown error. */
export function listSourceFiles(folder: string): HighlightsSourceListing {
  const trimmed = folder.trim();
  if (!trimmed) return { folder: "", files: [] };
  let names: string[];
  try {
    names = fs.readdirSync(trimmed);
  } catch {
    return { folder: trimmed, files: [], error: "That folder could not be read. Choose it again." };
  }
  const files: HighlightsSourceFile[] = [];
  for (const name of names) {
    if (!isHighlightsVideo(name)) continue;
    const full = path.join(trimmed, name);
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile()) continue;
      files.push({
        name,
        path: full,
        sizeBytes: stat.size,
        modifiedAt: stat.mtimeMs,
        hasSignals: fs.existsSync(`${full}.signals.json`),
      });
    } catch {
      // A file that vanished between the listing and the stat is skipped.
    }
  }
  files.sort((a, b) => b.modifiedAt - a.modifiedAt || a.name.localeCompare(b.name));
  return { folder: trimmed, files };
}
