/**
 * The export bundle (#451). A rendered run's copyable artifacts go into a
 * folder inside the saved export destination, never out of the run directory:
 * the reel, the thumbnail options that exist, and the titling step's title
 * options as plain text. The copy is built in a staging folder and renamed
 * into place, so a failed export leaves no half bundle and nothing in the run
 * directory is moved, changed, or deleted.
 *
 * The bundle is named for the run: the recording's file name and the day the
 * run started, both slugged into one filesystem-safe basename. A name already
 * in the destination is never overwritten; the next free `-2`, `-3`, ...
 * suffix is used instead.
 */

import fs from "node:fs";
import path from "node:path";
import type { HighlightsExportResult, JobManifest } from "../../shared/highlights";
import type { HighlightsProposal } from "../../shared/highlights-proposal";
import { vodThumbnailOptionFileName, type HighlightsReview } from "../../shared/highlights-review";
import { sourceDisplayName } from "./source";

/** The reel's name inside the bundle. The run directory's own name is kept. */
export const HIGHLIGHTS_EXPORT_REEL = "reel.mp4";
/** The title-options text file's name inside the bundle. */
export const HIGHLIGHTS_EXPORT_TITLES = "title-options.txt";
/**
 * The thumbnail option names inside the bundle, in the order they are written.
 * The reel pair keeps today's names; a single-source run's own VOD pair (#912)
 * travels beside it so an export can reproduce both targets.
 */
export const HIGHLIGHTS_EXPORT_THUMBNAILS = ["thumbnail-a.jpg", "thumbnail-b.jpg", "thumbnail-vod-a.jpg", "thumbnail-vod-b.jpg"] as const;
/**
 * The bundle's own record of which run it belongs to (#858). A retry after a
 * post-copy failure uses it to finish recording the SAME bundle instead of
 * minting a suffixed duplicate beside it.
 */
export const HIGHLIGHTS_EXPORT_RUN_FILE = ".streamcleric-run.json";

/** The run-directory thumbnail each bundle thumbnail is copied from. */
const THUMBNAIL_SOURCES: Record<(typeof HIGHLIGHTS_EXPORT_THUMBNAILS)[number], string> = {
  "thumbnail-a.jpg": "option-a.jpg",
  "thumbnail-b.jpg": "option-b.jpg",
  "thumbnail-vod-a.jpg": "vod-option-a.jpg",
  "thumbnail-vod-b.jpg": "vod-option-b.jpg",
};

/** How many collision suffixes are tried before the export gives up. */
const MAX_BUNDLE_SUFFIX = 50;

/**
 * The bundle's base name: the day the run started (UTC, as the app's other
 * dated files use) and the first source's display name, slugged. A multi-source
 * run appends ` +<N-1>` after the slug. A recording with no usable stem still
 * gets a name. `createdAt` is the run's own start time, so the name follows the
 * run rather than the moment of export.
 */
export function exportBasename(manifest: Pick<JobManifest, "createdAt" | "sources">): string {
  const day = new Date(manifest.createdAt).toISOString().slice(0, 10);
  const first = manifest.sources[0]?.source;
  const stem = first ? path.parse(sourceDisplayName(first)).name : "";
  const extra = manifest.sources.length > 1 ? ` +${manifest.sources.length - 1}` : "";
  return `${day}-${slug(stem)}${extra}`;
}

/** The first bundle name in `destination` that is not already taken. */
export function uniqueBundleName(destination: string, base: string): string {
  if (!fs.existsSync(path.join(destination, base))) return base;
  for (let n = 2; n <= MAX_BUNDLE_SUFFIX; n += 1) {
    const candidate = `${base}-${n}`;
    if (!fs.existsSync(path.join(destination, candidate))) return candidate;
  }
  throw new Error("That export name is already taken many times over. Choose another export folder or remove an old bundle.");
}

/**
 * The title-options file's lines. The titling step's saved drafts are the
 * title options, so they are used exactly as the titling step produced them.
 * Only a run with no saved titling draft (picked and titled by hand) falls
 * back to the review's chosen lines, which are the titles the run carries.
 * Repeated lines are kept once, in the order they appear.
 */
export function exportTitleOptions(proposal: HighlightsProposal, review: HighlightsReview): string[] {
  const drafted = proposal.titling?.titles ?? [];
  const source = drafted.length > 0 ? drafted : [review.reelTitleLine, review.vodTitleLine];
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const item of source) {
    const line = item.trim();
    if (!line) continue;
    const key = line.replace(/\s+/g, " ").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(line);
  }
  return lines;
}

export interface ExportBundleInput {
  /** The run's own directory. Read only. */
  runDir: string;
  /** The saved export destination. Must already be a directory. */
  destination: string;
  manifest: Pick<JobManifest, "runId" | "createdAt" | "sources">;
  review: HighlightsReview;
  proposal: HighlightsProposal;
}

/**
 * A bundle in `destination` that carries this run's own marker, or null. Used
 * by a retry to complete the bundle an earlier attempt copied but could not
 * record on the run (#858).
 */
export function findRunBundle(destination: string, runId: string): string | null {
  let names: string[];
  try {
    names = fs.readdirSync(destination);
  } catch {
    return null;
  }
  for (const name of names.sort()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(path.join(destination, name, HIGHLIGHTS_EXPORT_RUN_FILE), "utf8"));
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const row = parsed as Record<string, unknown>;
    if (row.version === 1 && row.runId === runId) return name;
  }
  return null;
}

/**
 * Copy one rendered run's artifacts into a new bundle under the destination.
 * The staging folder is always removed on failure, and the run directory is
 * only ever read.
 */
export async function copyRunBundle(input: ExportBundleInput): Promise<HighlightsExportResult> {
  const { runDir, destination } = input;
  const bundleName = uniqueBundleName(destination, exportBasename(input.manifest));
  const staging = await fs.promises.mkdtemp(path.join(destination, ".streamcleric-export-"));
  try {
    await fs.promises.copyFile(path.join(runDir, HIGHLIGHTS_EXPORT_REEL), path.join(staging, HIGHLIGHTS_EXPORT_REEL), fs.constants.COPYFILE_EXCL);
    for (const bundleNameOfThumb of HIGHLIGHTS_EXPORT_THUMBNAILS) {
      const source = path.join(runDir, "thumbnails", THUMBNAIL_SOURCES[bundleNameOfThumb]);
      if (!fs.existsSync(source)) continue;
      await fs.promises.copyFile(source, path.join(staging, bundleNameOfThumb), fs.constants.COPYFILE_EXCL);
    }
    // Every source's chosen VOD thumbnail pick travels with the bundle (#833),
    // under the same source-qualified name publish reads, so an exported
    // compilation can reproduce the VOD thumbnails it published.
    for (const runSource of input.manifest.sources) {
      const option = input.review.chosenVodThumbnails?.[runSource.key];
      if (!option) continue;
      const name = vodThumbnailOptionFileName(runSource.key, option);
      const source = path.join(runDir, "thumbnails", name);
      if (!fs.existsSync(source)) continue;
      await fs.promises.copyFile(source, path.join(staging, name), fs.constants.COPYFILE_EXCL);
    }
    const lines = exportTitleOptions(input.proposal, input.review);
    await fs.promises.writeFile(path.join(staging, HIGHLIGHTS_EXPORT_TITLES), lines.length > 0 ? `${lines.join("\n")}\n` : "", { flag: "wx" });
    await fs.promises.writeFile(
      path.join(staging, HIGHLIGHTS_EXPORT_RUN_FILE),
      JSON.stringify({ version: 1, runId: input.manifest.runId }),
      { flag: "wx" },
    );
    await fs.promises.rename(staging, path.join(destination, bundleName));
    return { bundleName, folder: path.join(destination, bundleName) };
  } catch (error) {
    await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

/** Slug a file name stem for a bundle: lower case, `a-z0-9-`, bounded. */
function slug(value: string): string {
  const text = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return text || "highlights";
}
