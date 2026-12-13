import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return full.endsWith(".ts") || full.endsWith(".tsx") ? [full] : [];
  });
}

/** Value imports only. `import type` and `export type` do not pull a module in at runtime. */
function valueImports(file: string): string[] {
  return [...readFileSync(file, "utf8").matchAll(/^(import|export)(?!\s+type\b)[^;]*?from "([^"]+)"/gm)].map((match) => match[2]);
}

/** Every static or dynamic module specifier, including type-only imports. */
function moduleSpecifiers(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const from = [...text.matchAll(/^(?:import|export)[^;]*?from ["']([^"']+)["']/gm)].map((match) => match[1]);
  const dynamic = [...text.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]);
  return [...from, ...dynamic];
}

const BOT_ENTRY = /(?:^|\/)packages\/bot\/src\/index(?:\.ts)?$/;

describe("package boundaries", () => {
  it("the bot service imports shared code and not the desk", () => {
    for (const file of sourceFiles("packages/bot/src")) {
      for (const spec of moduleSpecifiers(file)) {
        expect(spec, file).not.toMatch(/(?:^|\/)electron$|src\/main|src\/renderer|src\/preload|packages\/relay/);
        if (spec.includes("/src/")) expect(spec, file).toMatch(/\/src\/shared\//);
      }
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/from "electron"/);
      expect(text, file).not.toMatch(/src\/main|src\/renderer/);
    }
  });

  it("the relay imports shared code and not the desk or the bot", () => {
    for (const file of sourceFiles("packages/relay/src")) {
      for (const spec of moduleSpecifiers(file)) {
        expect(spec, file).not.toMatch(/(?:^|\/)electron$|src\/main|src\/renderer|src\/preload|packages\/bot/);
        if (spec.includes("/src/")) expect(spec, file).toMatch(/\/src\/shared\//);
      }
    }
  });

  it("shared code does not import the desk, the bot, or the relay", () => {
    for (const file of sourceFiles("src/shared")) {
      for (const spec of moduleSpecifiers(file)) {
        expect(spec, file).not.toMatch(/(?:^|\/)electron$|src\/main|src\/renderer|src\/preload|packages\/bot|packages\/relay/);
      }
    }
  });

  it("the desk reaches the bot only through its public entry", () => {
    for (const file of sourceFiles("src/main")) {
      for (const spec of moduleSpecifiers(file)) {
        if (!spec.includes("packages/bot")) continue;
        expect(spec, file).toMatch(BOT_ENTRY);
      }
    }
  });

  it("the window and the preload do not import the bot or the relay", () => {
    for (const file of [...sourceFiles("src/renderer"), ...sourceFiles("src/preload")]) {
      for (const spec of moduleSpecifiers(file)) {
        expect(spec, file).not.toMatch(/packages\/bot|packages\/relay/);
      }
    }
  });

  it("the renderer does not import Electron or the desktop process", () => {
    for (const file of sourceFiles("src/renderer")) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/from "electron"/);
      expect(text, file).not.toMatch(/from "[^"]*\/main\//);
    }
  });

  it("the renderer does not reach a shared module that needs Node", () => {
    const reached = reachable(sourceFiles("src/renderer"));
    const nodeShared = [...reached].filter((file) => isNodeShared(file));
    expect(nodeShared, "split the Node part out of shared before the window imports it").toEqual([]);
  });

  it("only the main process imports electron-updater", () => {
    const roots = ["src", "packages"].flatMap((dir) => sourceFiles(dir));
    const importers = roots.flatMap((file) => {
      const text = readFileSync(file, "utf8");
      const dynamic = [...text.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]);
      const specs = [...valueImports(file), ...dynamic];
      return specs.some((spec) => spec === "electron-updater" || spec.startsWith("electron-updater/"))
        ? [path.relative(process.cwd(), file).split(path.sep).join("/")]
        : [];
    });
    expect(importers.sort()).toEqual(["src/main/app-updater.ts"]);
  });

  it("shared update comparison does not import Node", () => {
    const text = readFileSync("src/shared/app-update.ts", "utf8");
    expect(text).not.toMatch(/from "node:/);
    expect(text).not.toMatch(/electron-updater/);
    expect(text).not.toMatch(/from "electron"/);
  });

  it("registers invoke handlers only through the desk sender guard", () => {
    // handled() in guard.ts is the one place ipc.handle may appear; the MCP
    // confirm dialog's two handlers check their own window's sender inline.
    // Any other ipc.handle/ipcMain.handle registration would answer windows
    // the desk never vetted (the polls channels did exactly this).
    const allowed: Record<string, readonly string[]> = {
      "src/main/index.ts": ["app:mcp-confirm-read", "app:mcp-confirm-answer"],
    };
    const offenders: string[] = [];
    for (const file of sourceFiles("src/main")) {
      const rel = path.relative(process.cwd(), file).split(path.sep).join("/");
      if (rel === "src/main/ipc/guard.ts") continue;
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/\bipc(?:Main)?\.handle\(\s*"([^"]+)"/g)) {
        if (!(allowed[rel] ?? []).includes(match[1])) offenders.push(`${rel}: ${match[1]}`);
      }
      if (/\bipc(?:Main)?\.handle\(\s*(?!")/.test(text)) offenders.push(`${rel}: non-literal channel`);
    }
    expect(offenders).toEqual([]);
  });

  it("only the window file in src/main imports Electron", () => {
    const importers: string[] = [];
    for (const file of sourceFiles("src/main")) {
      const text = readFileSync(file, "utf8");
      const value = valueImports(file).some((spec) => spec === "electron" || spec.startsWith("electron/"));
      const dynamic = /import\(\s*["']electron(?:\/[^"']*)?["']\s*\)/.test(text) || /require\(\s*["']electron(?:\/[^"']*)?["']\s*\)/.test(text);
      if (value || dynamic) importers.push(path.relative(process.cwd(), file).split(path.sep).join("/"));
    }
    expect(importers.sort()).toEqual(["src/main/index.ts"]);
  });
});

/** Files a value import can load, including re-exports. Type-only imports are skipped. */
function reachable(starts: string[]): Set<string> {
  const seen = new Set<string>();
  const queue = [...starts];
  while (queue.length > 0) {
    const file = queue.pop();
    if (!file || seen.has(file)) continue;
    seen.add(file);
    for (const spec of valueImports(file)) {
      const next = resolveSource(file, spec);
      if (next) queue.push(next);
    }
  }
  return seen;
}

function resolveSource(from: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const base = path.resolve(path.dirname(from), spec);
  const candidates = spec.endsWith(".ts") || spec.endsWith(".tsx")
    ? [base]
    : [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")];
  return candidates.find((candidate) => {
    try {
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  }) ?? null;
}

function isNodeShared(file: string): boolean {
  const rel = path.relative(process.cwd(), file).split(path.sep).join("/");
  if (!rel.startsWith("src/shared/")) return false;
  if (rel === "src/shared/paths.ts" || rel === "src/shared/config-guard.ts") return true;
  return valueImports(file).some((spec) => spec.startsWith("node:"));
}
