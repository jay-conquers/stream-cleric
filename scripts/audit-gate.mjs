#!/usr/bin/env node
/**
 * The release gate's dependency audit. Runs `npm audit --json` and fails
 * when a high or critical advisory is not excused by
 * scripts/audit-allowlist.json, or when an excused advisory is still
 * present after its review date. Plain `npm audit --audit-level=high`
 * cannot express the allowlist, which is why this wrapper exists.
 *
 * Allowlist format: { "allow": [{ "id": "GHSA-…", "package": "tar",
 * "severity": "high", "summary": "…", "reason": "…", "reviewBy":
 * "YYYY-MM-DD" }] }. An entry excuses exactly one advisory in exactly one
 * package. Entries for advisories that no longer appear are reported so
 * the list keeps shrinking; the goal is an empty list.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const allowlistPath = path.join(root, "scripts", "audit-allowlist.json");
const FAILING = new Set(["high", "critical"]);

function fail(message) {
  console.error(`audit gate: ${message}`);
  process.exit(1);
}

const audit = spawnSync("npm", ["audit", "--json"], { cwd: root, encoding: "utf8", shell: process.platform === "win32" });
if (!audit.stdout) fail(`npm audit produced no report (${audit.stderr?.trim() || `exit ${audit.status}`})`);
let report;
try {
  report = JSON.parse(audit.stdout);
} catch {
  fail("npm audit did not return JSON");
}
if (!report || typeof report !== "object" || !report.vulnerabilities) fail("npm audit report has no vulnerabilities map");

let allow;
try {
  allow = JSON.parse(fs.readFileSync(allowlistPath, "utf8")).allow;
} catch (err) {
  fail(`cannot read ${path.relative(root, allowlistPath)}: ${err instanceof Error ? err.message : String(err)}`);
}
if (!Array.isArray(allow)) fail("audit allowlist has no allow array");
const excused = new Map();
for (const entry of allow) {
  if (!entry || typeof entry.id !== "string" || typeof entry.package !== "string" || typeof entry.reviewBy !== "string") {
    fail("every allowlist entry needs id, package, and reviewBy");
  }
  excused.set(`${entry.package}@${entry.id}`, entry);
}

// Every advisory npm reports, keyed the same way as the allowlist.
const found = new Map();
for (const [name, vuln] of Object.entries(report.vulnerabilities)) {
  for (const via of Array.isArray(vuln?.via) ? vuln.via : []) {
    if (!via || typeof via !== "object") continue;
    const match = /GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}/.exec(typeof via.url === "string" ? via.url : "");
    if (!match) continue;
    found.set(`${name}@${match[0]}`, { package: name, id: match[0], severity: String(via.severity ?? vuln.severity ?? ""), title: String(via.title ?? "") });
  }
}

const today = new Date().toISOString().slice(0, 10);
const problems = [];
const notes = [];
for (const [key, item] of [...found.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  if (!FAILING.has(item.severity)) continue;
  const entry = excused.get(key);
  if (!entry) {
    problems.push(`${item.id} in ${item.package} (${item.severity}) is not allowlisted: ${item.title}`);
  } else if (entry.reviewBy < today) {
    problems.push(`${item.id} in ${item.package} is still present and its allowlist review date ${entry.reviewBy} has passed; clear the advisory or re-review the entry`);
  } else {
    notes.push(`allowlisted until ${entry.reviewBy}: ${item.id} in ${item.package} (${item.severity})`);
  }
}
for (const [key, entry] of excused.entries()) {
  if (!found.has(key)) notes.push(`no longer reported, remove from the allowlist: ${entry.id} in ${entry.package}`);
}
for (const note of notes) console.log(`audit gate: ${note}`);
if (problems.length > 0) {
  for (const problem of problems) console.error(`audit gate: FAIL ${problem}`);
  process.exit(1);
}
console.log(`audit gate: no unexcused high or critical advisories (${found.size} advisories reported in total)`);
