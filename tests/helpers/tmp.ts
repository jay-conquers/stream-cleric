import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function tempDir(prefix = "cleric-char-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function writeJson(dir: string, name: string, value: unknown): void {
  fs.writeFileSync(path.join(dir, name), `${JSON.stringify(value, null, 2)}\n`);
}
