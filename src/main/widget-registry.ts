/**
 * Read registries.json and, only when asked, fetch an index or a package.
 * Fetch checks sha256 and returns bytes. It does not install. The confirm
 * screen is the existing package importer.
 */

import fs from "node:fs";
import path from "node:path";
import {
  chooseRegistryUpdates,
  readRegistryList,
  registryEntries,
  registryEntry,
  type RegistryEntry,
  type RegistrySource,
  type RegistryUpdate,
  type WidgetRegistry,
} from "../shared/widget-registry";
import { WIDGET_ZIP_BYTES, httpsUrlProblem } from "../shared/widget-package";
import { downloadPackage, fetchPackage, type PackageFetcher } from "./widget-packages";

export const REGISTRY_INDEX_BYTES = 256 * 1024;

export class FileWidgetRegistry implements WidgetRegistry {
  readonly id: string;
  private readonly indexUrl: string;

  constructor(source: { id: string; indexUrl?: string }, private readonly fetcher: PackageFetcher) {
    this.id = source.id;
    this.indexUrl = source.indexUrl ?? "";
  }

  async list(): Promise<RegistryEntry[]> {
    if (!this.indexUrl) throw new Error("That registry has no index URL.");
    const bytes = await downloadHttps(this.indexUrl, REGISTRY_INDEX_BYTES, this.fetcher);
    let value: unknown;
    try {
      value = JSON.parse(Buffer.from(bytes).toString("utf8"));
    } catch {
      throw new Error("That registry index is not JSON.");
    }
    return registryEntries(value);
  }

  async fetch(entry: RegistryEntry): Promise<Uint8Array> {
    const checked = registryEntry(entry);
    return downloadPackage(checked.url, checked.sha256, WIDGET_ZIP_BYTES, this.fetcher);
  }
}

export function loadRegistryFile(file: string): { sources: RegistrySource[]; notice: string } {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { sources: [], notice: "" };
    return { sources: [], notice: "registries.json could not be read. The file was left unchanged." };
  }
  if (text.trim() === "") return { sources: [], notice: "registries.json is empty. The file was left unchanged." };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { sources: [], notice: "registries.json is not valid JSON. The file was left unchanged." };
  }
  const parsed = readRegistryList(value);
  return { sources: parsed.sources, notice: parsed.problems.join(" ") };
}

export async function checkRegistries(
  sources: readonly RegistrySource[],
  installed: readonly { id: string; version: string }[],
  fetcher: PackageFetcher,
): Promise<{ updates: RegistryUpdate[]; offers: RegistryEntry[]; notice: string }> {
  const notices: string[] = [];
  const entries: RegistryEntry[] = [];
  for (const source of sources) {
    try {
      entries.push(...await new FileWidgetRegistry(source, fetcher).list());
    } catch (err) {
      const message = err instanceof Error ? err.message : "That registry check failed.";
      notices.push(`Could not check ${source.id}. ${message}`);
    }
  }
  const chosen = chooseRegistryUpdates(installed, entries);
  return {
    updates: chosen.map((item) => item.update),
    offers: chosen.map((item) => item.entry),
    notice: notices.join(" "),
  };
}

export function registryPath(dir: string): string {
  return path.join(dir, "registries.json");
}

export function defaultRegistryFetcher(): PackageFetcher {
  return fetchPackage;
}

export async function downloadHttps(url: string, limit: number, fetcher: PackageFetcher): Promise<Uint8Array> {
  const problem = httpsUrlProblem(url);
  if (problem) throw new Error(problem);
  let current = url;
  let redirects = 0;
  for (;;) {
    const response = await fetcher(current);
    if (response.status >= 300 && response.status < 400) {
      redirects += 1;
      if (redirects > 1) throw new Error("That download redirected more than once.");
      const next = response.location ? new URL(response.location, current).href : "";
      const nextProblem = httpsUrlProblem(next);
      if (nextProblem) throw new Error(nextProblem);
      current = next;
      continue;
    }
    if (response.status !== 200) throw new Error(`That download returned ${response.status}.`);
    if (response.body.byteLength > limit) {
      throw new Error(`That download is ${response.body.byteLength} bytes. The limit is ${limit} bytes.`);
    }
    return response.body;
  }
}
