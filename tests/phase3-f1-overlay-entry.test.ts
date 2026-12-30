import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildSync } from "esbuild";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entrypointSource = path.join(repoRoot, "packages/bot/docker-entrypoint.cjs");
const KEY = "HOSTED_SIGNER_KEY_TEST_VALUE_do_not_leak_0123456789";
const tmpRoots: string[] = [];

afterAll(() => {
  for (const root of tmpRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function tmpRoot(label: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `cleric-f1-${label}-`));
  tmpRoots.push(root);
  return root;
}

/** A clean child env: no inherited hosted contract from the test process. */
function cleanEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith("STREAMCLERIC_")) delete env[name];
  }
  return { ...env, ...overrides };
}

/** Poll a file until its whole contents satisfy `accept` (never read a partial write). */
function waitFor(file: string, accept: (text: string) => boolean, timeoutMs = 8000): Promise<string> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      try {
        const text = fs.readFileSync(file, "utf8");
        if (accept(text)) {
          resolve(text);
          return;
        }
      } catch {
        // Not there yet.
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error(`timed out waiting for ${file}`));
        return;
      }
      setTimeout(tick, 25);
    };
    tick();
  });
}

function waitForEnv(file: string): Promise<Record<string, string>> {
  return waitFor(file, (text) => {
    try {
      return typeof JSON.parse(text) === "object";
    } catch {
      return false;
    }
  }).then((text) => JSON.parse(text) as Record<string, string>);
}

function waitForNonEmpty(file: string): Promise<string> {
  return waitFor(file, (text) => text.trim().length > 0);
}

function waitForSignal(file: string): Promise<string> {
  return waitFor(file, (text) => text === "SIGTERM");
}

function waitForExit(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => child.on("exit", (code) => resolve(code)));
}

/** Copy the real entrypoint beside stubs that record their environment and pid. */
function appWithStubs(root: string): { app: string; data: string; entrypoint: string } {
  const app = path.join(root, "app");
  fs.mkdirSync(app, { recursive: true });
  const entrypoint = path.join(app, "docker-entrypoint.cjs");
  fs.copyFileSync(entrypointSource, entrypoint);
  const stub = (name: string) => `"use strict";
const fs = require("node:fs");
fs.writeFileSync(process.env.${name}_ENV_OUT, JSON.stringify(process.env));
fs.writeFileSync(process.env.${name}_PID_OUT, String(process.pid));
const bye = () => {
  fs.writeFileSync(process.env.${name}_SIG_OUT, "SIGTERM");
  process.exit(0);
};
process.on("SIGTERM", bye);
process.on("SIGINT", bye);
const code = process.env.${name}_EXIT_CODE;
if (code) {
  const delay = Number(process.env.${name}_EXIT_DELAY_MS || 0);
  if (delay > 0) setTimeout(() => process.exit(Number(code)), delay);
  else process.exit(Number(code));
}
setInterval(() => {}, 1000);
`;
  fs.writeFileSync(path.join(app, "overlay.cjs"), stub("OVERLAY"));
  fs.writeFileSync(path.join(app, "bot.cjs"), stub("BOT"));
  return { app, data: path.join(root, "data"), entrypoint };
}

function spawnEntrypoint(entrypoint: string, env: NodeJS.ProcessEnv): ChildProcess {
  return spawn(process.execPath, [entrypoint], { env, stdio: "ignore" });
}

/** The stub output files a hosted run writes, under `root`. */
function hostedFiles(root: string) {
  return {
    overlayEnv: path.join(root, "overlay-env.json"),
    overlayPid: path.join(root, "overlay-pid"),
    overlaySig: path.join(root, "overlay-sig"),
    botEnv: path.join(root, "bot-env.json"),
    botPid: path.join(root, "bot-pid"),
    botSig: path.join(root, "bot-sig"),
  };
}

/** The hosted contract the entrypoint expects, with every stub output under `root`. */
function hostedEnv(root: string, data: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const files = hostedFiles(root);
  return cleanEnv({
    STREAMCLERIC_BOT_DIR: data,
    STREAMCLERIC_HOSTED: "1",
    STREAMCLERIC_TENANT_ID: "tenant-alpha",
    STREAMCLERIC_SIGNER_KEY: KEY,
    STREAMCLERIC_CLAIM_EPOCH: "3",
    STREAMCLERIC_OVERLAY_BIND: "127.0.0.1",
    STREAMCLERIC_OVERLAY_HOSTNAME: "tenant-alpha.overlay.cantriplabs.com",
    OVERLAY_ENV_OUT: files.overlayEnv,
    OVERLAY_PID_OUT: files.overlayPid,
    OVERLAY_SIG_OUT: files.overlaySig,
    BOT_ENV_OUT: files.botEnv,
    BOT_PID_OUT: files.botPid,
    BOT_SIG_OUT: files.botSig,
    ...extra,
  });
}

function killStub(pidFile: string): void {
  try {
    const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
    if (Number.isInteger(pid) && pid > 0) process.kill(pid);
  } catch {
    // Already gone, or never started.
  }
}

/**
 * Tear down a still-live entrypoint and any stub children it leaves behind.
 * On POSIX the entrypoint forwards the signal; on Windows the kill is a hard
 * termination, so the stub pids have to be killed directly or they outlive
 * the test.
 */
async function stopMachine(child: ChildProcess, stubPidFiles: string[]): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    await waitForExit(child);
  }
  for (const pidFile of stubPidFiles) killStub(pidFile);
}

describe("F1 docker entrypoint custody", () => {
  it("gives the key to the overlay child only", async () => {
    const root = tmpRoot("hosted");
    const { data, entrypoint } = appWithStubs(root);
    const files = hostedFiles(root);
    const child = spawnEntrypoint(entrypoint, hostedEnv(root, data));

    try {
      const [overlayEnv, botEnv] = await Promise.all([waitForEnv(files.overlayEnv), waitForEnv(files.botEnv)]);
      expect(overlayEnv.STREAMCLERIC_SIGNER_KEY).toBe(KEY);
      expect(botEnv.STREAMCLERIC_SIGNER_KEY).toBeUndefined();
      expect(JSON.stringify(botEnv)).not.toContain(KEY);
      expect(await waitForNonEmpty(files.overlayPid)).not.toBe(String(child.pid));
      expect(await waitForNonEmpty(files.botPid)).not.toBe(String(child.pid));
    } finally {
      await stopMachine(child, [files.overlayPid, files.botPid]);
    }
  });
});

describe("F1 docker entrypoint exit-code propagation", () => {
  it("ends the machine with a nonzero child code", async () => {
    const root = tmpRoot("nonzero");
    const { data, entrypoint } = appWithStubs(root);
    const files = hostedFiles(root);
    const child = spawnEntrypoint(entrypoint, hostedEnv(root, data, {
      BOT_EXIT_CODE: "3",
      // Let the overlay child install its SIGTERM handler before the bot exits.
      BOT_EXIT_DELAY_MS: "300",
    }));

    try {
      expect(await waitForExit(child)).toBe(3);
    } finally {
      await stopMachine(child, [files.overlayPid, files.botPid]);
    }
  });

  it("ends the machine with 0 when the bot exits 0", async () => {
    const root = tmpRoot("bot-clean");
    const { data, entrypoint } = appWithStubs(root);
    const files = hostedFiles(root);
    const child = spawnEntrypoint(entrypoint, hostedEnv(root, data, {
      BOT_EXIT_CODE: "0",
      BOT_EXIT_DELAY_MS: "300",
    }));

    try {
      expect(await waitForExit(child)).toBe(0);
    } finally {
      await stopMachine(child, [files.overlayPid, files.botPid]);
    }
  });
});

/**
 * Gate note for every test below. Windows cannot deliver a catchable POSIX
 * signal between processes: `child.kill("SIGTERM")` hard-terminates the target,
 * no handler runs, and the target exits with code null. So an assertion that
 * requires a process to OBSERVE a forwarded signal cannot pass on win32. The
 * entrypoint ships in the Linux bot image, where POSIX signal forwarding is the
 * real production semantic — these assertions are gated by platform, never
 * weakened or deleted. Key custody and exit-code propagation above stay
 * ungated and run on Windows.
 */
describe("F1 docker entrypoint POSIX signal forwarding", () => {
  // Gate: win32 cannot observe a forwarded POSIX signal (see the note above).
  it.skipIf(process.platform === "win32")("forwards SIGTERM to both children", async () => {
    const root = tmpRoot("forward");
    const { data, entrypoint } = appWithStubs(root);
    const files = hostedFiles(root);
    const child = spawnEntrypoint(entrypoint, hostedEnv(root, data));

    try {
      await Promise.all([waitForEnv(files.overlayEnv), waitForEnv(files.botEnv)]);
      child.kill("SIGTERM");
      expect(await waitForExit(child)).toBe(0);
      expect(await waitForSignal(files.overlaySig)).toBe("SIGTERM");
      expect(await waitForSignal(files.botSig)).toBe("SIGTERM");
    } finally {
      await stopMachine(child, [files.overlayPid, files.botPid]);
    }
  });

  // Gate: win32 cannot observe a forwarded POSIX signal (see the note above).
  it.skipIf(process.platform === "win32")("terminates the survivor when the bot exits nonzero", async () => {
    const root = tmpRoot("nonzero-signal");
    const { data, entrypoint } = appWithStubs(root);
    const files = hostedFiles(root);
    const child = spawnEntrypoint(entrypoint, hostedEnv(root, data, {
      BOT_EXIT_CODE: "3",
      // Let the overlay child install its SIGTERM handler before the bot exits.
      BOT_EXIT_DELAY_MS: "300",
    }));

    expect(await waitForExit(child)).toBe(3);
    expect(await waitForSignal(files.overlaySig)).toBe("SIGTERM");
  });

  // Gate: win32 cannot observe a forwarded POSIX signal (see the note above).
  it.skipIf(process.platform === "win32")("terminates the overlay when the bot exits 0", async () => {
    const root = tmpRoot("bot-clean-signal");
    const { data, entrypoint } = appWithStubs(root);
    const files = hostedFiles(root);
    const child = spawnEntrypoint(entrypoint, hostedEnv(root, data, {
      BOT_EXIT_CODE: "0",
      BOT_EXIT_DELAY_MS: "300",
    }));

    expect(await waitForExit(child)).toBe(0);
    expect(await waitForSignal(files.overlaySig)).toBe("SIGTERM");
  });
});

describe("F1 docker entrypoint non-hosted path", () => {
  it("loads bot.cjs in-process in the non-hosted path and spawns no overlay", async () => {
    const root = tmpRoot("plain");
    const { data, entrypoint } = appWithStubs(root);
    const botEnv = path.join(root, "bot-env.json");
    const botPid = path.join(root, "bot-pid");
    const child = spawnEntrypoint(entrypoint, cleanEnv({
      STREAMCLERIC_BOT_DIR: data,
      BOT_ENV_OUT: botEnv,
      BOT_PID_OUT: botPid,
      BOT_EXIT_CODE: "0",
      OVERLAY_ENV_OUT: path.join(root, "overlay-env.json"),
    }));

    expect(await waitForExit(child)).toBe(0);
    expect(await waitForNonEmpty(botPid)).toBe(String(child.pid));
    expect(fs.existsSync(path.join(root, "overlay-env.json"))).toBe(false);
  });
});

describe("F1 overlay entry fail-closed startup", () => {
  let bundled: string;
  let bundleDir: string;

  beforeAll(() => {
    bundleDir = tmpRoot("bundle");
    bundled = path.join(bundleDir, "overlay.cjs");
    buildSync({
      entryPoints: [path.join(repoRoot, "src/main/overlay-cli.ts")],
      bundle: true,
      platform: "node",
      target: "node22",
      format: "cjs",
      outfile: bundled,
      logLevel: "silent",
    });
  }, 60_000);

  function run(env: Record<string, string>): { status: number | null; stderr: string } {
    const result = spawnSync(process.execPath, [bundled], {
      env: cleanEnv({ STREAMCLERIC_BOT_DIR: bundleDir, ...env }),
      encoding: "utf8",
      timeout: 15_000,
    });
    return { status: result.status, stderr: result.stderr };
  }

  it("exits nonzero when hosted mode is missing a required variable", () => {
    const result = run({ STREAMCLERIC_HOSTED: "1", STREAMCLERIC_SIGNER_KEY: KEY });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("STREAMCLERIC_TENANT_ID");
    expect(result.stderr).not.toContain(KEY);
  });

  it("exits nonzero on a malformed variable and never prints its value", () => {
    const result = run({
      STREAMCLERIC_HOSTED: "1",
      STREAMCLERIC_TENANT_ID: "tenant-alpha",
      STREAMCLERIC_SIGNER_KEY: KEY,
      STREAMCLERIC_CLAIM_EPOCH: "3",
      STREAMCLERIC_OVERLAY_BIND: "127.0.0.1",
      STREAMCLERIC_OVERLAY_HOSTNAME: "tenant-alpha.overlay.cantriplabs.com",
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("STREAMCLERIC_SIGNER_KEY");
    expect(result.stderr).not.toContain(KEY);
  });

  it("exits nonzero when hosted material is present without the flag", () => {
    const result = run({ STREAMCLERIC_TENANT_ID: "tenant-alpha" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("STREAMCLERIC_HOSTED");
  });

  it("exits nonzero with a plain message when no hosted material exists", () => {
    const result = run({});
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Hosted mode is not configured");
  });
});
