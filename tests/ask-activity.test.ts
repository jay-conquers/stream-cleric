import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { newAskProfile, type AskChatLine, type AskProfile } from "../src/shared/ask-ai";
import type { AskScreen } from "../src/shared/ask-desk";
import { AskService, type AskServiceDeps } from "../src/main/ask-service";
import { AskActivityPanel } from "../src/renderer/components/AskActivityPanel";

const SECRET = "xai-secret-value-should-not-leak";

function answerBody(text: string) {
  return { choices: [{ message: { content: text }, finish_reason: "stop" }], usage: {} };
}

function line(user: string, text: string): AskChatLine {
  return { platform: "twitch", text, displayName: user, login: user, userId: user, roles: [], echo: false };
}

function harness(dir: string, patch: Partial<AskServiceDeps> = {}) {
  let now = Date.parse("2026-12-19T12:00:00.000Z");
  const spoken: string[] = [];
  const posts: string[] = [];
  const deps: AskServiceDeps = {
    dir,
    now: () => now,
    random: () => 0,
    live: () => ({}),
    blockedWords: () => [],
    voices: () => [],
    fetchCompletion: async () => ({ status: 200, json: answerBody("The dragon is east."), timedOut: false }),
    speech: {
      speak(clips, onDone) {
        spoken.push(...clips.map((clip) => clip.spoken));
        onDone();
      },
    },
    chat: { post: async (text) => { posts.push(text); } },
    conflicts: () => ({ hooks: [], actions: [] }),
    ...patch,
  };
  return {
    service: new AskService(deps),
    spoken,
    posts,
    at: (value: number) => { now = value; },
  };
}

async function configured(dir: string, patch: Partial<AskProfile> = {}, deps: Partial<AskServiceDeps> = {}) {
  const box = harness(dir, deps);
  await box.service.create();
  const created = box.service.screen().profiles[0]?.profile ?? newAskProfile("ask");
  const next: AskProfile = { ...created, cooldownMs: 0, userCooldownMs: 0, ...patch };
  await box.service.save(next);
  await box.service.setKey(next.id, SECRET);
  return { ...box, id: next.id };
}

describe("Ask activity feed", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  function tmp(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ask-activity-"));
    dirs.push(dir);
    return dir;
  }

  it("records a spoken entry for an answered Ask", async () => {
    const box = await configured(tmp());
    await box.service.offer(line("ada", "!ask where is the dragon"));
    await box.service.flush();
    const activity = box.service.screen().activity ?? [];
    expect(activity[0]).toMatchObject({
      outcome: "spoken",
      question: "where is the dragon",
      persona: "Jeeves",
      reason: "",
    });
    expect(box.spoken.some((text) => text.includes("dragon"))).toBe(true);
  });

  it("records a posted entry when the character-voice engine is off and chat takes the answer", async () => {
    const box = await configured(tmp(), {
      personas: [{ ...newAskProfile("ask").personas[0]!, characterVoice: "Robot" }],
    }, {
      characterEngine: { enabled: () => false, voiceFor: () => "Robot" },
    });
    await box.service.offer(line("ada", "!ask where is the dragon"));
    await box.service.flush();
    const activity = box.service.screen().activity ?? [];
    expect(activity[0]).toMatchObject({ outcome: "posted", reason: "engine off", persona: "Jeeves" });
    expect(box.spoken).toHaveLength(0);
    expect(box.posts.some((text) => text.includes("dragon"))).toBe(true);
  });

  it("records a rejected cooldown entry for a follow-up inside the user cooldown", async () => {
    const box = await configured(tmp(), { cooldownMs: 120_000, userCooldownMs: 0 });
    await box.service.offer(line("ada", "!ask where is the dragon"));
    await box.service.flush();
    await box.service.offer(line("ada", "!ask again"));
    await box.service.flush();
    const activity = box.service.screen().activity ?? [];
    expect(activity.some((entry) => entry.outcome === "rejected" && entry.reason === "cooldown")).toBe(true);
  });

  it("keeps only the newest ten outcomes", async () => {
    const box = await configured(tmp(), { audience: "everyone", userCooldownMs: 0, cooldownMs: 0, prefilter: ["sudo"] });
    for (let index = 0; index < 12; index++) {
      await box.service.offer(line("ada", `!ask sudo ${index}`));
      await box.service.flush();
    }
    expect((box.service.screen().activity ?? []).length).toBe(10);
  });

  it("renders the entries with question, persona, and outcome", () => {
    const screen: AskScreen = {
      profiles: [{
        profile: newAskProfile("ask"),
        keySaved: true,
        hookSaved: false,
        voiceNote: "",
        spend: { spent: 0, remaining: null, warn: false },
        status: "",
        recall: { exchanges: 0, facts: [] },
      }],
      voices: [],
      message: "",
      activity: [
        { id: "1", at: 100, question: "where is the dragon", persona: "Jeeves", outcome: "spoken", reason: "" },
        { id: "2", at: 200, question: "read this very long question that needs a sensible word boundary truncation", persona: "Jeeves", outcome: "posted", reason: "engine off" },
        { id: "3", at: 300, question: "again", persona: "Jeeves", outcome: "rejected", reason: "cooldown" },
      ],
    };
    const html = renderToStaticMarkup(createElement(AskActivityPanel, { screen, now: 400 }));
    expect(html).toContain("Recent Ask");
    expect(html).toContain("where is the dragon");
    expect(html).toContain("Spoken via overlay");
    expect(html).toContain("Posted to chat");
    expect(html).toContain("engine off");
    expect(html).toContain("Rejected: cooldown");
    expect(html).toContain("Jeeves");
    expect(html).toContain("…");
  });

  it("adds the audio-only setup note only when chat backup is off", () => {
    const base = newAskProfile("ask");
    const profile = { ...base, output: "audio" as const, chatBackup: false };
    const screen: AskScreen = {
      profiles: [{
        profile,
        keySaved: true,
        hookSaved: false,
        voiceNote: "",
        spend: { spent: 0, remaining: null, warn: false },
        status: "",
        recall: { exchanges: 0, facts: [] },
      }],
      voices: [],
      message: "",
      activity: [],
    };
    expect(renderToStaticMarkup(createElement(AskActivityPanel, { screen }))).toContain("audio-only with chat backup off");
    expect(renderToStaticMarkup(createElement(AskActivityPanel, {
      screen: { ...screen, profiles: [{ ...screen.profiles[0]!, profile: { ...profile, chatBackup: true } }] },
    }))).not.toContain("audio-only with chat backup off");
  });
});
