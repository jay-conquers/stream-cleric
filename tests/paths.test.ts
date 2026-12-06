import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { brand } from "../src/shared/brand";
import { browserUserAgent } from "../src/shared/defaults";
import {
  configDir,
  configHome,
  currentPathHost,
  defaultAssetFolder,
  electronUserDataDir,
  fileUrl,
  legacyConfigDir,
  legacyDefaultAssetFolder,
  legacyElectronUserDataDir,
  usePathHost,
  type PathHost,
} from "../src/shared/paths";

function host(platform: NodeJS.Platform, patch: Partial<PathHost> = {}): PathHost {
  const homedir = platform === "win32" ? path.join("/Users", "tester") : platform === "darwin" ? path.join("/Users", "tester") : path.join("/home", "tester");
  return {
    platform,
    homedir,
    env: {},
    ...patch,
  };
}

afterEach(() => {
  usePathHost(null);
});

describe("config paths", () => {
  it("keeps the Linux XDG locations, including Stream Cleric next to stream-cleric", () => {
    const linux = host("linux");
    expect(configHome(linux)).toBe(path.join("/home", "tester", ".config"));
    expect(configDir(linux)).toBe(path.join("/home", "tester", ".config", "stream-cleric"));
    expect(electronUserDataDir(linux)).toBe(path.join("/home", "tester", ".config", "Stream Cleric"));
    expect(defaultAssetFolder(linux)).toBe(path.join("/home", "tester", "Streaming", "StreamCleric-Assets", "Sounds"));
    expect(legacyConfigDir(linux)).toBe(path.join("/home", "tester", ".config", brand.legacy.configDirName));
    expect(legacyElectronUserDataDir(linux)).toBe(path.join("/home", "tester", ".config", brand.legacy.dataDirName));
    expect(legacyDefaultAssetFolder(linux)).toBe(path.join("/home", "tester", "Streaming", brand.legacy.soundFolderName, "Sounds"));
  });

  it("honors XDG_CONFIG_HOME and ignores an Electron appData override on Linux", () => {
    const linux = host("linux", {
      appData: path.join("/electron", "config"),
      env: { XDG_CONFIG_HOME: path.join("/xdg", "config") },
    });
    expect(configDir(linux)).toBe(path.join("/xdg", "config", "stream-cleric"));
    expect(electronUserDataDir(linux)).toBe(path.join("/xdg", "config", "Stream Cleric"));
    expect(legacyConfigDir(linux)).toBe(path.join("/xdg", "config", brand.legacy.configDirName));
    expect(legacyElectronUserDataDir(linux)).toBe(path.join("/xdg", "config", brand.legacy.dataDirName));
  });

  it("treats an empty XDG_CONFIG_HOME as unset", () => {
    const linux = host("linux", { env: { XDG_CONFIG_HOME: "" } });
    expect(configDir(linux)).toBe(path.join("/home", "tester", ".config", "stream-cleric"));
  });

  it("uses Application Support on macOS", () => {
    const mac = host("darwin", {
      appData: path.join("/Users", "tester", "Library", "Application Support"),
      music: path.join("/Users", "tester", "Music"),
    });
    expect(configHome(mac)).toBe(path.join("/Users", "tester", "Library", "Application Support"));
    expect(configDir(mac)).toBe(path.join("/Users", "tester", "Library", "Application Support", "Stream Cleric"));
    expect(electronUserDataDir(mac)).toBe(configDir(mac));
    expect(legacyConfigDir(mac)).toBe(path.join("/Users", "tester", "Library", "Application Support", brand.legacy.dataDirName));
    expect(legacyElectronUserDataDir(mac)).toBe(legacyConfigDir(mac));
    expect(defaultAssetFolder(mac)).toBe(path.join("/Users", "tester", "Music", "StreamCleric-Assets", "Sounds"));
  });

  it("uses APPDATA on Windows and prefers the Electron appData path", () => {
    const win = host("win32", {
      appData: path.join("/Users", "tester", "AppData", "Roaming"),
      env: { APPDATA: path.join("/ignored", "Roaming") },
      music: path.join("/Users", "tester", "Music"),
    });
    expect(configDir(win)).toBe(path.join("/Users", "tester", "AppData", "Roaming", "Stream Cleric"));
    expect(electronUserDataDir(win)).toBe(configDir(win));
    expect(legacyConfigDir(win)).toBe(path.join("/Users", "tester", "AppData", "Roaming", brand.legacy.dataDirName));
    expect(legacyElectronUserDataDir(win)).toBe(legacyConfigDir(win));
    expect(defaultAssetFolder(win)).toBe(path.join("/Users", "tester", "Music", "StreamCleric-Assets", "Sounds"));
  });

  it("falls back to Documents, then Music, for alert media", () => {
    const documents = path.join("/Users", "tester", "Documents");
    expect(defaultAssetFolder(host("win32", { documents }))).toBe(path.join(documents, "StreamCleric-Assets", "Sounds"));
    expect(defaultAssetFolder(host("darwin"))).toBe(path.join("/Users", "tester", "Music", "StreamCleric-Assets", "Sounds"));
    expect(defaultAssetFolder(host("win32"))).toBe(path.join("/Users", "tester", "Music", "StreamCleric-Assets", "Sounds"));
  });

  it("builds a file URL without string-joining the path", () => {
    const url = fileUrl(path.join("/media", "my sounds", "clip.mp3"));
    expect(url.startsWith("file:")).toBe(true);
    expect(url).toContain("my%20sounds");
    expect(url.endsWith("clip.mp3")).toBe(true);
  });

  it("lets the desktop app install a host and then clear it", () => {
    const installed = host("darwin", { appData: path.join("/tmp", "appdata") });
    usePathHost(installed);
    expect(currentPathHost()).toBe(installed);
    expect(configDir()).toBe(path.join("/tmp", "appdata", "Stream Cleric"));
    usePathHost(null);
    expect(currentPathHost().platform).toBe(process.platform);
  });
});

describe("icon source", () => {
  it("resizes the shield PNGs in build/brand instead of drawing a new mark", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const script = readFileSync(path.join(root, "scripts", "render-icon.py"), "utf8");
    expect(script).toContain('BRAND / f"icon-{size}.png"');
    expect(script).toContain("logo-4096.png");
    expect(readFileSync(path.join(root, "build", "brand", "icon-1024.png")).byteLength).toBeGreaterThan(1000);
    expect(script).not.toContain("icon.svg");
  });
});

describe("browser user agent", () => {
  it("keeps the Linux Chrome string and uses the host OS otherwise", () => {
    expect(browserUserAgent("linux")).toBe(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    );
    expect(browserUserAgent("win32")).toContain("Windows NT 10.0");
    expect(browserUserAgent("darwin")).toContain("Macintosh");
    expect(browserUserAgent("freebsd")).toContain("X11; Linux x86_64");
  });
});
