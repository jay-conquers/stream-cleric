import path from "node:path";
import { readJson, writePrivateJson } from "../shared/private-file";
import { jsonObject } from "../shared/record";
import { redactDeep } from "../shared/redact";
import type { Settings } from "../shared/types";

/**
 * Settings change history (#482).
 *
 * Every committed save of settings.json goes through `SettingsStore.update()`,
 * and it used to leave no trace of what it changed: a save that silently
 * dropped a key looked the same as one that worked (#455, #462). This file is
 * that trace. A save that changed something adds one entry naming each leaf
 * key that changed, what it held before and after, and where the change came
 * from. A save that changed nothing adds none.
 *
 * The ring is settings-history.json, in the config directory, at mode 0600,
 * and keeps SETTINGS_HISTORY_CAP entries. No secret is ever written. A path
 * with a secret-shaped key in it keeps only the shape of its value, and every
 * other value goes through redactDeep first. Recording never throws and never
 * holds up the save.
 *
 * The shape is version 1. Every field an entry can carry beyond `at` and its
 * changes is optional, so a file written before a field existed loads without
 * losing anything.
 */

/** Entries the ring keeps. The file loads every entry it has, up to this many. */
export const SETTINGS_HISTORY_CAP = 1000;

/** Longest string one recorded value may keep. A longer one is cut to this length and ends with a marker. */
export const SETTINGS_HISTORY_TEXT_MAX = 2000;

/** What ends a string that was cut. The cut string is within the limit, so reading it back cuts nothing more. */
const CUT = " [truncated]";

/** Longest path one change may name. Settings keys are short names; anything longer is not a path this app wrote. */
const PATH_MAX = 200;

/**
 * Where a change came from. `ui` is a save the window asked for, `mcp` a write
 * an assistant made over MCP, and `app` anything the app did itself, such as
 * the rewrite of an older settings file when it loads.
 */
export type SettingsChangeSource = "ui" | "mcp" | "app";

const SOURCES: readonly SettingsChangeSource[] = ["ui", "mcp", "app"];

/**
 * What a secret-shaped path keeps in place of its value. The value itself is
 * never written, and neither is a hash of one.
 */
export interface SettingsValueShape {
  /** Whether the key held a value. */
  present: boolean;
  /** The kind of value the key held. A key that held nothing is "absent"; "other" is a value JSON has no name for. */
  type: SettingsValueType;
  /**
   * How long the value was, roughly: "0" is empty, "1-8", "9-32", and "33+"
   * is everything longer. A string is measured in characters, an array in
   * items, and an object in keys. A number, a boolean, and null have no
   * length, so they keep none.
   */
  lengthBucket?: SettingsLengthBucket;
}

export type SettingsValueType = "string" | "number" | "boolean" | "object" | "array" | "null" | "other" | "absent";

export type SettingsLengthBucket = "0" | "1-8" | "9-32" | "33+";

const VALUE_TYPES: readonly SettingsValueType[] = ["string", "number", "boolean", "object", "array", "null", "other", "absent"];
const LENGTH_BUCKETS: readonly SettingsLengthBucket[] = ["0", "1-8", "9-32", "33+"];

const ABSENT: SettingsValueShape = { present: false, type: "absent" };

/** One leaf key whose value changed. */
export interface SettingsChange {
  /** The changed leaf's keys, outermost first, joined with a dot: `chatAlert.enabled`. */
  path: string;
  /**
   * What the key held before the save and after it, redacted. `before` is left
   * out when the key did not exist, and `after` when it no longer does.
   */
  before?: unknown;
  after?: unknown;
  /** The key did not exist before the save. */
  beforeMissing?: true;
  /** The key does not exist after the save. */
  afterMissing?: true;
  /**
   * The path has a secret-shaped key in it. `before` and `after` are shapes
   * of the values then (SettingsValueShape), never the values.
   */
  secret?: true;
}

export interface SettingsHistoryEntry {
  /** When the save was made. Epoch milliseconds. */
  at: number;
  /** Left out on an entry written before this field existed: the app itself made that change. */
  source?: SettingsChangeSource;
  /** Every leaf key that changed, in key order at each level. Never empty: a save that changed nothing is not recorded. */
  changes: SettingsChange[];
}

export class SettingsHistory {
  readonly file: string;
  private entries: SettingsHistoryEntry[] = [];
  private writing: Promise<void> = Promise.resolve();

  constructor(dir: string) {
    this.file = path.join(dir, "settings-history.json");
    this.entries = readEntries(readJson(this.file));
  }

  /** Newest first. Every value is already redacted. */
  recent(): SettingsHistoryEntry[] {
    return this.entries.slice().reverse();
  }

  /**
   * Record what changed between the settings as they were (`previous`) and as
   * they are now (`next`). Nothing is added when they are the same. This never
   * throws, never waits for the file, and never changes either value.
   */
  record(previous: unknown, next: unknown, source?: SettingsChangeSource): void {
    try {
      const changes = diff(previous, next);
      if (changes.length === 0) return;
      const entry: SettingsHistoryEntry = { at: Date.now(), source: isSource(source) ? source : "app", changes };
      this.entries = trimRing([...this.entries, entry]);
      this.save();
    } catch {
      // A failure to record is not a failure to save.
    }
  }

  /** Wait until every write made so far is on disk, including writes made while waiting. */
  async settled(): Promise<void> {
    let current = this.writing;
    for (;;) {
      await current;
      if (current === this.writing) return;
      current = this.writing;
    }
  }

  /**
   * The write is handed to the save queue the moment an entry is added, not
   * held back on a chain until an earlier write ends. That queue already keeps
   * saves of one file in order, and it lets a burst keep only the newest
   * bytes, so a run of window moves costs one write, not one each. It is also
   * the only queue the app waits on when it quits, so a write queued here is a
   * write a quit does not lose. `writing` follows each of them, so `settled`
   * can wait for them all. A write that fails ends there and stops nothing.
   */
  private save(): void {
    const written = writePrivateJson(this.file, { version: 1, entries: this.entries.slice() }).catch(() => undefined);
    this.writing = this.writing.then(() => written);
  }
}

/**
 * The settings the app changes on its own while nobody is setting anything:
 * `windowBounds`, which every window move and resize saves, and `nav`, the
 * last page opened, which every page change saves. A change under one of these
 * is churn. It is recorded like any other change, but it is the first to go
 * when the ring is full.
 */
const CHURN: readonly (keyof Settings)[] = ["windowBounds", "nav"];

/** Whether a change at this path is window or navigation churn. */
export function isChurnChange(path: string): boolean {
  return CHURN.some((key) => path === key || path.startsWith(`${key}.`));
}

/** An entry whose every change is churn holds nothing a person set. */
function isChurnEntry(entry: SettingsHistoryEntry): boolean {
  return entry.changes.every((change) => isChurnChange(change.path));
}

/**
 * The ring's trim rule, on entries oldest first: at most SETTINGS_HISTORY_CAP
 * stay. When the ring is over the cap, the oldest entry that holds nothing but
 * churn goes first, then the next oldest, until the ring is at the cap or no
 * such entry is left. Only then does the oldest entry go, whatever it holds.
 * The cap still bounds the total, so churn alone trims at SETTINGS_HISTORY_CAP.
 * A new entry and a stored file go through this one rule. The MCP audit ring
 * keeps its write records the same way (src/main/mcp-audit.ts).
 */
function trimRing(entries: SettingsHistoryEntry[]): SettingsHistoryEntry[] {
  const over = entries.length - SETTINGS_HISTORY_CAP;
  if (over <= 0) return entries;
  // The oldest churn goes first: as many as it takes to reach the cap, and never more than there is.
  const churnOut = Math.min(over, entries.filter(isChurnEntry).length);
  let churnLeft = churnOut;
  const kept: SettingsHistoryEntry[] = [];
  for (const entry of entries) {
    if (churnLeft > 0 && isChurnEntry(entry)) {
      churnLeft -= 1;
      continue;
    }
    kept.push(entry);
  }
  // If the ring is still over, every churn entry it could spare has gone, so the oldest entries go now, and every one of them holds a real change.
  return kept.slice(over - churnOut);
}

function readEntries(input: unknown): SettingsHistoryEntry[] {
  const row = jsonObject(input);
  if (!row || row.version !== 1 || !Array.isArray(row.entries)) return [];
  return trimRing(row.entries.flatMap(readEntry));
}

/** One stored entry. A row with no usable change is dropped; a field that is missing or malformed is read as absent. */
function readEntry(input: unknown): SettingsHistoryEntry[] {
  const row = jsonObject(input);
  if (!row) return [];
  const changes = Array.isArray(row.changes) ? row.changes.flatMap(readChange) : [];
  if (changes.length === 0) return [];
  const at = typeof row.at === "number" && Number.isFinite(row.at) ? row.at : 0;
  const entry: SettingsHistoryEntry = { at, changes };
  if (isSource(row.source)) entry.source = row.source;
  return [entry];
}

/**
 * One side of a stored change: the key was missing, or here is what it held.
 * Null when the stored row says neither.
 */
type Side = { missing: true } | { missing: false; value: unknown };

/**
 * One stored change, read back under the rules that wrote it. Whether a path
 * is secret-shaped is decided by the path alone, never by a stored flag, and
 * a secret-shaped path keeps only the fields a shape has. A side of such a
 * path that holds a value after all, from a file someone edited, is described
 * by its shape and handed back as one, never as the value. Every other value
 * is redacted again. A change that names no value on either side, or whose path
 * is too long to be one, is dropped, and the rest of the entry stays.
 */
function readChange(input: unknown): SettingsChange[] {
  const row = jsonObject(input);
  if (!row || typeof row.path !== "string" || row.path.length === 0 || row.path.length > PATH_MAX) return [];
  const before = readSide(row, "before", "beforeMissing");
  const after = readSide(row, "after", "afterMissing");
  if (!before || !after || (before.missing && after.missing)) return [];
  const out: SettingsChange = { path: row.path };
  if (!isSecretPath(row.path)) {
    if (before.missing) out.beforeMissing = true;
    else out.before = clipped(redactDeep(before.value));
    if (after.missing) out.afterMissing = true;
    else out.after = clipped(redactDeep(after.value));
    return [out];
  }
  out.before = before.missing ? ABSENT : readShape(before.value);
  out.after = after.missing ? ABSENT : readShape(after.value);
  out.secret = true;
  return [out];
}

function readSide(row: Record<string, unknown>, value: string, missing: string): Side | null {
  if (row[missing] === true) return { missing: true };
  if (!hasOwn(row, value)) return null;
  return { missing: false, value: row[value] };
}

/** The shape a stored side of a secret-shaped path names, with only the fields a shape has. */
function readShape(value: unknown): SettingsValueShape {
  const row = jsonObject(value);
  if (!row || typeof row.present !== "boolean" || !isValueType(row.type)) return shapeOf(value);
  const shape: SettingsValueShape = { present: row.present, type: row.type };
  if (isLengthBucket(row.lengthBucket)) shape.lengthBucket = row.lengthBucket;
  return shape;
}

/**
 * Every leaf that differs between two settings values. An object on both
 * sides is walked a key at a time, so a change to one field of a section is
 * that field's path, not the section's. A section that appeared or was
 * dropped is recorded the same way, one change for each leaf that was in it.
 * Anything else, an array included, is one leaf. A key whose value is
 * undefined is treated as absent, which is how the saved file sees it. A
 * value that is not an object has no keys to name, so there is nothing to
 * record for it.
 */
function diff(previous: unknown, next: unknown): SettingsChange[] {
  const before = jsonObject(previous);
  const after = jsonObject(next);
  const changes: SettingsChange[] = [];
  if (before && after) compare(before, after, [], changes);
  return changes;
}

function compare(before: Record<string, unknown>, after: Record<string, unknown>, path: string[], out: SettingsChange[]): void {
  for (const key of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    const previous: unknown = hasOwn(before, key) ? before[key] : undefined;
    const next: unknown = hasOwn(after, key) ? after[key] : undefined;
    const hadBefore = previous !== undefined;
    const hadAfter = next !== undefined;
    const beforeRow = hadBefore ? jsonObject(previous) : null;
    const afterRow = hadAfter ? jsonObject(next) : null;
    const bothObjects = beforeRow !== null && afterRow !== null;
    const objectAlone = (beforeRow !== null && !hadAfter) || (afterRow !== null && !hadBefore);
    // An object is walked a key at a time. That holds when it stands against nothing too: a
    // section that appeared or was dropped is one change for each leaf inside it, not one for the section.
    if (bothObjects || objectAlone) {
      const marked = out.length;
      compare(beforeRow ?? {}, afterRow ?? {}, [...path, key], out);
      // The side that was there held an object with nothing in it, so the key itself is the change.
      if (out.length === marked && hadBefore !== hadAfter) {
        const bare = recorded([...path, key], previous, hadBefore, next, hadAfter);
        if (bare) out.push(bare);
      }
      continue;
    }
    const change = recorded([...path, key], previous, hadBefore, next, hadAfter);
    if (change) out.push(change);
  }
}

/** The change at one path, or null when both sides hold the same value. */
function recorded(path: string[], previous: unknown, hadBefore: boolean, next: unknown, hadAfter: boolean): SettingsChange | null {
  if (hadBefore === hadAfter && sameLeaf(previous, next)) return null;
  const joined = path.join(".");
  if (joined.length > PATH_MAX) return null;
  const out: SettingsChange = { path: joined };
  if (isSecretPath(joined)) {
    out.before = hadBefore ? shapeOf(previous) : ABSENT;
    out.after = hadAfter ? shapeOf(next) : ABSENT;
    out.secret = true;
    return out;
  }
  if (hadBefore) out.before = clipped(redactDeep(previous));
  else out.beforeMissing = true;
  if (hadAfter) out.after = clipped(redactDeep(next));
  else out.afterMissing = true;
  return out;
}

/** Whether two leaves hold the same value. The order of an object's keys does not matter; the order of an array's items does. */
function sameLeaf(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => sameLeaf(item, b[index]));
  const rowA = jsonObject(a);
  const rowB = jsonObject(b);
  if (!rowA || !rowB) return false;
  const keys = Object.keys(rowA);
  return keys.length === Object.keys(rowB).length && keys.every((key) => hasOwn(rowB, key) && sameLeaf(rowA[key], rowB[key]));
}

/** The shape of a value: whether it is there and how big it is, never what it is. */
function shapeOf(value: unknown): SettingsValueShape {
  if (value === null) return { present: true, type: "null" };
  switch (typeof value) {
    case "string":
      return { present: true, type: "string", lengthBucket: bucket(value.length) };
    case "number":
      return { present: true, type: "number" };
    case "boolean":
      return { present: true, type: "boolean" };
    case "object":
      if (Array.isArray(value)) return { present: true, type: "array", lengthBucket: bucket(value.length) };
      return jsonObject(value) ? { present: true, type: "object", lengthBucket: bucket(Object.keys(value).length) } : { present: true, type: "other" };
    default:
      return { present: true, type: "other" };
  }
}

/** The four buckets a length falls in. */
function bucket(length: number): SettingsLengthBucket {
  if (length === 0) return "0";
  if (length <= 8) return "1-8";
  if (length <= 32) return "9-32";
  return "33+";
}

/**
 * `value` with every string longer than SETTINGS_HISTORY_TEXT_MAX cut to that
 * length and ended with CUT. One long value must not make every later write
 * of the whole ring heavy. What comes in has been through redactDeep, so it
 * is plain and bounded, and the start of a redacted string is redacted too.
 */
function clipped(value: unknown): unknown {
  if (typeof value === "string") {
    if (value.length <= SETTINGS_HISTORY_TEXT_MAX) return value;
    return value.slice(0, SETTINGS_HISTORY_TEXT_MAX - CUT.length) + CUT;
  }
  if (Array.isArray(value)) return value.map(clipped);
  const row = jsonObject(value);
  if (!row) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(row)) {
    // Assigning this key to a `{}` would set a prototype, not a field.
    if (key === "__proto__") continue;
    out[key] = clipped(row[key]);
  }
  return out;
}

/** Whether any key on this path is one redactDeep gives "[redacted]" to, whatever the value. */
function isSecretPath(path: string): boolean {
  return path.split(".").some(secretShaped);
}

/**
 * Whether a key is secret-shaped. redactDeep itself says so, on a one-key
 * object holding a plain number it copies as it is: the copy comes back
 * changed only when the key is on redactDeep's own list (SECRET_KEY in
 * src/shared/redact.ts). Asking it, instead of keeping a second list here, is
 * what keeps the two from ever drifting apart.
 */
function secretShaped(key: string): boolean {
  const copy = jsonObject(redactDeep({ [key]: 0 }));
  return copy !== null && hasOwn(copy, key) && copy[key] !== 0;
}

function isSource(value: unknown): value is SettingsChangeSource {
  return SOURCES.includes(value as SettingsChangeSource);
}

function isValueType(value: unknown): value is SettingsValueType {
  return VALUE_TYPES.includes(value as SettingsValueType);
}

function isLengthBucket(value: unknown): value is SettingsLengthBucket {
  return LENGTH_BUCKETS.includes(value as SettingsLengthBucket);
}

function hasOwn(row: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(row, key);
}
