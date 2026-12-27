import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BotService } from "../packages/bot/src/service";
import { BotStore } from "../packages/bot/src/store";
import { readJson } from "../src/shared/private-file";
import { flushDurableWrites } from "../src/shared/durable-write";
import { replaceBotBlockedWords, syncBlockedWords } from "../src/main/blocked-words";
import { RedeemImportService } from "../src/main/redeem-import-service";

function sharedWords(dir: string): string[] {
  const row = readJson(path.join(dir, "blocked-words.json")) as { words?: { word: string }[] } | null;
  return row?.words?.map((word) => word.word) ?? [];
}

function botWords(service: BotService): string[] {
  return service.snapshot(0).filters.blacklist.map((word) => word.word);
}

async function dispose(service: BotService, dir: string): Promise<void> {
  service.stop();
  await flushDurableWrites();
  fs.rmSync(dir, { recursive: true, force: true });
}

function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-import-blocked-"));
  const service = new BotService(new BotStore(dir), { clientId: () => "client", log: () => undefined });
  const importService = new RedeemImportService({
    engine: () => null,
    auth: () => ({ loggedIn: false, login: null, userId: null, scopes: [], missingScopes: [], clientIdSet: false }),
    listRewards: async () => [],
    addImported: (payload) => service.addImported(payload),
    botNames: async () => {
      const snapshot = service.snapshot(0);
      return {
        commands: snapshot.commands.map((command) => command.name),
        timers: snapshot.timers.map((timer) => timer.name),
        regulars: snapshot.regulars,
        filters: snapshot.filters,
      };
    },
    replaceBlockedWords: async (before, after) => {
      await replaceBotBlockedWords(dir, before, after, { botWords: service.snapshot(0).filters.blacklist });
    },
  });
  return { dir, service, importService };
}

async function canonicalImport(
  importService: RedeemImportService,
  blacklist: { word: string; action: "delete" | "ban" | "timeout"; timeoutSec: number }[],
) {
  const preview = await importService.previewPasted({
    format: "stream-cleric-bot",
    version: 1,
    commands: [],
    filters: { blacklist, whitelist: [] },
  });
  return importService.apply(preview);
}

describe("imported blocked words stay replaced", () => {
  it("removes a bot-contributed word from the shared list, and a later sync cannot resurrect it", async () => {
    const { dir, service, importService } = harness();
    await service.addImported({
      commands: [],
      timers: [],
      filters: {
        blacklist: [
          { word: "oldword", action: "delete", timeoutSec: 60 },
          { word: "common", action: "timeout", timeoutSec: 30 },
        ],
        whitelist: [],
      },
    });
    await syncBlockedWords(dir, { botWords: service.snapshot(0).filters.blacklist });
    expect(sharedWords(dir)).toEqual(["oldword", "common"]);

    const result = await canonicalImport(importService, [
      { word: "common", action: "timeout", timeoutSec: 30 },
      { word: "newword", action: "ban", timeoutSec: 10 },
    ]);
    expect(result.error).toBe("");
    expect(botWords(service)).toEqual(["common", "newword"]);
    expect(sharedWords(dir)).toEqual(["common", "newword"]);

    // A startup or editor-load sync must find nothing to fold back in.
    const synced = await syncBlockedWords(dir, { botWords: service.snapshot(0).filters.blacklist });
    expect(synced.words.map((word) => word.word)).toEqual(["common", "newword"]);
    expect(sharedWords(dir)).toEqual(["common", "newword"]);
    expect(botWords(service)).toEqual(["common", "newword"]);

    // A second pass is stable: no duplicate and no resurrection.
    await syncBlockedWords(dir, { botWords: service.snapshot(0).filters.blacklist });
    expect(sharedWords(dir)).toEqual(["common", "newword"]);
    expect(botWords(service)).toEqual(["common", "newword"]);
    await dispose(service, dir);
  });

  it("adds a new imported word to the shared list exactly once", async () => {
    const { dir, service, importService } = harness();
    await service.addImported({ commands: [], timers: [], filters: { blacklist: [], whitelist: [] } });
    await syncBlockedWords(dir, { botWords: service.snapshot(0).filters.blacklist });
    expect(sharedWords(dir)).toEqual([]);

    const result = await canonicalImport(importService, [{ word: "added", action: "timeout", timeoutSec: 45 }]);
    expect(result.error).toBe("");
    expect(botWords(service)).toEqual(["added"]);
    expect(sharedWords(dir)).toEqual(["added"]);

    await syncBlockedWords(dir, { botWords: service.snapshot(0).filters.blacklist });
    await syncBlockedWords(dir, { botWords: service.snapshot(0).filters.blacklist });
    expect(sharedWords(dir)).toEqual(["added"]);
    expect(botWords(service)).toEqual(["added"]);
    await dispose(service, dir);
  });
});
