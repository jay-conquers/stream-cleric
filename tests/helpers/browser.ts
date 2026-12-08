import fs from "node:fs";
import path from "node:path";
import puppeteer, { type Browser } from "puppeteer-core";

/**
 * Overlay browser tests drive Chrome or Chromium that is already installed.
 * puppeteer-core does not download a browser. GitHub-hosted ubuntu and windows
 * runners include Google Chrome, so the tests run on the normal test job.
 * With no browser, a local run skips and says why. CI does not skip.
 */

export type BrowserSearch =
  | { executablePath: string }
  | { reason: string };

export interface BrowserProbe {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (file: string) => boolean;
}

const LINUX_CANDIDATES = [
  "/opt/google/chrome/chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/snap/bin/chromium",
];

const MAC_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];

function ciRequiresBrowser(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CI === "true" || env.CI === "1";
}

export function findBrowser(probe: BrowserProbe = {}): BrowserSearch {
  const platform = probe.platform ?? process.platform;
  const env = probe.env ?? process.env;
  const exists = probe.exists ?? fs.existsSync;
  const explicit = env.PUPPETEER_EXECUTABLE_PATH?.trim();
  if (explicit) {
    if (exists(explicit)) return { executablePath: explicit };
    return { reason: `PUPPETEER_EXECUTABLE_PATH is set to ${explicit}, but that file does not exist.` };
  }
  const checked = candidates(platform, env);
  const found = checked.find((file) => exists(file));
  if (found) return { executablePath: found };
  return {
    reason: `No Chrome or Chromium executable found. Checked ${checked.join(", ")}. Install Google Chrome or Chromium, or set PUPPETEER_EXECUTABLE_PATH to the browser executable.`,
  };
}

function candidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === "win32") return windowsCandidates(env);
  if (platform === "darwin") return macCandidates(env);
  return LINUX_CANDIDATES;
}

function windowsCandidates(env: NodeJS.ProcessEnv): string[] {
  const prefixes = [
    env.PROGRAMFILES,
    env["ProgramW6432"],
    env["PROGRAMFILES(X86)"],
    env.LOCALAPPDATA,
    "C:\\Program Files",
    "C:\\Program Files (x86)",
  ].filter((value): value is string => Boolean(value));
  const chrome = [...new Set(prefixes)].map((prefix) => path.win32.join(prefix, "Google", "Chrome", "Application", "chrome.exe"));
  const local = env.LOCALAPPDATA;
  if (local) chrome.push(path.win32.join(local, "Chromium", "Application", "chrome.exe"));
  return chrome;
}

function macCandidates(env: NodeJS.ProcessEnv): string[] {
  const paths = [...MAC_CANDIDATES];
  const home = env.HOME;
  if (home) {
    paths.push(
      path.posix.join(home, "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
      path.posix.join(home, "Applications", "Chromium.app", "Contents", "MacOS", "Chromium"),
    );
  }
  return paths;
}

let announced = false;

export function prepareBrowserTest(): BrowserSearch {
  const found = findBrowser();
  if ("reason" in found && !ciRequiresBrowser() && !announced) {
    announced = true;
    // vitest hides console.log for a file that still passes, so the reason is written directly.
    process.stdout.write(`Browser tests skipped: ${found.reason}\n`);
  }
  return found;
}

export function skipBrowserTest(found: BrowserSearch, env: NodeJS.ProcessEnv = process.env): boolean {
  return "reason" in found && !ciRequiresBrowser(env);
}

export function launchBrowser(found: BrowserSearch): Promise<Browser> {
  if (!("executablePath" in found)) {
    throw new Error(`${found.reason} In CI these browser tests run and are not skipped.`);
  }
  return puppeteer.launch({
    executablePath: found.executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
}
