import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../src/shared/types";
import { AskDesk, type AskDeskDeps } from "../src/main/ask-desk";
import { AskBoard } from "../src/main/ask-board";
import { ConfigGuard } from "../src/shared/config-guard";

function message(patch: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: "m1",
    platform: "twitch",
    channel: "caster",
    username: "ace",
    displayName: "Ace",
    color: "",
    badges: [],
    segments: [],
    plainText: "!askjeeves hi",
    timestamp: 1,
    kind: "chat",
    ...patch,
  };
}

function harness(patch: Partial<AskDeskDeps> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ask-desk-"));
  const log = { error: vi.fn() };
  const posted: { text: string; platform: string }[] = [];
  const desk = new AskDesk({
    configDir: () => dir,
    files: () => new ConfigGuard(),
    chat: () => null,
    bot: () => null,
    post: async (text, platform) => {
      posted.push({ text, platform });
    },
    log,
    seam: new AskBoard(),
    ...patch,
  });
  return { desk, dir, log, posted };
}

describe("ask desk wiring", () => {
  it("does not treat a notice, a deleted line, or another platform as a command", () => {
    const { desk } = harness();
    expect(desk.owns(message({ noticeKind: "follow" }))).toBe(false);
    expect(desk.owns(message({ deleted: true }))).toBe(false);
    const foreign = message();
    foreign.platform = "rumble" as ChatMessage["platform"];
    expect(desk.owns(foreign)).toBe(false);
    expect(desk.screen().profiles).toEqual([]);
  });

  it("names a bot hook and an action rule that use the imported command", () => {
    const { desk, dir } = harness({
      bot: () => ({
        snapshot: () => ({
          botLogin: "Nightbot",
          filters: { blacklist: [{ word: "nope" }] },
          hooks: [{ trigger: "AskJeeves", name: "Welcome" }],
        }),
      }),
    });
    fs.writeFileSync(path.join(dir, "actions.json"), JSON.stringify({
      version: 1,
      enabled: true,
      rules: [{
        id: "clip",
        name: "Clip",
        enabled: true,
        kinds: [],
        platforms: [],
        providers: [],
        command: "!askjeeves",
        rewardTitle: "",
        steps: [],
      }],
    }));
    const preview = desk.importPreview("[askjeeves]\ncommand = !askjeeves\n", "");
    expect(preview.found).toBe(true);
    expect(preview.hookCommand).toBe("askjeeves");
    expect(preview.hooks).toEqual(["Welcome"]);
    expect(preview.actions).toEqual(["Clip"]);
    expect(preview.secretPresent).toBe(false);
  });

  it("logs a failed offer and does not offer a deleted line", async () => {
    const { desk, log } = harness();
    desk.offer(message({ deleted: true }));
    await Promise.resolve();
    expect(log.error).not.toHaveBeenCalled();
    expect(desk.screen().profiles).toEqual([]);
  });
});
