/**
 * Watches the character voices folder and lists what is safe to show.
 *
 * Scanning never starts a process and never unpickles a .pth. A model file
 * is accepted only when it is a zip (PK header) that names a data.pkl member.
 * The bytes of that member are not read. Deep checks wait for the voice engine.
 */

import fs from "node:fs";
import path from "node:path";
import { defaultCharacterVoicesFolder } from "../../shared/paths";
import { chmodPrivate } from "../../shared/private-mode";
import {
  CHARACTER_INDEX_MAX_BYTES,
  CHARACTER_PTH_MAX_BYTES,
  CHARACTER_PTH_MIN_BYTES,
  CHARACTER_STABLE_MS,
  CHARACTER_TEXT_MAX_BYTES,
  CHARACTER_WATCH_DEBOUNCE_MS,
  CHARACTER_VOICE_MISSING_NOTE,
  CHARACTER_ZIP_MAX_ENTRIES,
  CHARACTER_ZIP_MAX_UNCOMPRESSED,
  characterVoiceIdFromRelative,
  isPartialDownloadName,
  normalizeCharacterVoiceId,
  normalizeCharacterVoicesDir,
  pairVoiceFiles,
  voiceBundleKind,
  voiceFileStem,
  zipHasPickleMember,
  type CharacterVoiceView,
  type CharacterVoicesPanel,
} from "../../shared/character-voice";
import { listZipFile, readZipMember, safeChildPath, type ZipEntryInfo } from "../../shared/safe-archive";

const UNPACK_MARKER = ".stream-cleric-unpacked.json";

/** The import found files that are already in the folder. New files are already copied. */
export class CharacterImportConflict extends Error {
  readonly conflicts: readonly string[];
  /** How many non-conflicting files from the same pick were already copied. */
  readonly added: number;

  constructor(conflicts: readonly string[], added = 0) {
    super("A voice file with that name is already in the folder.");
    this.name = "CharacterImportConflict";
    this.conflicts = conflicts;
    this.added = added;
  }
}
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

export interface CharacterVoiceHost {
  settings(): { characterVoice: string; characterVoicesDir: string };
  cacheFile: string;
  now?: () => number;
  schedule?: (ms: number, fn: () => void) => () => void;
  watch?: (dir: string, onEvent: () => void) => { close(): void };
}

interface Sight {
  size: number;
  mtimeMs: number;
  since: number;
}

interface FoundFile {
  name: string;
  abs: string;
  size: number;
  mtimeMs: number;
}

interface CacheRow {
  bytes: number;
  mtimeMs: number;
  indexBytes: number;
  indexMtimeMs: number;
  status: "needs-setup" | "unsafe";
  note: string;
  sr?: number;
  version?: "v1" | "v2";
  f0?: boolean;
  indexOk?: boolean;
}

interface VoiceCache {
  version: 1;
  voices: Record<string, CacheRow>;
}

/** Lists voice files. Call start() from app startup and stop() on quit. */
export class CharacterVoices {
  private readonly now: () => number;
  private readonly schedule: (ms: number, fn: () => void) => () => void;
  private readonly watch: (dir: string, onEvent: () => void) => { close(): void };
  private readonly sights = new Map<string, Sight>();
  private handles: { close(): void }[] = [];
  private boundFolder = "";
  private cancelDebounce: (() => void) | null = null;
  private cancelStability: (() => void) | null = null;
  private started = false;
  private announced = "";
  private panel: CharacterVoicesPanel = {
    folder: "",
    runtime: { phase: "idle", message: "", device: "", sizeMb: 0 },
    voices: [],
    lastNote: "",
  };

  constructor(private readonly host: CharacterVoiceHost) {
    this.now = host.now ?? (() => Date.now());
    this.schedule = host.schedule ?? defaultSchedule;
    this.watch = host.watch ?? defaultWatch;
  }

  /** Begin watching. A missing folder is left missing until a person opens it. */
  start(): void {
    this.started = true;
    this.sync(true);
  }

  stop(): void {
    this.started = false;
    this.announced = "";
    this.cancelDebounce?.();
    this.cancelDebounce = null;
    this.cancelStability?.();
    this.cancelStability = null;
    this.closeWatchers();
    this.boundFolder = "";
  }

  /** The last scan. The first call scans; later calls reuse it until the folder changes. */
  view(): CharacterVoicesPanel {
    if (!this.boundFolder) this.sync(false);
    else if (this.boundFolder !== this.folder() || (this.handles.length === 0 && this.isDirectory(this.folder()))) this.sync(true);
    if (this.announced) this.panel = { ...this.panel, lastNote: this.announced };
    return this.panel;
  }

  /**
   * The ids the last scan registered, without scanning again. A row the panel
   * adds for a missing Speech selection is not one of them.
   */
  registeredIds(): string[] {
    return this.panel.voices.filter((voice) => voice.status !== "missing").map((voice) => voice.id);
  }

  rescan(): Promise<CharacterVoicesPanel> {
    this.announced = "";
    this.sync(true);
    return Promise.resolve(this.panel);
  }

  /** Replace the note under the list without scanning again. Import feedback uses this. */
  announce(note: string): void {
    this.announced = note;
    this.panel = { ...this.panel, lastNote: note };
  }

  /** Create the folder when a person asks to open it. Scanning alone does not. */
  ensureFolder(): string {
    const folder = this.folder();
    fs.mkdirSync(folder, { recursive: true });
    this.sync(true);
    return folder;
  }

  folder(): string {
    const custom = normalizeCharacterVoicesDir(this.host.settings().characterVoicesDir);
    if (!custom) return defaultCharacterVoicesFolder();
    return path.resolve(custom);
  }

  /**
   * Absolute paths for one voice id. This does not start a process.
   * `note` is empty when the file passes the same structural check as the list.
   */
  locate(id: string): { id: string; pth: string; index: string; note: string } | null {
    const wanted = normalizeCharacterVoiceId(id);
    if (!wanted) return null;
    const folder = this.folder();
    if (!this.isDirectory(folder)) return null;
    const keep = new Set<string>();
    const root = this.listDir(folder, keep);
    const slash = wanted.indexOf("/");
    if (slash < 0) return this.pairAt(folder, "", root.files, true, wanted);
    const dirName = wanted.slice(0, slash);
    const nested = root.dirs.find((dir) => dir.name === dirName);
    if (!nested) return null;
    const inner = this.listDir(nested.abs, keep);
    return this.pairAt(folder, dirName, inner.files, false, wanted);
  }

  /**
   * The helper inspection already stored for one voice, when the files on
   * disk still match the cache row it was stored against (model size and
   * mtime, index size and mtime). Null when the helper has to look again: no stored
   * inspection, or the model or index changed since it was taken.
   */
  storedInspection(id: string): { sr: number; version: "v1" | "v2"; f0: boolean; indexOk: boolean } | null {
    const wanted = normalizeCharacterVoiceId(id);
    if (!wanted) return null;
    const cache = readCache(this.host.cacheFile);
    const row = cache?.voices[wanted];
    if (!cache || !row) return null;
    const { sr, version, f0, indexOk } = row;
    if (typeof sr !== "number" || (version !== "v1" && version !== "v2")) return null;
    if (typeof f0 !== "boolean" || typeof indexOk !== "boolean") return null;
    const located = this.locate(wanted);
    if (!located || located.note) return null;
    let pth: fs.Stats;
    try {
      pth = fs.statSync(located.pth);
    } catch {
      return null;
    }
    if (pth.size !== row.bytes || pth.mtimeMs !== row.mtimeMs) return null;
    if (located.index) {
      let index: fs.Stats;
      try {
        index = fs.statSync(located.index);
      } catch {
        return null;
      }
      if (index.size !== row.indexBytes || index.mtimeMs !== row.indexMtimeMs) return null;
    } else if (row.indexBytes !== 0) {
      return null;
    }
    return { sr, version, f0, indexOk };
  }

  /**
   * The current on-disk identity of one voice: model size and mtime, index
   * size and mtime. Empty when the voice is not in the folder or its file
   * fails the structural check. This is the identity a stored inspection is
   * checked against, so replacing a file changes it even under the same name.
   */
  fileIdentity(id: string): string {
    const wanted = normalizeCharacterVoiceId(id);
    if (!wanted) return "";
    const located = this.locate(wanted);
    if (!located || located.note) return "";
    try {
      const pth = fs.statSync(located.pth);
      const index = located.index ? fs.statSync(located.index) : null;
      return `${pth.size}:${pth.mtimeMs}:${index ? `${index.size}:${index.mtimeMs}` : ""}`;
    } catch {
      return "";
    }
  }

  /** Remember a helper inspection without changing the row the Speech page shows. */
  noteInspection(id: string, fields: { sr: number; version: string; f0: boolean; indexOk: boolean }): void {
    const wanted = normalizeCharacterVoiceId(id);
    if (!wanted || (fields.version !== "v1" && fields.version !== "v2")) return;
    const cache = readCache(this.host.cacheFile);
    const row = cache?.voices[wanted];
    if (!cache || !row) return;
    row.sr = fields.sr;
    row.version = fields.version;
    row.f0 = fields.f0;
    row.indexOk = fields.indexOk;
    writeCache(this.host.cacheFile, cache);
  }

  /**
   * Copy checked files into the folder. Every file is checked before any copy.
   * A bad file copies nothing. New names are copied before a same-name file is
   * reported, so the caller can ask only about the names that already exist.
   */
  importFiles(
    sources: readonly string[],
    replace = false,
  ): Promise<{ ok: true; added: string[] } | { ok: false; error: string; conflicts?: string[]; added?: number }> {
    const folder = this.ensureFolder();
    const planned: { source: string; dest: string; duplicate: boolean; taken: boolean }[] = [];
    const conflicts: string[] = [];
    const seen = new Set<string>();
    for (const source of sources) {
      const checked = this.checkImport(folder, source);
      if (!checked.ok) return Promise.resolve(checked);
      // A name counts as taken when it is already in the folder OR an
      // earlier file in this same pick is headed for the same destination:
      // without that, the later copy silently overwrote the earlier one
      // and never went through the same-name question.
      const duplicate = seen.has(checked.dest);
      seen.add(checked.dest);
      const taken = fs.existsSync(checked.dest);
      if ((taken || duplicate) && !conflicts.includes(path.basename(checked.dest))) {
        conflicts.push(path.basename(checked.dest));
      }
      planned.push({ ...checked, duplicate, taken });
    }
    const copying = replace ? planned : planned.filter((item) => !item.duplicate && !item.taken);
    for (const item of copying) {
      const partial = `${item.dest}.part`;
      fs.copyFileSync(item.source, partial);
      fs.renameSync(partial, item.dest);
      const copied = fs.statSync(item.dest);
      this.sights.set(item.dest, { size: copied.size, mtimeMs: copied.mtimeMs, since: this.now() - CHARACTER_STABLE_MS });
    }
    if (copying.length > 0) this.sync(true);
    if (conflicts.length > 0 && !replace) {
      return Promise.resolve({
        ok: false,
        error: "A voice file with that name is already in the folder.",
        conflicts,
        added: copying.length,
      });
    }
    return Promise.resolve({ ok: true as const, added: copying.map((item) => path.basename(item.dest)) });
  }

  private checkImport(folder: string, source: string): { ok: true; source: string; dest: string } | { ok: false; error: string } {
    if (typeof source !== "string" || !source.trim()) return { ok: false, error: "Choose a character voice file first." };
    let stat: fs.Stats;
    try {
      stat = fs.statSync(source);
    } catch {
      return { ok: false, error: "That character voice file could not be read." };
    }
    if (!stat.isFile()) return { ok: false, error: "Choose a character voice file." };
    const base = path.basename(source);
    if (isPartialDownloadName(base)) return { ok: false, error: "That file is still downloading." };
    const lower = base.toLowerCase();
    const kind = lower.endsWith(".zip") ? "zip" : voiceBundleKind(base);
    if (kind !== "pth" && kind !== "index" && kind !== "zip") return { ok: false, error: "Choose a .pth, .index, or .zip file." };
    const dest = safeChildPath(folder, base);
    if (!dest) return { ok: false, error: "That file name cannot be used." };
    if (kind === "pth") {
      const problem = pthProblem(source, stat.size);
      if (problem) return { ok: false, error: problem };
    } else if (kind === "index") {
      if (stat.size < 1 || stat.size > CHARACTER_INDEX_MAX_BYTES) return { ok: false, error: "That index is over the size limit." };
    } else {
      const problem = zipProblem(source, stat.size);
      if (problem) return { ok: false, error: problem };
    }
    return { ok: true, source, dest };
  }

  private sync(force: boolean): void {
    const folder = this.folder();
    const exists = this.isDirectory(folder);
    if (!force && this.boundFolder === folder && (this.handles.length > 0 || !exists)) return;
    this.scan(folder, exists);
    if (this.started) this.bindWatchers(folder);
    else this.boundFolder = folder;
  }

  private scan(folder: string, exists: boolean): void {
    const voices: CharacterVoiceView[] = [];
    const cache: VoiceCache = { version: 1, voices: {} };
    const previous = readCache(this.host.cacheFile);
    let lastNote = "";
    let waiting = false;
    const keep = new Set<string>();
    if (exists) {
      const root = this.listDir(folder, keep);
      waiting = root.waiting;
      for (const file of root.files) {
        if (!file.name.toLowerCase().endsWith(".zip")) continue;
        const unpacked = this.unpackZip(folder, file);
        if (unpacked.note && !lastNote) lastNote = unpacked.note;
      }
      const after = this.listDir(folder, keep);
      waiting = waiting || after.waiting;
      this.collectDir("", after.files, true, voices, cache, previous);
      for (const dir of after.dirs) {
        const nested = this.listDir(dir.abs, keep);
        waiting = waiting || nested.waiting;
        this.collectDir(dir.name, nested.files, false, voices, cache, previous);
      }
    }
    const stale: string[] = [];
    for (const key of this.sights.keys()) {
      if (!keep.has(key)) stale.push(key);
    }
    for (const key of stale) this.sights.delete(key);
    const selected = normalizeCharacterVoiceId(this.host.settings().characterVoice);
    if (selected && !voices.some((voice) => voice.id === selected)) {
      voices.push({
        id: selected,
        label: `${selected} (missing)`,
        status: "missing",
        note: CHARACTER_VOICE_MISSING_NOTE,
      });
    }
    voices.sort((a, b) => a.id.localeCompare(b.id));
    this.panel = {
      folder,
      runtime: { phase: "idle", message: "", device: "", sizeMb: 0 },
      voices,
      lastNote,
    };
    this.armStability(waiting);
    writeCache(this.host.cacheFile, cache);
  }

  private collectDir(
    dirName: string,
    files: readonly FoundFile[],
    sameStemOnly: boolean,
    voices: CharacterVoiceView[],
    cache: VoiceCache,
    previous: VoiceCache | null,
  ): void {
    const pths = files.filter((file) => file.name.toLowerCase().endsWith(".pth"));
    const indexes = files.filter((file) => file.name.toLowerCase().endsWith(".index"));
    const pairs = pairVoiceFiles(
      pths.map((file) => ({ name: file.name, stem: voiceFileStem(file.name) })),
      indexes.map((file) => ({ name: file.name, stem: voiceFileStem(file.name) })),
      sameStemOnly,
    );
    for (const pair of pairs) {
      const pth = pths.find((file) => file.name === pair.pth);
      const index = indexes.find((file) => file.name === pair.index);
      if (!pth) continue;
      const relative = dirName ? `${dirName}/${pth.name}` : pth.name;
      const id = characterVoiceIdFromRelative(relative);
      if (!id) continue;
      const problem = pthProblem(pth.abs, pth.size);
      const row: CharacterVoiceView = problem
        ? { id, label: id, status: "unsafe", note: problem }
        : { id, label: id, status: "needs-setup", note: "Needs setup" };
      voices.push(row);
      const stored: CacheRow = {
        bytes: pth.size,
        mtimeMs: pth.mtimeMs,
        indexBytes: index?.size ?? 0,
        indexMtimeMs: index?.mtimeMs ?? 0,
        status: row.status === "unsafe" ? "unsafe" : "needs-setup",
        note: row.note,
      };
      const prior = previous?.voices[id];
      if (
        prior &&
        prior.bytes === stored.bytes &&
        prior.mtimeMs === stored.mtimeMs &&
        prior.indexBytes === stored.indexBytes &&
        prior.indexMtimeMs === stored.indexMtimeMs
      ) {
        if (typeof prior.sr === "number") stored.sr = prior.sr;
        if (prior.version === "v1" || prior.version === "v2") stored.version = prior.version;
        if (typeof prior.f0 === "boolean") stored.f0 = prior.f0;
        if (typeof prior.indexOk === "boolean") stored.indexOk = prior.indexOk;
      }
      cache.voices[id] = stored;
    }
  }

  private pairAt(
    folder: string,
    dirName: string,
    files: readonly FoundFile[],
    sameStemOnly: boolean,
    wanted: string,
  ): { id: string; pth: string; index: string; note: string } | null {
    const pths = files.filter((file) => file.name.toLowerCase().endsWith(".pth"));
    const indexes = files.filter((file) => file.name.toLowerCase().endsWith(".index"));
    const pairs = pairVoiceFiles(
      pths.map((file) => ({ name: file.name, stem: voiceFileStem(file.name) })),
      indexes.map((file) => ({ name: file.name, stem: voiceFileStem(file.name) })),
      sameStemOnly,
    );
    for (const pair of pairs) {
      const relative = dirName ? `${dirName}/${pair.pth}` : pair.pth;
      const id = characterVoiceIdFromRelative(relative);
      if (id !== wanted) continue;
      const pth = pths.find((file) => file.name === pair.pth);
      if (!pth || !contained(folder, pth.abs)) return null;
      const index = indexes.find((file) => file.name === pair.index);
      const indexPath = index && contained(folder, index.abs) ? index.abs : "";
      return { id, pth: pth.abs, index: indexPath, note: pthProblem(pth.abs, pth.size) };
    }
    return null;
  }

  private listDir(dir: string, keep: Set<string>): { files: FoundFile[]; dirs: FoundFile[]; waiting: boolean } {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return { files: [], dirs: [], waiting: false };
    }
    const files: FoundFile[] = [];
    const dirs: FoundFile[] = [];
    let waiting = false;
    for (const name of names) {
      if (name.startsWith(".") || isPartialDownloadName(name)) continue;
      const abs = path.join(dir, name);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(abs);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      const found = { name, abs, size: stat.size, mtimeMs: stat.mtimeMs };
      if (stat.isDirectory()) {
        keep.add(abs);
        dirs.push(found);
        continue;
      }
      if (!stat.isFile()) continue;
      keep.add(abs);
      const state = this.stability(abs, stat.size, stat.mtimeMs);
      if (state === "wait") {
        waiting = true;
        continue;
      }
      files.push(found);
    }
    return { files, dirs, waiting };
  }

  private stability(abs: string, size: number, mtimeMs: number): "stable" | "wait" {
    const now = this.now();
    const prev = this.sights.get(abs);
    if (!prev || prev.size !== size || prev.mtimeMs !== mtimeMs) {
      // A file that has already sat still is listed on the first look.
      // A size or mtime change, including the first look at a file that was
      // just written, waits: a same-size rewrite is still a rewrite.
      const settled = !prev && now - mtimeMs >= CHARACTER_STABLE_MS;
      this.sights.set(abs, { size, mtimeMs, since: settled ? now - CHARACTER_STABLE_MS : now });
      return settled ? "stable" : "wait";
    }
    if (now - prev.since >= CHARACTER_STABLE_MS) return "stable";
    return "wait";
  }

  private unpackZip(folder: string, zip: FoundFile): { note: string } {
    const stem = voiceFileStem(zip.name);
    if (!stem || stem !== stem.trim() || stem === "." || stem === "..") return { note: "That archive was refused." };
    const dest = safeChildPath(folder, stem);
    if (!dest) return { note: "That archive was refused." };
    const markerPath = path.join(dest, UNPACK_MARKER);
    const identity = { bytes: zip.size, mtimeMs: zip.mtimeMs };
    let previous: { bytes: number; mtimeMs: number; files: string[] | null } | null = null;
    if (fs.existsSync(dest)) {
      previous = readMarker(markerPath);
      // A folder with no marker was not unpacked by this app. Leave it alone.
      if (!previous) return { note: "That archive was left alone. A folder with the same name is already there." };
      if (previous.bytes === identity.bytes && previous.mtimeMs === identity.mtimeMs) return { note: "" };
    }
    // The new archive is fully checked before anything on disk is touched,
    // so a refused replacement leaves the previous unpack in place.
    const problem = zipProblem(zip.abs, zip.size);
    if (problem) return { note: problem };
    const listed = listZipFile(zip.abs, {
      maxBytes: CHARACTER_ZIP_MAX_UNCOMPRESSED,
      maxEntries: CHARACTER_ZIP_MAX_ENTRIES,
      maxUncompressed: CHARACTER_ZIP_MAX_UNCOMPRESSED,
    });
    if (!listed.ok) return { note: listed.error };
    const planned: { entry: ZipEntryInfo; dest: string; maxOut: number }[] = [];
    for (const entry of listed.entries) {
      if (entry.name.endsWith("/")) continue;
      if (isZipSymlink(entry.external)) return { note: "That archive was refused." };
      const child = safeChildPath(dest, entry.name);
      if (!child) return { note: "That archive contains a path that leaves the folder." };
      const kind = voiceBundleKind(entry.name);
      if (!kind) continue;
      const maxOut = kind === "pth" ? CHARACTER_PTH_MAX_BYTES : kind === "index" ? CHARACTER_INDEX_MAX_BYTES : CHARACTER_TEXT_MAX_BYTES;
      if (entry.uncompressed > maxOut || entry.compressed > maxOut) return { note: "That archive is too large." };
      planned.push({ entry, dest: child, maxOut });
    }
    // The replacement is unpacked in full into a sibling staging folder
    // first. The previous unpack stays exactly where it is until every new
    // file is safely written, so a failure mid-unpack (or the process dying
    // mid-unpack) leaves the working voice untouched. The staging and
    // backup folders are dot-named, so the scanner never lists them.
    const staging = path.join(folder, `.${stem}.unpacking`);
    const backup = path.join(folder, `.${stem}.unpack-backup`);
    for (const scratch of [staging, backup]) {
      try {
        fs.rmSync(scratch, { recursive: true, force: true });
      } catch {
        // A leftover from a dead run; the writes below fail safe if it stays.
      }
    }
    const written: string[] = [];
    try {
      for (const item of planned) {
        const read = readZipMember(zip.abs, item.entry, item.maxOut);
        if (!read.ok) throw new Error(read.error);
        const staged = path.join(staging, path.relative(dest, item.dest));
        fs.mkdirSync(path.dirname(staged), { recursive: true });
        fs.writeFileSync(staged, read.bytes);
        written.push(path.relative(dest, item.dest).split(path.sep).join("/"));
      }
      fs.mkdirSync(staging, { recursive: true });
      fs.writeFileSync(path.join(staging, UNPACK_MARKER), JSON.stringify({ version: 1, ...identity, files: written }));
    } catch (err) {
      try {
        fs.rmSync(staging, { recursive: true, force: true });
      } catch {
        // Already gone.
      }
      const message = err instanceof Error ? err.message : "";
      if (message === "That archive is too large." || message === "That archive is not a valid zip file.") return { note: message };
      return { note: "That archive could not be unpacked." };
    }
    // Swap: only the files the previous unpack recorded move aside (into
    // the backup folder), the staged files move in, and the backup is
    // dropped. Anything else in the folder — including everything, when
    // an older marker names no files — is the user's and stays. If the
    // swap itself fails, the backup moves back and the staged files go.
    try {
      if (!previous) {
        fs.renameSync(staging, dest);
      } else {
        const movedOld: string[] = [];
        const movedNew: string[] = [];
        let markerAside = false;
        try {
          if (previous.files) {
            for (const rel of previous.files) {
              const target = safeChildPath(dest, rel);
              if (!target || target === dest) continue;
              let stat: fs.Stats;
              try {
                stat = fs.lstatSync(target);
              } catch {
                continue;
              }
              if (!stat.isFile() && !stat.isSymbolicLink()) continue;
              const aside = path.join(backup, rel);
              fs.mkdirSync(path.dirname(aside), { recursive: true });
              fs.renameSync(target, aside);
              movedOld.push(rel);
            }
          }
          if (fs.existsSync(markerPath)) {
            fs.mkdirSync(backup, { recursive: true });
            fs.renameSync(markerPath, path.join(backup, UNPACK_MARKER));
            markerAside = true;
          }
          for (const rel of written) {
            const target = path.join(dest, rel);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.renameSync(path.join(staging, rel), target);
            movedNew.push(rel);
          }
          fs.renameSync(path.join(staging, UNPACK_MARKER), markerPath);
        } catch (swapErr) {
          for (const rel of movedNew) {
            try {
              fs.rmSync(path.join(dest, rel), { force: true });
            } catch {
              // Already gone.
            }
          }
          for (const rel of movedOld) {
            const target = path.join(dest, rel);
            try {
              fs.mkdirSync(path.dirname(target), { recursive: true });
              fs.renameSync(path.join(backup, rel), target);
            } catch {
              // Already back, or gone.
            }
          }
          if (markerAside) {
            try {
              fs.renameSync(path.join(backup, UNPACK_MARKER), markerPath);
            } catch {
              // Already back, or gone.
            }
          }
          throw swapErr;
        }
        pruneEmptyDirs(
          dest,
          movedOld.map((rel) => path.join(dest, rel)),
        );
        fs.rmSync(backup, { recursive: true, force: true });
        fs.rmSync(staging, { recursive: true, force: true });
      }
    } catch {
      try {
        fs.rmSync(staging, { recursive: true, force: true });
      } catch {
        // Already gone.
      }
      try {
        fs.rmSync(backup, { recursive: true, force: true });
      } catch {
        // Already gone.
      }
      return { note: "That archive could not be unpacked." };
    }
    for (const rel of written) {
      const target = path.join(dest, rel);
      try {
        const stat = fs.statSync(target);
        this.sights.set(target, { size: stat.size, mtimeMs: stat.mtimeMs, since: this.now() - CHARACTER_STABLE_MS });
      } catch {
        // The scan right after this lists it on its own schedule.
      }
    }
    return { note: "" };
  }

  private bindWatchers(folder: string): void {
    this.closeWatchers();
    this.boundFolder = folder;
    if (!this.isDirectory(folder)) return;
    const dirs = [folder];
    try {
      for (const name of fs.readdirSync(folder)) {
        if (name.startsWith(".")) continue;
        const abs = path.join(folder, name);
        let stat: fs.Stats;
        try {
          stat = fs.lstatSync(abs);
        } catch {
          continue;
        }
        if (stat.isDirectory() && !stat.isSymbolicLink()) dirs.push(abs);
      }
    } catch {
      return;
    }
    for (const dir of dirs) {
      try {
        this.handles.push(this.watch(dir, () => this.poke()));
      } catch {
        // The directory disappeared between the listing and the watch.
      }
    }
  }

  private poke(): void {
    this.cancelDebounce?.();
    this.cancelDebounce = this.schedule(CHARACTER_WATCH_DEBOUNCE_MS, () => {
      this.cancelDebounce = null;
      this.scan(this.folder(), this.isDirectory(this.folder()));
      if (this.started) this.bindWatchers(this.folder());
    });
  }

  private armStability(waiting: boolean): void {
    if (!waiting) {
      this.cancelStability?.();
      this.cancelStability = null;
      return;
    }
    if (this.cancelStability) return;
    this.cancelStability = this.schedule(CHARACTER_STABLE_MS, () => {
      this.cancelStability = null;
      this.scan(this.folder(), this.isDirectory(this.folder()));
      if (this.started) this.bindWatchers(this.folder());
    });
  }

  private closeWatchers(): void {
    for (const handle of this.handles) {
      try {
        handle.close();
      } catch {
        // Already closed.
      }
    }
    this.handles = [];
  }

  private isDirectory(folder: string): boolean {
    try {
      return fs.statSync(folder).isDirectory();
    } catch {
      return false;
    }
  }
}

function pthProblem(file: string, size: number): string {
  if (size < CHARACTER_PTH_MIN_BYTES) return "This file is too small to be a voice model.";
  if (size > CHARACTER_PTH_MAX_BYTES) return "This file is over the size limit.";
  const header = Buffer.alloc(4);
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, "r");
    if (fs.readSync(fd, header, 0, 4, 0) < 4 || !header.equals(ZIP_MAGIC)) return "This file is not a voice model archive.";
  } catch {
    return "This file is not a voice model archive.";
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
  const listed = listZipFile(file, {
    maxBytes: CHARACTER_PTH_MAX_BYTES,
    maxEntries: 65_535,
    // Inspection only reads the central directory. Tensor payloads stay on disk.
    maxUncompressed: Number.MAX_SAFE_INTEGER,
  });
  if (!listed.ok) return listed.error === "That archive is too large." ? "This file is over the size limit." : "This file is not a voice model archive.";
  if (!zipHasPickleMember(listed.entries.map((entry) => entry.name))) return "This file is not a voice model archive.";
  return "";
}

function zipProblem(file: string, size: number): string {
  if (size > CHARACTER_ZIP_MAX_UNCOMPRESSED) return "That archive is too large.";
  const listed = listZipFile(file, {
    maxBytes: CHARACTER_ZIP_MAX_UNCOMPRESSED,
    maxEntries: CHARACTER_ZIP_MAX_ENTRIES,
    maxUncompressed: CHARACTER_ZIP_MAX_UNCOMPRESSED,
  });
  if (!listed.ok) return listed.error;
  for (const entry of listed.entries) {
    if (entry.name.endsWith("/")) continue;
    if (isZipSymlink(entry.external)) return "That archive was refused.";
    if (!safeChildPath(path.join(path.parse(file).root, "voice-zip"), entry.name)) return "That archive contains a path that leaves the folder.";
    const kind = voiceBundleKind(entry.name);
    if (!kind) continue;
    const maxOut = kind === "pth" ? CHARACTER_PTH_MAX_BYTES : kind === "index" ? CHARACTER_INDEX_MAX_BYTES : CHARACTER_TEXT_MAX_BYTES;
    if (entry.uncompressed > maxOut) return "That archive is too large.";
  }
  return "";
}

function isZipSymlink(external: number): boolean {
  return ((external >>> 16) & 0o170000) === 0o120000;
}

function readMarker(file: string): { bytes: number; mtimeMs: number; files: string[] | null } | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { bytes?: unknown; mtimeMs?: unknown; files?: unknown };
    if (typeof parsed.bytes !== "number" || typeof parsed.mtimeMs !== "number") return null;
    const files = Array.isArray(parsed.files) ? parsed.files.filter((entry): entry is string => typeof entry === "string") : null;
    return { bytes: parsed.bytes, mtimeMs: parsed.mtimeMs, files };
  } catch {
    return null;
  }
}

/**
 * Remove directories that deleted files leave empty, walking up to (but
 * not including) `root`. A directory holding anything — a foreign file
 * counts — is left in place.
 */
function pruneEmptyDirs(root: string, removedFiles: readonly string[]): void {
  const dirs = new Set<string>();
  for (const file of removedFiles) {
    let dir = path.dirname(file);
    while (dir !== root && dir.startsWith(root + path.sep)) {
      dirs.add(dir);
      dir = path.dirname(dir);
    }
  }
  const deepestFirst = [...dirs].sort((a, b) => b.split(path.sep).length - a.split(path.sep).length);
  for (const dir of deepestFirst) {
    try {
      fs.rmdirSync(dir);
    } catch {
      // Not empty, or already gone. Either way it stays.
    }
  }
}

function readCache(file: string): VoiceCache | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { version?: unknown; voices?: unknown };
    if (parsed.version !== 1 || !parsed.voices || typeof parsed.voices !== "object") return null;
    const voices: Record<string, CacheRow> = {};
    for (const [id, value] of Object.entries(parsed.voices as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const row = value as Partial<CacheRow>;
      if (typeof row.bytes !== "number" || typeof row.mtimeMs !== "number" || typeof row.indexBytes !== "number") continue;
      if (row.status !== "needs-setup" && row.status !== "unsafe") continue;
      const stored: CacheRow = {
        bytes: row.bytes,
        mtimeMs: row.mtimeMs,
        indexBytes: row.indexBytes,
        // Rows written before the index mtime was recorded read as 0, which
        // never matches a real index file, so those voices are re-inspected.
        indexMtimeMs: typeof row.indexMtimeMs === "number" ? row.indexMtimeMs : 0,
        status: row.status,
        note: typeof row.note === "string" ? row.note : "",
      };
      if (typeof row.sr === "number") stored.sr = row.sr;
      if (row.version === "v1" || row.version === "v2") stored.version = row.version;
      if (typeof row.f0 === "boolean") stored.f0 = row.f0;
      if (typeof row.indexOk === "boolean") stored.indexOk = row.indexOk;
      voices[id] = stored;
    }
    return { version: 1, voices };
  } catch {
    return null;
  }
}

function contained(root: string, file: string): boolean {
  try {
    const base = fs.realpathSync(root);
    if (fs.lstatSync(file).isSymbolicLink()) return false;
    const target = fs.realpathSync(file);
    const rel = path.relative(base, target);
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function writeCache(file: string, cache: VoiceCache): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache));
    chmodPrivate(tmp, 0o600);
    fs.renameSync(tmp, file);
    chmodPrivate(file, 0o600);
  } catch {
    // A shutdown can remove the folder before the cache lands. The next scan writes it again.
  }
}

function defaultSchedule(ms: number, fn: () => void): () => void {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
}

function defaultWatch(dir: string, onEvent: () => void): { close(): void } {
  const watcher = fs.watch(dir, { persistent: false }, () => onEvent());
  watcher.on("error", () => undefined);
  return {
    close() {
      watcher.close();
    },
  };
}
