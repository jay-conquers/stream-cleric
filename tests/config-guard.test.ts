import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readActionsDisk, writeActionsEnabled } from "../src/main/actions/file";
import { TipSeen, tipSeenFile } from "../src/main/actions/tip-seen";
import { SettingsStore } from "../src/main/settings";
import { loadRedeemFile, saveRedeemFile } from "../src/main/redeems/store";
import { TokenStore } from "../src/main/tokens";
import { BotStore } from "../packages/bot/src/store";
import {
  backupStamp,
  clearConfigGuards,
  configNoticeList,
  readUserJson,
  type ConfigIo,
} from "../src/shared/config-guard";
import { flushDurableWrites } from "../src/shared/durable-write";

const stamp = new Date("2026-11-29T13:35:01.123Z");

afterEach(() => {
  clearConfigGuards();
});

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cleric-config-"));
}

function backups(dir: string, base: string): string[] {
  return fs.readdirSync(dir).filter((name) => name.startsWith(`${base}.bak-`)).sort();
}

describe("saved file guard", () => {
  it("uses a clock stamp that is safe in a Windows file name", () => {
    expect(backupStamp(stamp)).toBe("20261129T133501123Z");
    expect(backupStamp(stamp)).not.toMatch(/[:\\/]/);
  });

  it("treats a missing file as missing and does not invent a backup", () => {
    const dir = tempDir();
    const file = path.join(dir, "settings.json");
    const writes: string[] = [];
    const io: ConfigIo = {
      readFile: () => {
        const error = new Error("missing") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      },
      readdir: () => [],
      writeFile: (target) => {
        writes.push(target);
      },
    };
    expect(readUserJson(file, { io, now: stamp, using: "default settings" }).kind).toBe("missing");
    expect(writes).toEqual([]);
    expect(configNoticeList()).toEqual([]);
  });

  it("keeps an empty, truncated, invalid, or wrong-shaped file and copies the original bytes", async () => {
    const cases = [
      ["empty", ""],
      ["truncated", "{\"twitchChannel\":"],
      ["invalid", "not json"],
      ["array", "[]"],
      ["null", "null"],
      ["text", "\"hello\""],
    ] as const;
    for (const [reason, body] of cases) {
      const dir = tempDir();
      const file = path.join(dir, "settings.json");
      fs.writeFileSync(file, body);
      const read = readUserJson(file, { now: stamp, using: "default settings" });
      expect(read.kind, reason).toBe("corrupt");
      if (read.kind !== "corrupt") continue;
      expect(read.backupPath).toBeTruthy();
      await flushDurableWrites();
      expect(fs.readFileSync(file, "utf8")).toBe(body);
      expect(fs.readFileSync(read.backupPath ?? "", "utf8")).toBe(body);
      expect(path.dirname(read.backupPath ?? "")).toBe(dir);
      expect(path.basename(read.backupPath ?? "")).toBe("settings.json.bak-20261129T133501123Z");
      expect(read.notice).toMatch(/copy of the original file/);
      expect(read.notice).not.toMatch(/edit the JSON|open the file in/i);
      const again = readUserJson(file, { now: new Date("2026-11-29T13:40:00.000Z"), using: "default settings" });
      if (again.kind === "corrupt") expect(again.backupPath).toBe(read.backupPath);
      expect(backups(dir, "settings.json")).toHaveLength(1);
    }
  });

  it("does not copy or replace a file the computer will not let Stream Cleric read", () => {
    const writes: string[] = [];
    const io: ConfigIo = {
      readFile: () => {
        const error = new Error("denied") as NodeJS.ErrnoException;
        error.code = "EACCES";
        throw error;
      },
      readdir: () => [],
      writeFile: (target) => {
        writes.push(target);
      },
    };
    const file = path.join(tempDir(), "tokens.json");
    const read = readUserJson(file, { io, using: "a signed-out session" });
    expect(read.kind).toBe("blocked");
    if (read.kind === "blocked") expect(read.notice).toMatch(/refused access/);
    expect(writes).toEqual([]);
  });

  it("does not let Save settings replace a broken settings file until that save is explicit", async () => {
    const dir = tempDir();
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, "{\"overlayPort\":");
    const store = new SettingsStore(dir);
    expect(store.load().overlayPort).toBe(4777);
    expect(fs.readFileSync(file, "utf8")).toBe("{\"overlayPort\":");
    await store.update({ alwaysOnTop: true });
    expect(fs.readFileSync(file, "utf8")).toBe("{\"overlayPort\":");
    const saved = await store.update({ alwaysOnTop: true }, { commit: true });
    expect(saved.alwaysOnTop).toBe(true);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).alwaysOnTop).toBe(true);
    expect(fs.readFileSync(path.join(dir, backups(dir, "settings.json")[0] ?? ""), "utf8")).toBe("{\"overlayPort\":");
  });

  it("still saves a normal settings file immediately", async () => {
    const dir = tempDir();
    const store = new SettingsStore(dir);
    expect(fs.existsSync(path.join(dir, "settings.json"))).toBe(false);
    await store.update({ overlayPort: 4800 });
    expect(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).overlayPort).toBe(4800);
    expect(backups(dir, "settings.json")).toEqual([]);
  });

  it("leaves a newer actions file and a newer tip list byte for byte, with no copy", () => {
    const dir = tempDir();
    const actions = path.join(dir, "actions.json");
    const body = JSON.stringify({ version: 9, enabled: true, rules: [{ id: "x", secret: "stay" }] });
    fs.writeFileSync(actions, body);
    expect(readActionsDisk(dir).refused).toBe(true);
    expect(() => writeActionsEnabled(dir, false)).toThrow(/newer Stream Cleric/);
    expect(fs.readFileSync(actions, "utf8")).toBe(body);
    expect(backups(dir, "actions.json")).toEqual([]);

    const seen = tipSeenFile(dir);
    const seenBody = JSON.stringify({ version: 4, seen: [{ id: "tip-1", at: Date.now() }] });
    fs.writeFileSync(seen, seenBody);
    const memory = new TipSeen(seen, () => Date.now());
    expect(memory.claim("tip-2")).toBe(true);
    expect(fs.readFileSync(seen, "utf8")).toBe(seenBody);
    expect(backups(dir, "action-seen.json")).toEqual([]);
    expect(memory.problem).toMatch(/newer Stream Cleric/);
  });

  it("copies a broken token file before a new login replaces it, and does not delete it on a failed read", async () => {
    const dir = tempDir();
    const file = path.join(dir, "tokens.json");
    fs.writeFileSync(file, "{\"accessToken\":");
    const store = new TokenStore(dir);
    expect(store.current).toBeNull();
    expect(fs.readFileSync(file, "utf8")).toBe("{\"accessToken\":");
    store.clear();
    expect(fs.readFileSync(file, "utf8")).toBe("{\"accessToken\":");
    await store.save({
      clientId: "client1234567890",
      accessToken: "access",
      refreshToken: "refresh",
      expiresAt: 10,
      scopes: [],
      userId: "7",
      login: "example",
    });
    expect(JSON.parse(fs.readFileSync(file, "utf8")).login).toBe("example");
    expect(fs.readFileSync(path.join(dir, backups(dir, "tokens.json")[0] ?? ""), "utf8")).toBe("{\"accessToken\":");
  });

  it("copies a broken bot setup before the next save, and copies a broken redeem file the same way", async () => {
    const dir = tempDir();
    const botFile = path.join(dir, "bot.json");
    fs.writeFileSync(botFile, "{ not json");
    const bot = new BotStore(dir);
    expect(bot.loadConfig().commands).toEqual([]);
    expect(fs.readFileSync(botFile, "utf8")).toBe("{ not json");
    await bot.saveConfig(bot.loadConfig());
    expect(JSON.parse(fs.readFileSync(botFile, "utf8")).commands).toEqual([]);
    expect(fs.readFileSync(path.join(dir, backups(dir, "bot.json")[0] ?? ""), "utf8")).toBe("{ not json");

    const redeems = path.join(dir, "redeems.json");
    fs.writeFileSync(redeems, "[1,2");
    const loaded = loadRedeemFile(redeems, "/sounds");
    expect(loaded.mappings).toEqual([]);
    expect(fs.readFileSync(redeems, "utf8")).toBe("[1,2");
    await saveRedeemFile(redeems, loaded);
    expect(JSON.parse(fs.readFileSync(redeems, "utf8")).soundFolder).toBe("/sounds");
    expect(fs.readFileSync(path.join(dir, backups(dir, "redeems.json")[0] ?? ""), "utf8")).toBe("[1,2");
  });

  it("copies broken tip memory before a new tip is recorded", async () => {
    const dir = tempDir();
    const file = tipSeenFile(dir);
    fs.writeFileSync(file, "");
    const memory = new TipSeen(file, () => 1_000);
    expect(memory.problem).toMatch(/copy of the original file/);
    expect(memory.claim("tip-1")).toBe(true);
    await flushDurableWrites();
    expect(fs.readFileSync(path.join(dir, backups(dir, "action-seen.json")[0] ?? ""), "utf8")).toBe("");
    expect(JSON.parse(fs.readFileSync(file, "utf8")).seen[0].id).toBe("tip-1");
  });
});
