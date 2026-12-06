/**
 * Registry types for overlay packages. This file does not fetch, install, or
 * choose a default registry. A missing list means there is nothing to check.
 */

import { jsonObject } from "./record";
import { SPDX_LICENSE_IDS } from "./spdx-licenses";
import { compareSemver, httpsUrlProblem, sha256Problem, validPackageId, validSemver } from "./widget-package";

export const REGISTRY_LIST_CAP = 8;
export const REGISTRY_INDEX_CAP = 100;

const REGISTRY_ID = /^[a-z0-9](?:[a-z0-9.-]{0,30}[a-z0-9])?$/;

export interface RegistrySource {
  id: string;
  indexUrl: string;
}

export interface RegistryEntry {
  id: string;
  version: string;
  url: string;
  sha256: string;
  license: string;
  author: string;
  attribution: string;
  minApp: string;
  api: 1;
}

export interface WidgetRegistry {
  id: string;
  list(): Promise<RegistryEntry[]>;
  fetch(entry: RegistryEntry): Promise<Uint8Array>;
}

/** A newer published version of a package that is already installed. The download URL stays in the main process. */
export interface RegistryUpdate {
  id: string;
  installed: string;
  version: string;
  author: string;
  license: string;
  attribution: string;
}

export function readRegistryList(value: unknown): { sources: RegistrySource[]; problems: string[] } {
  if (!Array.isArray(value)) return { sources: [], problems: ["registries.json must be a list."] };
  const sources: RegistrySource[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  const rows = value.length > REGISTRY_LIST_CAP ? value.slice(0, REGISTRY_LIST_CAP) : value;
  if (value.length > REGISTRY_LIST_CAP) problems.push("registries.json lists more than 8 registries.");
  for (const item of rows) {
    const row = jsonObject(item);
    if (!row) {
      problems.push("A registry row must be an object.");
      continue;
    }
    const id = row.id;
    if (typeof id !== "string" || !REGISTRY_ID.test(id)) {
      problems.push("A registry id must be lowercase letters, numbers, dots, or hyphens.");
      continue;
    }
    if (seen.has(id)) {
      problems.push(`The registry ${id} is listed more than once.`);
      continue;
    }
    const indexUrl = row.indexUrl;
    if (typeof indexUrl !== "string") {
      problems.push(`The registry ${id} needs an https index URL.`);
      continue;
    }
    const urlProblem = httpsUrlProblem(indexUrl);
    if (urlProblem) {
      problems.push(`The registry ${id}: ${urlProblem}`);
      continue;
    }
    seen.add(id);
    sources.push({ id, indexUrl });
  }
  return { sources, problems };
}

export function registryEntry(value: unknown): RegistryEntry {
  const row = jsonObject(value);
  if (!row) throw new Error("That registry entry is not an object.");
  const id = row.id;
  if (typeof id !== "string" || !validPackageId(id)) throw new Error("That registry entry has a package id this build cannot use.");
  const version = row.version;
  if (typeof version !== "string" || !validSemver(version)) throw new Error("That registry entry has a version this build cannot use.");
  const url = row.url;
  if (typeof url !== "string") throw new Error("That registry entry is missing a URL.");
  const urlProblem = httpsUrlProblem(url);
  if (urlProblem) throw new Error(urlProblem);
  const digest = row.sha256;
  if (typeof digest !== "string" || sha256Problem(digest)) throw new Error("That sha256 is not 64 hex characters.");
  const license = row.license;
  if (license !== "" && (typeof license !== "string" || !SPDX_LICENSE_IDS.has(license))) {
    throw new Error(`That license is not an SPDX identifier: ${shown(license)}.`);
  }
  if (row.api !== 1) throw new Error("That registry entry uses an API this build does not know.");
  const minApp = row.minApp;
  if (typeof minApp !== "string" || !validSemver(minApp)) throw new Error("That registry entry has a minApp this build cannot use.");
  return {
    id,
    version,
    url,
    sha256: digest.trim().toLowerCase(),
    license,
    author: plain(row.author, "author"),
    attribution: plain(row.attribution, "attribution"),
    minApp,
    api: 1,
  };
}

export function registryEntries(value: unknown): RegistryEntry[] {
  if (!Array.isArray(value)) throw new Error("That registry index is not a list.");
  if (value.length > REGISTRY_INDEX_CAP) throw new Error("That registry index lists more than 100 widgets.");
  return value.map((item) => registryEntry(item));
}

export function chooseRegistryUpdates(
  installed: readonly { id: string; version: string }[],
  entries: readonly RegistryEntry[],
): { update: RegistryUpdate; entry: RegistryEntry }[] {
  const installedVersion = new Map<string, string>();
  for (const item of installed) {
    const current = installedVersion.get(item.id);
    if (!current || compareSemver(item.version, current) > 0) installedVersion.set(item.id, item.version);
  }
  const best = new Map<string, RegistryEntry>();
  for (const entry of entries) {
    const currentVersion = installedVersion.get(entry.id);
    if (!currentVersion || compareSemver(currentVersion, entry.version) >= 0) continue;
    const chosen = best.get(entry.id);
    if (!chosen || compareSemver(entry.version, chosen.version) > 0) best.set(entry.id, entry);
  }
  return [...best.values()].map((entry) => ({
    entry,
    update: {
      id: entry.id,
      installed: installedVersion.get(entry.id) ?? entry.version,
      version: entry.version,
      author: entry.author,
      license: entry.license,
      attribution: entry.attribution,
    },
  }));
}

function plain(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} must be text.`);
  if (value.length > 80) throw new Error(`${label} is longer than 80 characters.`);
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error(`${label} must be plain text.`);
  return value;
}

function shown(value: unknown): string {
  if (typeof value === "string") return value.slice(0, 40);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "that value";
}
