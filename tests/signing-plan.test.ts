import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { updateMode } from "../src/shared/app-update";
import { tempDir } from "./helpers/tmp";

const root = process.cwd();
const script = path.join(root, "scripts/signing-plan.mjs");
const SUBJECT = "CN=Example Labs LLC, O=Example Labs LLC, C=US";

function decide(input: unknown): {
  mode: string;
  windows: string;
  mac: string;
  macRestart: boolean;
  manifest: string;
  problems: string[];
} {
  const result = spawnSync(process.execPath, [script, "--decide", JSON.stringify(input)], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as ReturnType<typeof decide>;
}

function unsigned(patch: Record<string, unknown> = {}) {
  return {
    builderVersion: "^26.18.0",
    win: {
      verifyUpdateCodeSignature: false,
      signExecutable: false,
      forceCodeSigning: false,
      publisherNames: [],
      azure: null,
      signtool: false,
    },
    mac: {
      identity: null,
      notarize: false,
      gatekeeperAssess: false,
      forceCodeSigning: false,
      targets: ["dmg"],
    },
    dmgWriteUpdateInfo: false,
    updateManifest: null,
    manifestPublicKey: null,
    widgetCatalogKey: null,
    signedZipPublished: false,
    ...patch,
  };
}

function azureWin(publisherName = SUBJECT) {
  return {
    verifyUpdateCodeSignature: true,
    signExecutable: true,
    forceCodeSigning: true,
    publisherNames: [publisherName],
    azure: {
      publisherName,
      endpoint: "https://eus.codesigning.azure.net/",
      certificateProfileName: "desktop",
      codeSigningAccountName: "stream-cleric",
    },
    signtool: false,
  };
}

describe("signing plan", () => {
  it("keeps this repository unsigned", () => {
    const result = spawnSync(process.execPath, [script, "--check", root], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/Signing stays off/);
    expect(result.stdout).toMatch(/manual DMG/);
    expect(updateMode({ packaged: true, platform: "darwin", appImage: null }).kind).toBe("manual-dmg");
    const release = fs.readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8");
    expect(release).toContain("node scripts/signing-plan.mjs --check");
    const upload = release.slice(release.indexOf("gh release create"));
    expect(upload).not.toContain("latest-mac.yml");
  });

  it("refuses a publisher name, a mac zip, and an Ed25519 opt-out in the release files", () => {
    const dir = tempDir("cleric-signing-");
    const yaml = fs.readFileSync(path.join(root, "electron-builder.yml"), "utf8").replace(
      "verifyUpdateCodeSignature: false",
      "verifyUpdateCodeSignature: true\n  publisherName: Cantrip Labs LLC",
    );
    fs.writeFileSync(path.join(dir, "electron-builder.yml"), yaml);
    fs.copyFileSync(path.join(root, "package.json"), path.join(dir, "package.json"));
    const named = spawnSync(process.execPath, [script, "--check", dir], { encoding: "utf8" });
    expect(named.status).toBe(1);
    expect(named.stderr).toMatch(/does not invent one/);

    fs.writeFileSync(path.join(dir, "electron-builder.yml"), "updateManifest: false\n");
    const opted = spawnSync(process.execPath, [script, "--check", dir], { encoding: "utf8" });
    expect(opted.status).toBe(1);
    expect(opted.stderr).toMatch(/updateManifest/);

    const zip = fs.readFileSync(path.join(root, "electron-builder.yml"), "utf8").replace("- target: dmg", "- target: dmg\n    - target: zip");
    fs.writeFileSync(path.join(dir, "electron-builder.yml"), zip);
    const zipped = spawnSync(process.execPath, [script, "--check", dir], { encoding: "utf8" });
    expect(zipped.status).toBe(1);
    expect(zipped.stderr).toMatch(/Developer ID/);
  });

  it("accepts only a certificate subject, and keeps Mac restart off until a signed zip shipped", () => {
    expect(decide(unsigned()).mode).toBe("unsigned");
    const bare = decide(unsigned({ win: azureWin("Cantrip Labs LLC") }));
    expect(bare.mode).toBe("refused");
    expect(bare.problems.join(" ")).toMatch(/CN=/);

    const windows = decide(unsigned({ win: azureWin() }));
    expect(windows.mode).toBe("armed");
    expect(windows.windows).toBe("azure");
    expect(windows.mac).toBe("manual-dmg");
    expect(windows.macRestart).toBe(false);
    expect(windows.manifest).toBe("none");

    const adHoc = decide(unsigned({
      mac: {
        identity: "-",
        notarize: true,
        gatekeeperAssess: true,
        forceCodeSigning: true,
        targets: ["dmg", "zip"],
      },
    }));
    expect(adHoc.mode).toBe("refused");
    expect(adHoc.problems.join(" ")).toMatch(/ad-hoc/);

    const zip = decide(unsigned({
      mac: {
        identity: "Developer ID Application: Example Labs LLC (ABCDE12345)",
        notarize: true,
        gatekeeperAssess: true,
        forceCodeSigning: true,
        targets: ["dmg", "zip"],
      },
    }));
    expect(zip.mode).toBe("armed");
    expect(zip.mac).toBe("zip");
    expect(zip.macRestart).toBe(false);

    const shipped = decide(unsigned({
      signedZipPublished: true,
      mac: {
        identity: "Developer ID Application: Example Labs LLC (ABCDE12345)",
        notarize: true,
        gatekeeperAssess: true,
        forceCodeSigning: true,
        targets: ["dmg", "zip"],
      },
    }));
    expect(shipped.macRestart).toBe(true);
  });

  it("keeps the manifest key off on electron-builder 26 and refuses the widget catalog key", () => {
    const opted = decide(unsigned({ updateManifest: false }));
    expect(opted.mode).toBe("refused");
    expect(opted.problems.join(" ")).toMatch(/updateManifest/);

    const early = decide(unsigned({ builderVersion: "27.0.0", manifestPublicKey: "app-update-key" }));
    expect(early.manifest).toBe("ed25519");
    expect(early.mode).toBe("armed");

    const widget = decide(unsigned({
      builderVersion: "27.0.0",
      manifestPublicKey: "widget-catalog-key",
      widgetCatalogKey: "widget-catalog-key",
    }));
    expect(widget.mode).toBe("refused");
    expect(widget.problems.join(" ")).toMatch(/widget catalog key/);
    expect(widget.manifest).toBe("none");
  });
});
