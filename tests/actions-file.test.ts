import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readActionsDisk, writeActionsEnabled, writeActionsRules } from "../src/main/actions/file";
import { flushDurableWrites } from "../src/shared/durable-write";
import { emptyRule } from "../src/shared/actions-form";
import { tempDir } from "./helpers/bot";

describe("actions file", () => {
  it("turns actions on without rewriting rules or a newer file", async () => {
    const dir = tempDir("cleric-actions-file-");
    const file = path.join(dir, "actions.json");
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      enabled: false,
      note: "keep",
      rules: [{ id: "thanks", name: "Thanks", enabled: true, kinds: ["follow"], steps: [{ id: "widget", type: "future-widget", secret: "keep-me" }] }],
    }));
    const on = await writeActionsEnabled(dir, true);
    expect(on.enabled).toBe(true);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(saved.note).toBe("keep");
    expect(saved.rules[0].steps[0].secret).toBe("keep-me");

    fs.writeFileSync(file, JSON.stringify({ version: 9, enabled: true, rules: [{ id: "x", secret: "stay" }] }));
    expect(() => writeActionsEnabled(dir, false)).toThrow(/newer Stream Cleric/);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).secret ?? JSON.parse(fs.readFileSync(file, "utf8")).rules[0].secret).toBe("stay");
    expect(readActionsDisk(dir).refused).toBe(true);

    fs.writeFileSync(file, "not json");
    const broken = readActionsDisk(dir);
    await flushDurableWrites();
    expect(broken.enabled).toBe(false);
    expect(broken.refused).toBe(false);
    expect(broken.message).toMatch(/copy of the original file/);
    const backups = fs.readdirSync(dir).filter((name) => name.startsWith("actions.json.bak-"));
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, backups[0] ?? ""), "utf8")).toBe("not json");
    expect(fs.readFileSync(file, "utf8")).toBe("not json");
    expect((await writeActionsEnabled(dir, true)).enabled).toBe(true);
    expect(fs.readFileSync(path.join(dir, backups[0] ?? ""), "utf8")).toBe("not json");
    expect(JSON.parse(fs.readFileSync(file, "utf8")).enabled).toBe(true);
  });

  it("saves an edited rule and keeps a step it does not understand", async () => {
    const dir = tempDir("cleric-actions-file-");
    fs.writeFileSync(path.join(dir, "actions.json"), JSON.stringify({
      version: 1,
      enabled: true,
      rules: [{
        id: "thanks",
        name: "Thanks",
        enabled: true,
        kinds: ["follow"],
        steps: [
          { id: "say", type: "chat", text: "Hi", platforms: ["twitch"] },
          { id: "widget", type: "future-widget", secret: "keep-me" },
        ],
      }],
    }));
    const disk = readActionsDisk(dir);
    const rule = disk.rules[0];
    expect(rule).toBeTruthy();
    if (!rule) return;
    rule.name = "Welcome";
    const saved = await writeActionsRules(dir, [rule]);
    expect(saved.rules[0]?.name).toBe("Welcome");
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "actions.json"), "utf8"));
    expect(raw.rules[0].steps[1]).toEqual({ id: "widget", type: "future-widget", secret: "keep-me" });
    const created = emptyRule();
    created.name = "Second";
    created.kinds = ["cheer"];
    expect((await writeActionsRules(dir, [rule, created])).rules.map((item) => item.name)).toEqual(["Welcome", "Second"]);
  });
});
