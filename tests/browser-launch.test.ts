import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findBrowser, launchBrowser, skipBrowserTest } from "./helpers/browser";

describe("browser launch", () => {
  it("uses PUPPETEER_EXECUTABLE_PATH when that file exists", () => {
    expect(findBrowser({
      platform: "linux",
      env: { PUPPETEER_EXECUTABLE_PATH: "  /custom/chrome  " },
      exists: (file) => file === "/custom/chrome",
    })).toEqual({ executablePath: "/custom/chrome" });
  });

  it("does not substitute another browser when PUPPETEER_EXECUTABLE_PATH is missing", () => {
    expect(findBrowser({
      platform: "linux",
      env: { PUPPETEER_EXECUTABLE_PATH: "/missing/chrome" },
      exists: (file) => file === "/usr/bin/google-chrome",
    })).toEqual({
      reason: "PUPPETEER_EXECUTABLE_PATH is set to /missing/chrome, but that file does not exist.",
    });
  });

  it("ignores a blank PUPPETEER_EXECUTABLE_PATH", () => {
    expect(findBrowser({
      platform: "linux",
      env: { PUPPETEER_EXECUTABLE_PATH: "   " },
      exists: (file) => file === "/usr/bin/google-chrome",
    })).toEqual({ executablePath: "/usr/bin/google-chrome" });
  });

  it("prefers the Chrome binary GitHub-hosted Linux runners install", () => {
    expect(findBrowser({
      platform: "linux",
      env: {},
      exists: (file) => file === "/opt/google/chrome/chrome" || file === "/usr/bin/chromium",
    })).toEqual({ executablePath: "/opt/google/chrome/chrome" });
  });

  it("uses /usr/bin/google-chrome when the /opt binary is absent", () => {
    expect(findBrowser({
      platform: "linux",
      env: {},
      exists: (file) => file === "/usr/bin/google-chrome",
    })).toEqual({ executablePath: "/usr/bin/google-chrome" });
  });

  it("uses Chromium when Chrome is not installed", () => {
    expect(findBrowser({
      platform: "linux",
      env: {},
      exists: (file) => file === "/usr/bin/chromium-browser",
    })).toEqual({ executablePath: "/usr/bin/chromium-browser" });
  });

  it("states why the browser tests would skip", () => {
    const found = findBrowser({
      platform: "linux",
      env: {},
      exists: () => false,
    });
    expect(found).toEqual({
      reason: "No Chrome or Chromium executable found. Checked /opt/google/chrome/chrome, /usr/bin/google-chrome-stable, /usr/bin/google-chrome, /usr/bin/chromium, /usr/bin/chromium-browser, /snap/bin/chromium. Install Google Chrome or Chromium, or set PUPPETEER_EXECUTABLE_PATH to the browser executable.",
    });
  });

  it("uses the Chrome path from a Windows install", () => {
    const executablePath = path.win32.join("C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe");
    expect(findBrowser({
      platform: "win32",
      env: { PROGRAMFILES: "C:\\Program Files", "PROGRAMFILES(X86)": "C:\\Program Files (x86)" },
      exists: (file) => file === executablePath,
    })).toEqual({ executablePath });
  });

  it("uses a per-user Chromium install on Windows when Chrome is absent", () => {
    const executablePath = path.win32.join("C:\\Users\\me\\AppData\\Local", "Chromium", "Application", "chrome.exe");
    expect(findBrowser({
      platform: "win32",
      env: { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" },
      exists: (file) => file === executablePath,
    })).toEqual({ executablePath });
  });

  it("uses the Chrome app on macOS", () => {
    const executablePath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    expect(findBrowser({
      platform: "darwin",
      env: {},
      exists: (file) => file === executablePath,
    })).toEqual({ executablePath });
  });

  it("checks the home Applications folder on macOS", () => {
    const executablePath = "/Users/me/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    expect(findBrowser({
      platform: "darwin",
      env: { HOME: "/Users/me" },
      exists: (file) => file === executablePath,
    })).toEqual({ executablePath });
  });

  it("skips outside CI only when no browser was found", () => {
    const missing = { reason: "No Chrome or Chromium executable found." };
    const present = { executablePath: "/opt/google/chrome/chrome" };
    expect(skipBrowserTest(missing, {})).toBe(true);
    expect(skipBrowserTest(missing, { CI: "false" })).toBe(true);
    expect(skipBrowserTest(missing, { CI: "true" })).toBe(false);
    expect(skipBrowserTest(missing, { CI: "1" })).toBe(false);
    expect(skipBrowserTest(present, {})).toBe(false);
    expect(skipBrowserTest(present, { CI: "true" })).toBe(false);
  });

  it("refuses to launch when no browser was found", () => {
    expect(() => launchBrowser({ reason: "No Chrome or Chromium executable found." })).toThrow(
      "No Chrome or Chromium executable found. In CI these browser tests run and are not skipped.",
    );
  });

  it("resolves a real executable when this machine has one", () => {
    const found = findBrowser();
    if ("reason" in found) {
      expect(found.reason).toContain("No Chrome or Chromium executable found");
      return;
    }
    expect(fs.existsSync(found.executablePath)).toBe(true);
  });
});
