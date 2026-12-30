/**
 * The whole-run timeline the model door reads for event-length spans (#903B).
 *
 * Pure: no I/O, no Electron, no network. It turns a run's already-scanned
 * signals and transcript into one text axis. A recording is cut into 30-second
 * blocks; each block gets one summary line (loudness, scenes, chat, seed
 * events) and its transcript segments sit under it.
 *
 * The estimate is deliberately simple: characters / 4, rounded up. It is an
 * estimate, not a tokenizer, and the cap is soft — a run over it takes the
 * half-hour-act path (`buildActSummaries`) instead of one whole-run call.
 */

import type { ShortlistInput, ShortlistSegment } from "./highlights-shortlist";
import { SEED_EVENT_KINDS } from "./highlights-shortlist";

/** The soft cap on the timeline pass, in estimated tokens. */
export const TIMELINE_TOKEN_BUDGET = 60_000;
/** One timeline block, in seconds. */
export const TIMELINE_BLOCK_SEC = 30;
/** One act in the over-budget path, in seconds. */
export const TIMELINE_ACT_SEC = 30 * 60;

export interface TimelineView {
  /** The whole-run text: a summary line per 30-second block, then its transcript. */
  text: string;
  /** ceil(characters / 4). An estimate, not a model's own tokenizer. */
  estTokens: number;
  /** True when `estTokens` is over `TIMELINE_TOKEN_BUDGET`. */
  overBudget: boolean;
}

export interface TimelineAct {
  /** Zero-based act position. */
  index: number;
  /** How many acts the recording splits into. */
  count: number;
  startSec: number;
  endSec: number;
  /** The act's own block structure: summary lines and transcript lines. */
  text: string;
  /** One line of the act's overall stats, for the summary-mode span prompt. */
  statsLine: string;
}

/** One 30-second block before it is formatted into text. */
interface TimelineBlock {
  startSec: number;
  endSec: number;
  loudness: number[];
  scenes: number;
  chat: number;
  eventKinds: string[];
  segments: ShortlistSegment[];
}

/**
 * Build the whole-run timeline view. `durationSec` is the recording's probed
 * or manifest length; blocks run from zero to it, so the last block may be
 * shorter than 30 seconds. When `startSec` is positive — the #934 content
 * boundary — the first block begins there and no earlier block is written.
 */
export function buildTimelineView(input: ShortlistInput, durationSec: number, startSec = 0): TimelineView {
  const text = blocksFor(input, durationSec, startSec)
    .map((block) => {
      const transcript = transcriptLines(block);
      return transcript ? `${blockSummary(block)}\n${transcript}` : blockSummary(block);
    })
    .join("\n")
    .trim();
  const estTokens = Math.ceil(text.length / 4);
  return { text, estTokens, overBudget: estTokens > TIMELINE_TOKEN_BUDGET };
}

/**
 * Split the same block structure into half-hour acts for the over-budget path.
 * The acts tile `[startSec, durationSec]` exactly: no gaps, no overlaps, and
 * the final act may be short.
 */
export function buildActSummaries(input: ShortlistInput, durationSec: number, startSec = 0): TimelineAct[] {
  const duration = Math.max(0, durationSec);
  const first = Math.min(Math.max(0, startSec), duration);
  const count = Math.max(1, Math.ceil((duration - first) / TIMELINE_ACT_SEC));
  const blocks = blocksFor(input, duration, first);
  const acts: TimelineAct[] = [];
  for (let index = 0; index < count; index += 1) {
    const actStartSec = first + index * TIMELINE_ACT_SEC;
    const actEndSec = Math.min(duration, actStartSec + TIMELINE_ACT_SEC);
    const own = blocks.filter((block) => block.startSec >= actStartSec && block.startSec < actEndSec);
    const text = own
      .map((block) => {
        const transcript = transcriptLines(block);
        return transcript ? `${blockSummary(block)}\n${transcript}` : blockSummary(block);
      })
      .join("\n")
      .trim();
    acts.push({
      index,
      count,
      startSec: actStartSec,
      endSec: actEndSec,
      text,
      statsLine: actStatsLine(own, actStartSec, actEndSec, index, count),
    });
  }
  return acts;
}

function blocksFor(input: ShortlistInput, durationSec: number, startSec = 0): TimelineBlock[] {
  const duration = Math.max(0, durationSec);
  const first = Math.min(Math.max(0, startSec), duration);
  const blocks: TimelineBlock[] = [];
  for (let blockStart = first; blockStart < duration; blockStart += TIMELINE_BLOCK_SEC) {
    const endSec = Math.min(duration, blockStart + TIMELINE_BLOCK_SEC);
    blocks.push({
      startSec: blockStart,
      endSec,
      loudness: [],
      scenes: 0,
      chat: 0,
      eventKinds: [],
      segments: [],
    });
  }
  if (blocks.length === 0) return blocks;

  const blockAt = (atSec: number): TimelineBlock | undefined => {
    if (atSec < first || atSec >= duration) return undefined;
    return blocks[Math.floor((atSec - first) / TIMELINE_BLOCK_SEC)];
  };

  for (const window of input.loudness) {
    const at = (window.start + window.end) / 2;
    const block = blockAt(at);
    if (block) block.loudness.push(window.db);
  }
  for (const scene of input.scenes) {
    const block = blockAt(scene);
    if (block) block.scenes += 1;
  }
  const buckets = input.signals?.buckets ?? [];
  const bucketSec = 5;
  for (let index = 0; index < buckets.length; index += 1) {
    const block = blockAt(index * bucketSec + bucketSec / 2);
    if (block) block.chat += buckets[index] ?? 0;
  }
  for (const event of input.signals?.events ?? []) {
    if (!SEED_EVENT_KINDS.has(event.kind)) continue;
    const block = blockAt(event.atSec);
    if (!block) continue;
    if (!block.eventKinds.includes(event.kind)) block.eventKinds.push(event.kind);
  }
  for (const segment of input.transcript) {
    const block = blockAt(segment.start);
    if (!block) continue;
    block.segments.push(segment);
  }
  return blocks;
}

function blockSummary(block: TimelineBlock): string {
  const loudAvg = block.loudness.length > 0
    ? `${(block.loudness.reduce((sum, db) => sum + db, 0) / block.loudness.length).toFixed(1)} dB`
    : "n/a";
  const loudPeak = block.loudness.length > 0 ? `${Math.max(...block.loudness).toFixed(1)} dB` : "n/a";
  const events = block.eventKinds.length > 0 ? ` events ${block.eventKinds.join(", ")}` : "";
  return `[${clock(block.startSec)}] loud avg ${loudAvg} peak ${loudPeak} scenes ${block.scenes} chat ${block.chat}${events}`;
}

function transcriptLines(block: TimelineBlock): string {
  return block.segments
    .map((segment) => `  ${clock(segment.start)} ${segment.text.replace(/\s+/g, " ").trim()}`)
    .join("\n");
}

function actStatsLine(blocks: readonly TimelineBlock[], startSec: number, endSec: number, index: number, count: number): string {
  const db = blocks.flatMap((block) => block.loudness);
  const loudAvg = db.length > 0 ? `${(db.reduce((sum, value) => sum + value, 0) / db.length).toFixed(1)} dB` : "n/a";
  const loudPeak = db.length > 0 ? `${Math.max(...db).toFixed(1)} dB` : "n/a";
  const scenes = blocks.reduce((sum, block) => sum + block.scenes, 0);
  const chat = blocks.reduce((sum, block) => sum + block.chat, 0);
  const kinds = [...new Set(blocks.flatMap((block) => block.eventKinds))];
  const events = kinds.length > 0 ? ` events ${kinds.join(", ")}` : "";
  return `Act ${index + 1}/${count} ${clock(startSec)}–${clock(endSec)} · loud avg ${loudAvg} peak ${loudPeak} scenes ${scenes} chat ${chat}${events}`;
}

/** `m:ss`, or `h:mm:ss` for an hour or more. */
function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = whole % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}
