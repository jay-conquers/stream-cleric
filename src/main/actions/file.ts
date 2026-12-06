import path from "node:path";
import { readBrandEnvFlag } from "../../shared/brand";
import { ACTIONS_NEWER_MESSAGE, normalizeActions } from "../../shared/actions";
import { editorRule, rulesFromFile, storedRule, validateRules, type EditorRule } from "../../shared/actions-form";
import { defaultConfigGuard, type ConfigGuard } from "../../shared/config-guard";
import { jsonObject } from "../../shared/record";
import { writePrivateJson } from "../../shared/private-file";

export function actionsAreEnabled(dir: string, guard: ConfigGuard = defaultConfigGuard): boolean {
  const loaded = loadActions(actionsFile(dir), guard);
  if (loaded.state !== "ready") return false;
  const read = normalizeActions(loaded.raw);
  return read.status === "ready" && read.config.enabled;
}

export function actionsFile(dir: string): string {
  return path.join(dir, "actions.json");
}

export interface ActionsDisk {
  enabled: boolean;
  refused: boolean;
  message: string;
  rules: EditorRule[];
}

function newer(raw: unknown): boolean {
  const row = jsonObject(raw);
  if (!row || !("version" in row)) return false;
  return typeof row.version !== "number" || !Number.isInteger(row.version) || row.version > 1;
}

type LoadedActions =
  | { state: "missing" }
  | { state: "ready"; raw: Record<string, unknown> }
  | { state: "newer" }
  | { state: "corrupt"; notice: string; canWrite: boolean }
  | { state: "blocked"; notice: string };

function loadActions(file: string, guard: ConfigGuard): LoadedActions {
  const read = guard.readUserJson(file, { using: "actions turned off" });
  if (read.kind === "missing") return { state: "missing" };
  if (read.kind === "blocked") return { state: "blocked", notice: read.notice };
  if (read.kind === "corrupt") return { state: "corrupt", notice: read.notice, canWrite: read.backupPath !== null };
  if (newer(read.value)) {
    guard.protectFile(file, ACTIONS_NEWER_MESSAGE);
    return { state: "newer" };
  }
  return { state: "ready", raw: read.value };
}

export function readActionsDisk(dir: string, guard: ConfigGuard = defaultConfigGuard): ActionsDisk {
  const loaded = loadActions(actionsFile(dir), guard);
  if (loaded.state === "missing") return { enabled: false, refused: false, message: "", rules: [] };
  if (loaded.state === "newer") return { enabled: false, refused: true, message: ACTIONS_NEWER_MESSAGE, rules: [] };
  if (loaded.state === "blocked") return { enabled: false, refused: true, message: loaded.notice, rules: [] };
  if (loaded.state === "corrupt") {
    return { enabled: false, refused: !loaded.canWrite, message: loaded.notice, rules: [] };
  }
  const read = normalizeActions(loaded.raw);
  if (read.status !== "ready") return { enabled: false, refused: true, message: read.message, rules: [] };
  return { enabled: read.config.enabled, refused: false, message: "", rules: rulesFromFile(read.config) };
}

function editable(file: string, guard: ConfigGuard): Record<string, unknown> {
  const loaded = loadActions(file, guard);
  if (loaded.state === "newer") throw new Error(ACTIONS_NEWER_MESSAGE);
  if (loaded.state === "blocked" || (loaded.state === "corrupt" && !loaded.canWrite)) {
    throw new Error(loaded.state === "blocked" ? loaded.notice : loaded.notice);
  }
  if (loaded.state === "ready") return loaded.raw;
  return { version: 1, rules: [] };
}

export function writeActionsEnabled(dir: string, enabled: boolean, guard: ConfigGuard = defaultConfigGuard): Promise<ActionsDisk> {
  const file = actionsFile(dir);
  const row = editable(file, guard);
  const version = typeof row.version === "number" && Number.isInteger(row.version) && row.version >= 1 ? row.version : 1;
  return writePrivateJson(file, { ...row, version, enabled }).then(() => {
    guard.markReplaced(file);
    return readActionsDisk(dir, guard);
  });
}

export function writeActionsRules(dir: string, rules: readonly unknown[], guard: ConfigGuard = defaultConfigGuard): Promise<ActionsDisk> {
  const editors = rules.map((rule) => editorRule(rule));
  const errors = validateRules(editors, { allowPrivateHttp: readBrandEnvFlag("HOOK_PRIVATE_HTTP") });
  if (errors.length > 0) throw new Error(errors[0]);
  const file = actionsFile(dir);
  const row = editable(file, guard);
  const rawRules = Array.isArray(row.rules) ? row.rules : [];
  const version = typeof row.version === "number" && Number.isInteger(row.version) && row.version >= 1 ? row.version : 1;
  return writePrivateJson(file, {
    ...row,
    version,
    rules: editors.map((rule) => storedRule(rule, jsonObject(rawRules.find((item) => jsonObject(item)?.id === rule.id)))),
  }).then(() => {
    guard.markReplaced(file);
    return readActionsDisk(dir, guard);
  });
}
