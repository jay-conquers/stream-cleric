import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { previewImport } from "../packages/bot/src/import-preview";
import { IMPORT_BODY_LIMIT } from "../packages/bot/src/import-limits";
import { BotStore } from "../packages/bot/src/store";
import { BotService } from "../packages/bot/src/service";
import { RedeemImportService } from "../src/main/redeem-import-service";
import type { AuthState } from "../src/shared/types";

const services: BotService[] = [];

function harness(): { service: BotService; imports: RedeemImportService } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ap2-3c-"));
  const service = new BotService(new BotStore(dir), { clientId: () => "client", log: () => undefined });
  services.push(service);
  const imports = new RedeemImportService({
    engine: () => null,
    auth: () => ({}) as AuthState,
    listRewards: async () => [],
    addImported: (payload) => service.addImported(payload),
    botNames: async () => {
      const snapshot = service.snapshot(0);
      return {
        commands: snapshot.commands.map((command) => command.name),
        commandAliases: snapshot.commands.flatMap((command) => command.aliases ?? []),
        commandIds: snapshot.commands.map((command) => command.id),
        timers: snapshot.timers.map((timer) => timer.name),
        timerIds: snapshot.timers.map((timer) => timer.id),
        regulars: snapshot.regulars,
        quoteTexts: snapshot.quotes.map((quote) => quote.text),
        filters: snapshot.filters,
      };
    },
  });
  return { service, imports };
}

afterEach(() => {
  for (const service of services) service.stop();
  services.length = 0;
});

describe("import preview and apply agree (#812)", () => {
  it("dedupes a repeated command, timer, regular, and quote before counting", async () => {
    const { service, imports } = harness();
    const preview = await imports.previewPasted({
      commands: [
        { name: "dup", response: "first" },
        { name: "dup", response: "second" },
      ],
      timers: [
        { name: "plug", message: "one", intervalSec: 600 },
        { name: "PLUG", message: "two", intervalSec: 900 },
      ],
      regulars: ["Alice", "alice", "Bob"],
      quotes: [{ text: "same" }, { text: "same" }],
    });
    expect(preview.commands).toHaveLength(1);
    expect(preview.timers).toHaveLength(1);
    expect(preview.regulars).toEqual(["alice", "bob"]);
    expect(preview.quotes).toHaveLength(1);
    const applied = await imports.apply({ ...preview, importId: preview.importId });
    expect(applied.commandsAdded).toBe(preview.commands.length);
    expect(applied.timersAdded).toBe(preview.timers.length);
    expect(applied.regularsAdded).toBe(preview.regulars.length);
    expect(applied.quotesAdded).toBe(preview.quotes.length);
    expect(service.snapshot(0).timers).toHaveLength(1);
  });

  it("counts only the regulars the 500 cap can land", async () => {
    const { service, imports } = harness();
    await service.saveRegulars(Array.from({ length: 499 }, (_, index) => `user-${index}`));
    const preview = await imports.previewPasted({ commands: [], timers: [], regulars: ["one", "two", "three"] });
    expect(preview.regulars).toHaveLength(1);
    const applied = await imports.apply({ ...preview, importId: preview.importId });
    expect(applied.regularsAdded).toBe(1);
    expect(service.snapshot(0).regulars).toHaveLength(500);
  });

  it("counts only the quotes the merge and 500 cap can land", async () => {
    const { service, imports } = harness();
    await service.saveExtras({ quotes: Array.from({ length: 499 }, (_, index) => ({ text: `quote-${index}` })) });
    const preview = await imports.previewPasted({
      commands: [],
      timers: [],
      quotes: [{ text: "new one" }, { text: "new one" }, { text: "new two" }],
    });
    expect(preview.quotes).toHaveLength(1);
    const applied = await imports.apply({ ...preview, importId: preview.importId });
    expect(applied.quotesAdded).toBe(1);
    expect(service.snapshot(0).quotes).toHaveLength(500);
  });
});

describe("import contract (#813)", () => {
  it("reports unknown fields in quotes, filters, and foreign rows", () => {
    const preview = previewImport({
      format: "stream-cleric-bot",
      version: 1,
      commands: [{ name: "so", response: "hi", weird: 1 }],
      timers: [{ name: "plug", messages: ["x"], intervalSec: 600, bogus: 2 }],
      quotes: [{ text: "hello", mystery: 3 }],
      filters: { permitSec: 60, strange: true, links: { enabled: true, odd: 4 } },
    });
    expect(preview.skipped.some((line) => line.includes("weird"))).toBe(true);
    expect(preview.skipped.some((line) => line.includes("bogus"))).toBe(true);
    expect(preview.skipped.some((line) => line.includes("mystery"))).toBe(true);
    expect(preview.skipped.some((line) => line.includes("strange"))).toBe(true);
    expect(preview.skipped.some((line) => line.includes("links.odd"))).toBe(true);

    const foreign = previewImport({
      commands: [{ trigger: "hello", message: "hi there", permission: "moderator", extra: 1 }],
      timers: [{ name: "reminder", message: "Drink water", intervalMinutes: 30, extra: 2 }],
    });
    expect(foreign.commands).toHaveLength(1);
    expect(foreign.timers).toHaveLength(1);
    expect(foreign.skipped.some((line) => line.includes("extra"))).toBe(true);
  });

  it("reports every raw-export section it cannot import instead of dropping it", async () => {
    const { service } = harness();
    await service.saveCommand({ name: "so", response: "hi" });
    await service.saveTimer({ name: "plug", message: "follow" });
    await service.saveHook({ name: "reader", trigger: "ask", url: "https://hooks.example/in" });
    await service.saveExtras({ quotes: [{ text: "hello" }] });
    const preview = previewImport(service.exportConfig());
    expect(preview.source).toBe("stream-cleric");
    expect(preview.commands.map((command) => command.name)).toEqual(["so"]);
    expect(preview.timers.map((timer) => timer.name)).toEqual(["plug"]);
    expect(preview.quotes).toHaveLength(1);
    for (const section of ["accounts", "thanks", "shoutout", "hooks", "channelLogin", "broadcasterId"]) {
      expect(preview.skipped.some((line) => line.includes(`Section ${section}`)), section).toBe(true);
    }
    // What the report says is importable really imports.
    const applied = await service.addImported({
      commands: preview.commands,
      timers: preview.timers,
      filters: preview.filters,
      regulars: preview.regulars,
      quotes: preview.quotes,
    });
    expect(applied.commandsAdded).toBe(0);
    expect(applied.timersAdded).toBe(0);
  });

  it("refuses an explicitly wrong version even with the raw fields", () => {
    const preview = previewImport({ format: "stream-cleric-bot", version: 2, commands: [{ name: "so", response: "hi" }] });
    expect(preview.commands).toEqual([]);
    expect(preview.notes.some((line) => line.includes("version 2"))).toBe(true);
  });

  it("says so when the canonical caps leave items behind (#813)", () => {
    const commands = Array.from({ length: 205 }, (_, i) => ({ name: `c${i}`, response: "x" }));
    const preview = previewImport({ format: "stream-cleric-bot", version: 1, commands });
    expect(preview.commands).toHaveLength(200);
    expect(preview.skipped.some((line) => line.includes("Further items were skipped."))).toBe(true);
  });
});

describe("desktop import size bound (#818)", () => {
  it("refuses a payload just over 1 MiB and accepts one just under", async () => {
    const { imports } = harness();
    const over = JSON.stringify({ commands: [{ name: "so", response: "a".repeat(IMPORT_BODY_LIMIT) }] });
    await expect(imports.previewPasted(over)).rejects.toThrow(/1 MiB/);
    const under = JSON.stringify({ commands: [{ name: "so", response: "a".repeat(IMPORT_BODY_LIMIT - 1_000) }] });
    expect(Buffer.byteLength(under, "utf8")).toBeLessThan(IMPORT_BODY_LIMIT);
    await expect(imports.previewPasted(under)).resolves.toMatchObject({ commands: [expect.objectContaining({ name: "so" })] });
  });
});

describe("legacy desktop import surface (#814)", () => {
  it("no longer exposes the replace-by-name IPC or preload calls", () => {
    for (const file of [
      "src/preload/index.ts",
      "src/main/ipc/bot.ts",
      "src/shared/api.ts",
      "src/main/runtime-bot.ts",
      "src/main/account-desk-service.ts",
    ]) {
      const text = fs.readFileSync(file, "utf8");
      expect(text, file).not.toContain("botImportSe");
      expect(text, file).not.toContain("botImportJson");
      expect(text, file).not.toContain("app:bot-import-se");
      expect(text, file).not.toContain("app:bot-import-json");
    }
  });
});

describe("import collision identity (#819)", () => {
  it("catches an alias colliding with a name, within the payload and against the saved file", async () => {
    const { service, imports } = harness();
    await service.saveCommand({ name: "beta", response: "saved" });
    const againstSaved = await imports.previewPasted({
      commands: [{ name: "alpha", response: "a", aliases: ["beta"] }],
      timers: [],
    });
    expect(againstSaved.collisions.commands).toContain("alpha");
    const applied = await imports.apply({ ...againstSaved, importId: againstSaved.importId });
    expect(applied.commandsAdded).toBe(0);

    const inPayload = harness();
    const within = await inPayload.imports.previewPasted({
      commands: [
        { name: "alpha", response: "a", aliases: ["beta"] },
        { name: "beta", response: "b" },
      ],
      timers: [],
    });
    expect(within.collisions.commands).toContain("beta");
    expect(within.collisions.commands).not.toContain("alpha");
  });

  it("catches a slug-derived id collision and leaves a clean payload alone", async () => {
    const { imports } = harness();
    const collided = await imports.previewPasted({
      commands: [],
      timers: [
        { name: "hi there", message: "one", intervalSec: 600 },
        { name: "hithere", message: "two", intervalSec: 600 },
      ],
    });
    expect(collided.collisions.timers).toContain("hithere");

    const clean = await imports.previewPasted({
      commands: [{ name: "alpha", response: "a" }],
      timers: [{ name: "plug", message: "follow", intervalSec: 600 }],
    });
    expect(clean.collisions).toEqual({ commands: [], timers: [], regulars: [] });
  });
});
