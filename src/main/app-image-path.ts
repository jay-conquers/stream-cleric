/**
 * Finds the AppImage this process was started from.
 *
 * AppImageLauncher's binfmt interpreter runs the file without setting APPIMAGE.
 * electron-updater then treats the app as inactive and logs that only to its
 * own logger, which this app had set to discard every line. The path is taken
 * from the environment, the arguments, the parent command lines, the mount
 * that covers this process, or AppImageLauncher's integrated copy. A path is
 * used only when it is an existing file whose name ends in .AppImage.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { brand } from "../shared/brand";
import { PREVIOUS_APPIMAGE_NAME } from "../shared/app-update";

const APPIMAGE_PREFIX = "StreamCleric";
const LAUNCHER_CONFIG = "appimagelauncher.cfg";
const WALK_LIMIT = 16;

export interface AppImageFiles {
  exists(file: string): boolean;
  realpath(file: string): string | null;
  readFile(file: string): string | null;
  list(dir: string): readonly string[] | null;
}

export interface AppImageProc {
  cmdline(pid: number): readonly string[] | null;
  environ(pid: number): Readonly<Record<string, string>> | null;
  ppid(pid: number): number | null;
  mountinfo(): string | null;
}

export interface AppImageLookup {
  platform: string;
  env: NodeJS.ProcessEnv;
  argv: readonly string[];
  pid: number;
  exe: string | null;
  home: string | null;
  files: AppImageFiles;
  proc: AppImageProc;
}

/** The running AppImage, or null when this process is not one we can replace. */
export function findRunningAppImage(lookup: AppImageLookup): string | null {
  if (lookup.platform !== "linux") return null;
  const direct = [lookup.env.APPIMAGE, lookup.env.ARGV0, ...lookup.argv];
  for (const candidate of direct) {
    const found = acceptAppImage(lookup, candidate);
    if (found) return found;
  }

  const hints: string[] = [];
  let sawLauncher = false;
  const seen = new Set<number>();
  let pid = lookup.pid;
  for (let depth = 0; depth < WALK_LIMIT && pid > 1 && !seen.has(pid); depth += 1) {
    seen.add(pid);
    const args = lookup.proc.cmdline(pid);
    if (args) {
      for (const arg of args) {
        if (arg.toLowerCase().includes("appimagelauncher")) sawLauncher = true;
        const found = acceptAppImage(lookup, arg);
        if (found) return found;
        if (looksLikeAppImage(arg)) hints.push(arg);
      }
    }
    const env = lookup.proc.environ(pid);
    if (env) {
      for (const key of ["APPIMAGE", "ARGV0"]) {
        const found = acceptAppImage(lookup, env[key]);
        if (found) return found;
        if (looksLikeAppImage(env[key])) hints.push(env[key]);
      }
    }
    const parent = lookup.proc.ppid(pid);
    if (parent == null || parent === pid) break;
    pid = parent;
  }

  for (const source of appImageMountSources(lookup.proc.mountinfo() ?? "", mountRoots(lookup))) {
    const found = acceptAppImage(lookup, source);
    if (found) return found;
    if (looksLikeAppImage(source)) hints.push(source);
  }
  return recoverIntegratedAppImage(lookup, hints, sawLauncher);
}

/**
 * Points APPIMAGE at the file this process should replace.
 * electron-updater reads that variable when a check or install runs.
 * An existing valid APPIMAGE is kept, after symlinks are resolved.
 */
export function pinAppImage(lookup: AppImageLookup): string | null {
  const found = findRunningAppImage(lookup);
  if (!found) return null;
  if (lookup.env.APPIMAGE !== found) lookup.env.APPIMAGE = found;
  return found;
}

export function nodeAppImageLookup(overrides: Partial<AppImageLookup> = {}): AppImageLookup {
  return {
    platform: overrides.platform ?? process.platform,
    env: overrides.env ?? process.env,
    argv: overrides.argv ?? process.argv,
    pid: overrides.pid ?? process.pid,
    exe: overrides.exe === undefined ? currentExe() : overrides.exe,
    home: overrides.home === undefined ? os.homedir() : overrides.home,
    files: overrides.files ?? nodeAppImageFiles(),
    proc: overrides.proc ?? nodeAppImageProc(),
  };
}

/** NUL-separated /proc command or environment bytes. A trailing NUL is dropped. */
export function fieldsFromProc(data: Buffer): string[] {
  return data.toString("utf8").split("\0").filter((field) => field.length > 0);
}

/**
 * ppid from /proc/pid/stat. The process name is in parentheses and may itself
 * contain spaces and parentheses, so the last `)` ends the name.
 */
export function parentPid(stat: string): number | null {
  const end = stat.lastIndexOf(")");
  if (end < 0) return null;
  const rest = stat.slice(end + 1).trim().split(/\s+/);
  const ppid = Number(rest[1]);
  return Number.isInteger(ppid) && ppid > 0 ? ppid : null;
}

/**
 * Mount sources whose mount point covers this process. `/` is ignored so a
 * disk device is not treated as the AppImage. Escaped mount characters
 * (`\040` for a space) are decoded.
 */
export function appImageMountSources(mountinfo: string, roots: readonly string[]): string[] {
  const sources: string[] = [];
  for (const line of mountinfo.split("\n")) {
    const row = mountRow(line);
    if (!row || row.point === "/") continue;
    const covers = roots.some((root) => coversMount(row.point, root));
    const appImageMount = row.point.includes(".mount_") || row.source.endsWith(".AppImage");
    if (covers && appImageMount) sources.push(row.source);
  }
  return sources;
}

export function nodeAppImageFiles(): AppImageFiles {
  return {
    exists(file) {
      try {
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    },
    realpath(file) {
      try {
        return fs.realpathSync(file);
      } catch {
        return null;
      }
    },
    readFile(file) {
      try {
        return fs.readFileSync(file, "utf8");
      } catch {
        return null;
      }
    },
    list(dir) {
      try {
        return fs.readdirSync(dir);
      } catch {
        return null;
      }
    },
  };
}

export function nodeAppImageProc(): AppImageProc {
  return {
    cmdline(pid) {
      const data = readProc(pid, "cmdline");
      return data ? fieldsFromProc(data) : null;
    },
    environ(pid) {
      const data = readProc(pid, "environ");
      if (!data) return null;
      const record: Record<string, string> = {};
      for (const field of fieldsFromProc(data)) {
        const eq = field.indexOf("=");
        if (eq <= 0) continue;
        record[field.slice(0, eq)] = field.slice(eq + 1);
      }
      return record;
    },
    ppid(pid) {
      const data = readProc(pid, "stat");
      return data ? parentPid(data.toString("utf8")) : null;
    },
    mountinfo() {
      try {
        return fs.readFileSync("/proc/self/mountinfo", "utf8");
      } catch {
        return null;
      }
    },
  };
}

function recoverIntegratedAppImage(lookup: AppImageLookup, hints: readonly string[], sawLauncher: boolean): string | null {
  const home = lookup.home;
  if (!home) return null;
  const destination = launcherDestination(lookup, home);
  const fromHints: string[] = [];
  for (const hint of hints) {
    const base = path.basename(hint);
    if (!base.startsWith(APPIMAGE_PREFIX) && !sawLauncher) continue;
    const found = acceptAppImage(lookup, path.join(destination, base));
    if (found && !fromHints.includes(found)) fromHints.push(found);
  }
  if (fromHints.length === 1) return fromHints[0];
  if (fromHints.length > 1 || !sawLauncher) return null;

  const found = new Set<string>();
  for (const file of desktopAppImages(lookup, home)) {
    const accepted = acceptAppImage(lookup, file);
    if (accepted) found.add(accepted);
  }
  for (const name of lookup.files.list(destination) ?? []) {
    if (!name.startsWith(APPIMAGE_PREFIX) || !isAppImageName(name)) continue;
    const accepted = acceptAppImage(lookup, path.join(destination, name));
    if (accepted) found.add(accepted);
  }
  return found.size === 1 ? [...found][0] : null;
}

function desktopAppImages(lookup: AppImageLookup, home: string): string[] {
  const root = xdgDir(lookup.env, "XDG_DATA_HOME", path.join(home, ".local", "share"));
  const dir = path.join(root, "applications");
  const paths: string[] = [];
  for (const name of lookup.files.list(dir) ?? []) {
    if (!name.endsWith(".desktop")) continue;
    const text = lookup.files.readFile(path.join(dir, name));
    if (!text) continue;
    const exec = desktopExec(text);
    if (!exec) continue;
    const desktopName = desktopNameOf(text);
    const base = path.basename(exec);
    if (desktopName !== brand.displayName && !base.startsWith(APPIMAGE_PREFIX)) continue;
    paths.push(exec);
  }
  return paths;
}

function launcherDestination(lookup: AppImageLookup, home: string): string {
  const configDir = xdgDir(lookup.env, "XDG_CONFIG_HOME", path.join(home, ".config"));
  const text = lookup.files.readFile(path.join(configDir, LAUNCHER_CONFIG));
  const fallback = path.join(home, "Applications");
  if (!text) return fallback;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("[")) continue;
    const match = /^destination\s*=\s*(.*)$/.exec(trimmed);
    if (!match) continue;
    return expandHome(match[1].trim().replace(/^["']|["']$/g, ""), home) ?? fallback;
  }
  return fallback;
}

function desktopExec(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("Exec=")) continue;
    return firstToken(trimmed.slice("Exec=".length).trim());
  }
  return null;
}

function desktopNameOf(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("Name=")) return trimmed.slice("Name=".length).trim();
  }
  return "";
}

function firstToken(value: string): string | null {
  if (value.startsWith('"')) {
    const end = value.indexOf('"', 1);
    return end > 1 ? value.slice(1, end) : null;
  }
  const token = value.split(/\s+/)[0];
  return token || null;
}

function expandHome(value: string, home: string): string | null {
  if (value === "~") return home;
  if (value.startsWith("~/")) return path.join(home, value.slice(2));
  return path.isAbsolute(value) ? value : null;
}

function xdgDir(env: NodeJS.ProcessEnv, key: string, fallback: string): string {
  const value = env[key];
  return value && path.isAbsolute(value) ? value : fallback;
}

function mountRoots(lookup: AppImageLookup): string[] {
  const roots = [lookup.env.APPDIR, lookup.exe];
  return roots.filter((root): root is string => typeof root === "string" && root.length > 0);
}

function mountRow(line: string): { point: string; source: string } | null {
  const sep = line.indexOf(" - ");
  if (sep < 0) return null;
  const left = line.slice(0, sep).split(" ");
  const right = line.slice(sep + 3).split(" ");
  if (left.length < 5 || right.length < 2) return null;
  return { point: unescapeMount(left[4]), source: unescapeMount(right[1]) };
}

function coversMount(point: string, root: string): boolean {
  const normalized = point.endsWith("/") && point !== "/" ? point.slice(0, -1) : point;
  return root === normalized || root.startsWith(`${normalized}/`);
}

function unescapeMount(value: string): string {
  return value.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)));
}

function acceptAppImage(lookup: AppImageLookup, candidate: string | null | undefined): string | null {
  if (!looksLikeAppImage(candidate) || !lookup.files.exists(candidate)) return null;
  const resolved = lookup.files.realpath(candidate);
  if (resolved && resolved !== candidate && looksLikeAppImage(resolved) && lookup.files.exists(resolved)) return resolved;
  return candidate;
}

function looksLikeAppImage(file: string | null | undefined): file is string {
  if (!file || !path.isAbsolute(file)) return false;
  if (file.includes("\0") || file.includes("\n") || file.includes("\r")) return false;
  return isAppImageName(path.basename(file));
}

function isAppImageName(name: string): boolean {
  if (!name.endsWith(".AppImage")) return false;
  if (name === PREVIOUS_APPIMAGE_NAME || name.endsWith(".incoming") || name.endsWith(".bak")) return false;
  if (name.startsWith(".")) return false;
  return true;
}

function readProc(pid: number, name: string): Buffer | null {
  try {
    return fs.readFileSync(`/proc/${pid}/${name}`);
  } catch {
    return null;
  }
}

function currentExe(): string | null {
  try {
    return fs.readlinkSync("/proc/self/exe");
  } catch {
    return process.execPath || null;
  }
}
