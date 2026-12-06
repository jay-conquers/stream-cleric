#!/usr/bin/env node
/**
 * Phase 6 signing gate. Cantrip Labs LLC does not hold the certificates yet,
 * so this repository stays unsigned. The tag workflow runs --check before
 * it packages. This script does not sign, does not contact a network, and
 * does not import electron-updater.
 *
 * A later release can arm signing only with a real Azure Artifact Signing
 * subject (a certificate DN, not a company name typed in here), a Developer
 * ID, and notarization. macOS restart stays off until a signed zip has
 * actually shipped. electron-builder 26 does not get an Ed25519 manifest key.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DN = /(?:^|[,\s])CN=/;
const DEVELOPER_ID = /^Developer ID Application: .+/;

function fail(message) {
  throw new Error(message);
}

function builderMajor(version) {
  const match = /(\d+)\./.exec(String(version ?? ""));
  return match ? Number(match[1]) : Number.NaN;
}

function scalar(text) {
  const value = text.trim();
  if (value === "" || value === "null" || value === "~") return null;
  if (value === "true") return true;
  if (value === "false") return false;
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

/** The signing fields this repository is willing to read. Other keys are ignored. */
export function readSigningFile(yaml, builderVersion) {
  const win = {
    verifyUpdateCodeSignature: undefined,
    signExecutable: undefined,
    forceCodeSigning: undefined,
    publisherNames: [],
    azure: null,
    signtool: false,
  };
  const mac = {
    identity: undefined,
    notarize: undefined,
    gatekeeperAssess: undefined,
    forceCodeSigning: undefined,
    targets: [],
  };
  const azure = {};
  let section = "";
  let nested = "";
  let dmgWriteUpdateInfo;
  let updateManifest;
  let manifestPublicKey = null;
  for (const raw of String(yaml).split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.match(/^ */)?.[0].length ?? 0;
    const body = line.trim();
    if (indent === 0) {
      section = body.endsWith(":") && !body.includes(": ") ? body.slice(0, -1) : "";
      nested = "";
      const top = body.match(/^([A-Za-z0-9]+):\s*(.*)$/);
      if (top?.[1] === "updateManifest") updateManifest = scalar(top[2]);
      continue;
    }
    if (indent === 2 && body.endsWith(":") && !body.includes(": ")) {
      nested = section === "win" && (body === "azureSignOptions:" || body === "signtoolOptions:") ? body.slice(0, -1) : "";
      if (body === "azureSignOptions:") win.azure = azure;
      if (body === "signtoolOptions:") win.signtool = true;
      continue;
    }
    const target = body.match(/^- target:\s*(\S+)/);
    if (section === "mac" && target?.[1]) mac.targets.push(target[1]);
    const pair = body.match(/^([A-Za-z0-9]+):\s*(.*)$/);
    if (!pair) continue;
    const key = pair[1];
    const value = scalar(pair[2]);
    if (section === "win" && nested === "azureSignOptions") {
      azure[key] = value;
      if (key === "publisherName" && value != null) win.publisherNames.push(String(value));
    } else if (section === "win" && nested === "signtoolOptions" && key === "publisherName" && value != null) {
      win.publisherNames.push(String(value));
    } else if (section === "win" && indent === 2) {
      if (key === "verifyUpdateCodeSignature") win.verifyUpdateCodeSignature = value;
      if (key === "signExecutable") win.signExecutable = value;
      if (key === "forceCodeSigning") win.forceCodeSigning = value;
      if (key === "publisherName" && value != null) win.publisherNames.push(String(value));
    } else if (section === "mac" && indent === 2) {
      if (key === "identity") mac.identity = value;
      if (key === "notarize") mac.notarize = value;
      if (key === "gatekeeperAssess") mac.gatekeeperAssess = value;
      if (key === "forceCodeSigning") mac.forceCodeSigning = value;
      if (key === "target" && typeof value === "string") mac.targets.push(value);
    } else if (section === "dmg" && key === "writeUpdateInfo") dmgWriteUpdateInfo = value;
    if (key === "updateManifestPublicKey" && value != null) manifestPublicKey = String(value);
  }
  return {
    builderVersion,
    win,
    mac,
    dmgWriteUpdateInfo,
    updateManifest,
    manifestPublicKey,
    widgetCatalogKey: null,
    signedZipPublished: false,
  };
}

function windowsIntent(config) {
  return config.win.verifyUpdateCodeSignature !== false
    || config.win.signExecutable !== false
    || config.win.forceCodeSigning !== false
    || config.win.publisherNames.length > 0
    || config.win.azure != null
    || config.win.signtool === true;
}

function macIntent(config) {
  return config.mac.identity != null
    || config.mac.notarize !== false
    || config.mac.forceCodeSigning === true
    || config.mac.targets.some((target) => target !== "dmg")
    || config.dmgWriteUpdateInfo !== false;
}

/**
 * Unsigned is the only plan this repository ships.
 * A complete Azure and Developer ID proposal is "armed" so the rules are
 * tested, and the release check still rejects it.
 */
export function signingDecision(config) {
  const problems = [];
  const major = builderMajor(config.builderVersion);
  const key = typeof config.manifestPublicKey === "string" ? config.manifestPublicKey : "";
  const manifestWants = config.updateManifest != null || key.length > 0;
  const winWants = windowsIntent(config);
  const macWants = macIntent(config);
  if (!winWants && !macWants && !manifestWants && config.signedZipPublished !== true) {
    if (major !== 26) problems.push("electron-builder stays on 26 until a signed release upgrades it.");
    return {
      mode: problems.length === 0 ? "unsigned" : "refused",
      windows: "unsigned",
      mac: "manual-dmg",
      macRestart: false,
      manifest: "none",
      problems,
    };
  }
  const winProblems = [];
  if (winWants) {
    const azure = config.win.azure;
    const name = azure && typeof azure.publisherName === "string" ? azure.publisherName : "";
    const endpoint = azure && typeof azure.endpoint === "string" ? azure.endpoint : "";
    const profile = azure && typeof azure.certificateProfileName === "string" ? azure.certificateProfileName : "";
    const account = azure && typeof azure.codeSigningAccountName === "string" ? azure.codeSigningAccountName : "";
    if (config.win.signtool === true) winProblems.push("Windows signing uses Azure Artifact Signing, not a hardware token.");
    if (config.win.publisherNames.some((item) => !DN.test(item))) winProblems.push("A Windows publisher name has to be the certificate subject, with CN=. This repo does not invent one.");
    if (!azure) winProblems.push("Windows signing needs win.azureSignOptions.");
    else {
      if (!DN.test(name)) winProblems.push("Azure Artifact Signing needs the certificate subject in publisherName.");
      if (!endpoint.startsWith("https://")) winProblems.push("The Azure Artifact Signing endpoint has to be https.");
      if (!profile || !account) winProblems.push("Azure Artifact Signing needs a certificate profile and an account name.");
    }
    if (config.win.verifyUpdateCodeSignature !== true) winProblems.push("A signed Windows build sets verifyUpdateCodeSignature to true.");
    if (config.win.signExecutable === false) winProblems.push("A signed Windows build does not set signExecutable to false.");
    if (config.win.forceCodeSigning !== true) winProblems.push("A signed Windows build sets forceCodeSigning to true.");
  }
  const macProblems = [];
  if (macWants) {
    const identity = typeof config.mac.identity === "string" ? config.mac.identity : "";
    if (!DEVELOPER_ID.test(identity)) macProblems.push("macOS signing needs a Developer ID Application identity. An ad-hoc signature is not enough.");
    if (config.mac.notarize !== true) macProblems.push("macOS signing notarizes the app.");
    if (config.mac.forceCodeSigning !== true) macProblems.push("macOS signing sets forceCodeSigning to true.");
    if (!config.mac.targets.includes("dmg") || !config.mac.targets.includes("zip")) macProblems.push("A signed Mac build keeps the DMG and adds a zip.");
    if (config.dmgWriteUpdateInfo !== false) macProblems.push("The DMG does not write latest-mac.yml. The zip is the update.");
  }
  const manifestProblems = [];
  if (config.updateManifest === false) manifestProblems.push("Do not set updateManifest to false.");
  let manifest = "none";
  if (major >= 27) {
    if (!key) manifestProblems.push("electron-builder 27 signs latest.yml with its own Ed25519 key.");
    else if (config.widgetCatalogKey && key === config.widgetCatalogKey) manifestProblems.push("The widget catalog key does not sign the app.");
    else if (config.updateManifest !== false) manifest = "ed25519";
  } else if (manifestWants || major !== 26) {
    manifestProblems.push("electron-builder 26 does not ship an Ed25519 manifest key.");
  }
  problems.push(...winProblems, ...macProblems, ...manifestProblems);
  const windows = winWants && winProblems.length === 0 ? "azure" : "unsigned";
  const mac = macWants && macProblems.length === 0 ? "zip" : "manual-dmg";
  if (config.signedZipPublished === true && mac !== "zip") problems.push("macOS restart stays off until a signed zip has shipped.");
  const macRestart = mac === "zip" && config.signedZipPublished === true && problems.length === 0;
  const armed = problems.length === 0 && (windows === "azure" || mac === "zip" || manifest === "ed25519");
  return {
    mode: problems.length > 0 ? "refused" : armed ? "armed" : "unsigned",
    windows,
    mac,
    macRestart,
    manifest,
    problems,
  };
}

/** This repository publishes only while the plan is unsigned. An armed plan is still refused here. */
export function assertUnsignedRelease(config) {
  const decision = signingDecision(config);
  if (decision.mode === "unsigned" && decision.windows === "unsigned" && decision.mac === "manual-dmg" && decision.macRestart === false && decision.manifest === "none") {
    return decision;
  }
  const why = decision.problems.length > 0
    ? decision.problems.join(" ")
    : "Signing stays off until Cantrip Labs LLC holds the certificates.";
  fail(why);
}

function builderVersionFromPackage(text) {
  const pkg = JSON.parse(text);
  const version = pkg?.devDependencies?.["electron-builder"] ?? pkg?.dependencies?.["electron-builder"];
  if (typeof version !== "string" || version.length === 0) fail("package.json does not depend on electron-builder.");
  return version;
}

function checkFiles(builderPath, packagePath) {
  const yaml = fs.readFileSync(builderPath, "utf8");
  const version = builderVersionFromPackage(fs.readFileSync(packagePath, "utf8"));
  assertUnsignedRelease(readSigningFile(yaml, version));
  process.stdout.write("Signing stays off. Windows is unsigned. macOS stays a manual DMG. No Ed25519 key.\n");
}

function decide(raw) {
  const input = JSON.parse(raw);
  process.stdout.write(`${JSON.stringify(signingDecision(input))}\n`);
}

function flag(name) {
  const index = process.argv.indexOf(name);
  if (index < 0) return { present: false, value: "" };
  const next = process.argv[index + 1];
  if (next && !next.startsWith("--")) return { present: true, value: next };
  return { present: true, value: "" };
}

function main() {
  const check = flag("--check");
  const decideFlag = flag("--decide");
  if (!check.present && !decideFlag.present) fail("usage: node scripts/signing-plan.mjs --check | --decide <json>");
  if (check.present) {
    const root = check.value || process.cwd();
    checkFiles(path.join(root, "electron-builder.yml"), path.join(root, "package.json"));
  }
  if (decideFlag.present) {
    const raw = decideFlag.value || fs.readFileSync(0, "utf8");
    decide(raw);
  }
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
