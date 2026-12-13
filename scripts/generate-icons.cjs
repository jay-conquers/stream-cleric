"use strict";

const { spawnSync } = require("node:child_process");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

function pythonCommand() {
  const candidates = process.platform === "win32" ? ["python", "py", "python3"] : ["python3", "python"];
  for (const cmd of candidates) {
    const probe = spawnSync(cmd, ["--version"], { stdio: "ignore" });
    if (probe.status === 0) return cmd;
  }
  return null;
}

// Icon generation has one home: this beforePack hook. Every packaging run
// renders fresh icons from build/brand, so a stale .ico/.icns can never ship
// just because its timestamp looked new enough.
function generateIcons() {
  const py = pythonCommand();
  if (!py) {
    throw new Error("python3 is required to generate build/icon.ico and build/icon.icns from build/brand");
  }
  const result = spawnSync(py, [path.join(root, "scripts", "render-icon.py")], { cwd: root, stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error("Could not generate icons from build/brand");
  }
}

async function beforePack() {
  generateIcons();
}

module.exports = beforePack;

if (require.main === module) {
  generateIcons();
}
