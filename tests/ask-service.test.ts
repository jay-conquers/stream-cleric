import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ASK_INTRO_HOLD_MS, ASK_SPEAK_FRESH_MS, XAI_CHAT_COMPLETIONS, newAskPersona, newAskProfile, type AskChatLine, type AskProfile } from "../src/shared/ask-ai";
import { ASK_KEY_MISSING, ASK_KEY_REFUSED } from "../src/shared/ask-desk";
import { CHARACTER_VOICE_MISSING_NOTE } from "../src/shared/character-voice";
import { AskService, type AskClip, type AskFetchResult, type AskServiceDeps } from "../src/main/ask-service";
import { flushDurableWrites } from "../src/shared/durable-write";
import { expectPrivateMode } from "./expect-mode";

const SECRET = "xai-secret-value-should-not-leak";

function answerBody(text: string, finish = "stop") {
  return {
    choices: [{ message: { content: text }, finish_reason: finish }],
    usage: { prompt_tokens: 3, completion_tokens: 4, reasoning_tokens: 1 },
  };
}

function line(user: string, text: string): AskChatLine {
  return { platform: "twitch", text, displayName: user, login: user, userId: user, roles: [], echo: false };
}

function harness(dir: string, patch: Partial<AskServiceDeps> = {}) {
  const spoken: string[] = [];
  const posts: string[] = [];
  const warmed: string[] = [];
  const calls: { url: string; apiKey: string; body: Record<string, unknown> }[] = [];
  let now = Date.parse("2026-06-15T12:00:00.000Z");
  const deps: AskServiceDeps = {
    dir,
    now: () => now,
    random: () => 0,
    live: () => ({ "twitch.game": "Chess" }),
    blockedWords: () => [],
    voices: () => ["Piper"],
    fetchCompletion: async (input) => {
      calls.push({ url: input.url, apiKey: input.apiKey, body: input.body });
      return { status: 200, json: answerBody("The dragon is east."), timedOut: false };
    },
    speech: {
      speak(clips, onDone) {
        spoken.push(...clips.map((clip) => clip.spoken));
        onDone();
      },
      warmCharacterVoice(persona) {
        warmed.push(persona.id);
      },
    },
    chat: {
      post: async (text) => {
        posts.push(text);
      },
    },
    conflicts: () => ({ hooks: ["Jeeves hook"], actions: ["Ask rule"] }),
    ...patch,
  };
  return { service: new AskService(deps), spoken, posts, warmed, calls, at: (value: number) => { now = value; } };
}

async function profile(dir: string, patch: Partial<AskProfile> = {}, deps: Partial<AskServiceDeps> = {}) {
  const box = harness(dir, deps);
  await box.service.create();
  const created = box.service.screen().profiles[0]?.profile ?? newAskProfile("ask");
  const next = { ...created, cooldownMs: 0, userCooldownMs: 0, errorAnswer: "Something went wrong.", blockedAnswer: "I can't answer that.", ...patch };
  await box.service.save(next);
  await box.service.setKey(next.id, SECRET);
  return { ...box, id: next.id };
}

describe("ask desk", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    // A finished question saves its history entry in the background. That
    // save lands before the folder it is written to is removed.
    await flushDurableWrites();
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  function tmp(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ask-"));
    dirs.push(dir);
    return dir;
  }

  it("drops the sixth waiting question before calling the provider", async () => {
    const calls: number[] = [];
    const box = await profile(tmp(), { pendingCap: 5 }, {
      fetchCompletion: () => {
        calls.push(1);
        return new Promise<AskFetchResult>(() => undefined);
      },
    });
    await Promise.all([1, 2, 3, 4, 5, 6].map((n) => box.service.offer(line(`u${n}`, `!ask question ${n}`))));
    expect(calls).toHaveLength(5);
  });

  it("retries a timeout once, then refunds that person and speaks the error line", async () => {
    let calls = 0;
    const box = await profile(tmp(), { retries: 1, userCooldownMs: 120_000 }, {
      fetchCompletion: async () => {
        calls += 1;
        return { status: null, json: null, timedOut: true };
      },
    });
    await box.service.offer(line("ada", "!ask where"));
    await box.service.flush();
    expect(calls).toBe(2);
    expect(box.spoken).toContain("Something went wrong.");
    await box.service.offer(line("ada", "!ask again"));
    await box.service.flush();
    expect(calls).toBe(4);
  });

  it("keeps the cooldown when the provider refuses", async () => {
    let calls = 0;
    const box = await profile(tmp(), { userCooldownMs: 120_000 }, {
      fetchCompletion: async () => {
        calls += 1;
        return { status: 200, json: answerBody("", "refusal"), timedOut: false };
      },
    });
    await box.service.offer(line("ada", "!ask where"));
    await box.service.flush();
    expect(box.spoken).toContain("I can't answer that.");
    await box.service.offer(line("ada", "!ask again"));
    await box.service.flush();
    expect(calls).toBe(1);
  });

  it("keeps the cooldown after an answer is delivered", async () => {
    const box = await profile(tmp(), { userCooldownMs: 120_000 });
    await box.service.offer(line("ada", "!ask where"));
    await box.service.flush();
    expect(box.spoken.some((text) => text.includes("dragon"))).toBe(true);
    await box.service.offer(line("ada", "!ask again"));
    await box.service.flush();
    expect(box.calls).toHaveLength(1);
  });

  it("refunds the cooldown when the provider key is refused, and once a missing key is saved", async () => {
    let calls = 0;
    const refused = await profile(tmp(), { userCooldownMs: 120_000 }, {
      fetchCompletion: async () => {
        calls += 1;
        return { status: 401, json: { error: "bad key" }, timedOut: false };
      },
    });
    await refused.service.offer(line("ada", "!ask where"));
    await refused.service.flush();
    expect(refused.service.screen().profiles[0]?.status).toBe(ASK_KEY_REFUSED);
    await refused.service.offer(line("ada", "!ask again"));
    await refused.service.flush();
    expect(calls).toBe(2);

    const missing = harness(tmp());
    await missing.service.create();
    const created = missing.service.screen().profiles[0]?.profile;
    if (!created) throw new Error("missing profile");
    await missing.service.save({ ...created, cooldownMs: 0, userCooldownMs: 120_000, errorAnswer: "Something went wrong." });
    await missing.service.offer(line("ada", "!ask where"));
    await missing.service.flush();
    expect(missing.service.screen().profiles[0]?.status).toBe(ASK_KEY_MISSING);
    expect(missing.calls).toHaveLength(0);
    await missing.service.setKey(created.id, SECRET);
    await missing.service.offer(line("ada", "!ask again"));
    await missing.service.flush();
    expect(missing.calls).toHaveLength(1);
    expect(missing.spoken.some((text) => text.includes("dragon"))).toBe(true);
  });

  it("speaks a canned line for sudo and does not call the provider", async () => {
    const box = await profile(tmp(), { prefilter: ["sudo", "rm -rf", "shutdown", "/etc/", "/usr/", "~/", "../", "/[a-z]:[\\\\/]/"] });
    await box.service.offer(line("ada", "!ask sudo reboot"));
    await box.service.flush();
    expect(box.calls).toHaveLength(0);
    expect(box.spoken.some((text) => text.includes("I can answer a question"))).toBe(true);
  });

  it("posts chat only for both, and a test never posts", async () => {
    const box = await profile(tmp());
    await box.service.offer(line("ada", "!ask where is the dragon"));
    await box.service.flush();
    expect(box.posts).toHaveLength(0);
    expect(box.spoken.some((text) => text.includes("dragon"))).toBe(true);

    const both = box.service.screen().profiles[0]?.profile;
    if (!both) throw new Error("missing profile");
    await box.service.save({ ...both, output: "both" });
    await box.service.offer(line("bea", "!ask where is the castle"));
    await box.service.flush();
    expect(box.posts).toEqual(['Jeeves: "The dragon is east."']);

    await box.service.test(both.id, "where is the tower");
    expect(box.posts).toEqual(['Jeeves: "The dragon is east."']);
    expect(box.spoken.some((text) => text.includes("tower"))).toBe(true);
  });

  it("posts a character persona's answer as text with no speech when the engine is off, and keeps that asker's cooldown", async () => {
    const personas = [{ ...newAskPersona("Jeeves"), characterVoice: "Robot" }];
    const box = await profile(tmp(), { userCooldownMs: 120_000, personas }, {
      characterEngine: {
        enabled: () => false,
        voiceFor: (persona) => (persona.characterVoice === "-" ? "" : persona.characterVoice),
      },
    });
    await box.service.offer(line("ada", "!ask where is the dragon"));
    await box.service.flush();
    expect(box.posts).toEqual(['Jeeves: "The dragon is east."']);
    expect(box.spoken).toEqual([]);
    expect(box.warmed).toEqual([]);
    const calls = box.calls.length;
    await box.service.offer(line("ada", "!ask again"));
    await box.service.flush();
    expect(box.calls).toHaveLength(calls);
  });

  it("still speaks a plain-voice persona while the engine is off", async () => {
    const personas = [{ ...newAskPersona("Jeeves"), characterVoice: "-" }];
    const box = await profile(tmp(), { personas }, {
      characterEngine: {
        enabled: () => false,
        voiceFor: (persona) => (persona.characterVoice === "-" ? "" : persona.characterVoice),
      },
    });
    await box.service.offer(line("ada", "!ask where is the dragon"));
    await box.service.flush();
    expect(box.posts).toEqual([]);
    expect(box.spoken.join(" ")).toContain("The dragon is east.");
    expect(box.spoken.join(" ")).toContain("ada asks");
    expect(box.warmed).toEqual(["jeeves"]);
  });

  it("posts a character answer to chat instead of speaking the plain voice when conversion cannot speak it", async () => {
    const personas = [{ ...newAskPersona("Jeeves"), characterVoice: "Robot" }];
    const box = await profile(tmp(), { personas }, {
      characterEngine: {
        enabled: () => true,
        voiceFor: (persona) => (persona.characterVoice === "-" ? "" : persona.characterVoice),
      },
      speech: {
        speak(clips, onDone) {
          if (clips.every((clip) => clip.spoken.includes(" asks, "))) {
            box.spoken.push(...clips.map((clip) => clip.spoken));
            onDone();
            return;
          }
          const last = clips[clips.length - 1];
          if (last?.onCannotSpeak) {
            void Promise.resolve(last.onCannotSpeak()).finally(onDone);
            return;
          }
          box.spoken.push(...clips.map((clip) => clip.spoken));
          onDone();
        },
      },
    });
    await box.service.offer(line("ada", "!ask where is the dragon"));
    await box.service.flush();
    await box.service.flush();
    expect(box.posts).toEqual(['Jeeves: "The dragon is east."']);
    expect(box.spoken.join(" ")).not.toContain("The dragon is east.");
  });

  it("holds an idle intro for two seconds when the answer is slow, then speaks it before the answer", async () => {
    vi.useFakeTimers();
    try {
      const spoken: Array<{ text: string; voice: string }> = [];
      const dones: Array<() => void> = [];
      let resolveFetch: (result: AskFetchResult) => void = () => undefined;
      const box = await profile(tmp(), { piperVoice: "alan" }, {
        fetchCompletion: () => new Promise((resolve) => {
          resolveFetch = resolve;
        }),
        speech: {
          speak(clips, onDone) {
            spoken.push(...clips.map((clip) => ({ text: clip.spoken, voice: clip.voice })));
            dones.push(onDone);
          },
        },
      });
      await box.service.offer(line("Ada", "!ask where is the dragon"));
      expect(spoken).toEqual([]);
      await vi.advanceTimersByTimeAsync(ASK_INTRO_HOLD_MS - 1);
      expect(spoken).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(spoken).toEqual([{ text: "Ada asks, where is the dragon.", voice: "alan" }]);
      dones[0]?.();
      resolveFetch({ status: 200, json: answerBody("The dragon is east."), timedOut: false });
      const flushing = box.service.flush();
      await vi.runAllTimersAsync();
      await flushing;
      expect(spoken).toEqual([
        { text: "Ada asks, where is the dragon.", voice: "alan" },
        { text: "The dragon is east.", voice: "alan" },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("speaks a fast answer's intro when the answer is ready, without waiting out the hold or repeating it", async () => {
    vi.useFakeTimers();
    try {
      const spoken: Array<{ text: string; voice: string }> = [];
      const box = await profile(tmp(), { piperVoice: "alan" }, {
        speech: {
          speak(clips, onDone) {
            spoken.push(...clips.map((clip) => ({ text: clip.spoken, voice: clip.voice })));
            onDone();
          },
        },
      });
      await box.service.offer(line("Ada", "!ask where is the dragon"));
      await vi.advanceTimersByTimeAsync(0);
      const fast = [
        { text: "Ada asks, where is the dragon.", voice: "alan" },
        { text: "The dragon is east.", voice: "alan" },
      ];
      expect(spoken).toEqual(fast);
      // The answer arrived first, so the hold timer is gone, not left to fire late.
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(ASK_INTRO_HOLD_MS);
      expect(spoken).toEqual(fast);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not start a second intro hold while an earlier question is still ahead", async () => {
    vi.useFakeTimers();
    try {
      const spoken: string[][] = [];
      const dones: Array<() => void> = [];
      const waiters: Array<(result: AskFetchResult) => void> = [];
      const box = await profile(tmp(), {}, {
        fetchCompletion: () => new Promise((resolve) => waiters.push(resolve)),
        speech: {
          speak(clips, onDone) {
            spoken.push(clips.map((clip) => clip.spoken));
            dones.push(onDone);
          },
        },
      });
      await box.service.offer(line("Ada", "!ask first"));
      expect(spoken).toEqual([]);
      expect(vi.getTimerCount()).toBe(1);
      await box.service.offer(line("Bea", "!ask second"));
      expect(waiters).toHaveLength(2);
      expect(vi.getTimerCount()).toBe(1);
      // The first answer arrives inside its hold: the intro speaks now, then the answer.
      waiters[0]?.({ status: 200, json: answerBody("answer-ada"), timedOut: false });
      await vi.advanceTimersByTimeAsync(0);
      expect(spoken).toEqual([["Ada asks, first."]]);
      dones[0]?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(spoken[1]).toEqual(["answer-ada"]);
      dones[1]?.();
      await vi.advanceTimersByTimeAsync(0);
      // Bea never got a hold, so her intro travels with her answer as before.
      waiters[1]?.({ status: 200, json: answerBody("answer-bea"), timedOut: false });
      await vi.advanceTimersByTimeAsync(0);
      expect(spoken[2]).toEqual(["Bea asks, second.", "answer-bea"]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the busy path alone when a question arrives while answers are already speaking", async () => {
    vi.useFakeTimers();
    try {
      const batches: Array<{ clips: AskClip[]; onDone: () => void }> = [];
      const box = await profile(tmp(), {}, {
        speech: {
          speak(clips, onDone) {
            batches.push({ clips, onDone });
          },
        },
      });
      await box.service.offer(line("Ada", "!ask first"));
      await vi.advanceTimersByTimeAsync(0);
      // The fast first answer speaks its intro first; its answer waits behind it.
      expect(batches.map((batch) => batch.clips.map((clip) => clip.spoken))).toEqual([["Ada asks, first."]]);
      await box.service.offer(line("Bea", "!ask second"));
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(0);
      expect(batches).toHaveLength(1);
      batches[0]?.onDone();
      await vi.advanceTimersByTimeAsync(0);
      expect(batches[1]?.clips.map((clip) => clip.spoken)).toEqual(["The dragon is east."]);
      batches[1]?.onDone();
      await vi.advanceTimersByTimeAsync(0);
      expect(batches[2]?.clips.map((clip) => clip.spoken)).toEqual(["Bea asks, second.", "The dragon is east."]);
      // No hold was introduced on the busy path, so nothing speaks late.
      await vi.advanceTimersByTimeAsync(ASK_INTRO_HOLD_MS);
      expect(batches).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not speak an intro for a chat-only profile", async () => {
    const box = await profile(tmp(), { output: "chat" });
    await box.service.offer(line("ada", "!ask where"));
    await box.service.flush();
    expect(box.spoken).toEqual([]);
    expect(box.posts).toEqual(['Jeeves: "The dragon is east."']);
  });

  it("does not speak an answer that would overflow the speech list, posts it to chat instead, and keeps that person's cooldown", async () => {
    const waiters: Array<(result: AskFetchResult) => void> = [];
    const spoken: string[] = [];
    const box = await profile(tmp(), { pendingCap: 2, userCooldownMs: 120_000 }, {
      speech: {
        speak(clips, onDone) {
          spoken.push(...clips.map((clip) => clip.spoken));
          if (clips.every((clip) => clip.spoken.includes(" asks, "))) onDone();
        },
      },
      fetchCompletion: () => new Promise((resolve) => waiters.push(resolve)),
    });
    const send = (user: string, text: string) => box.service.offer(line(user, `!ask ${text}`));
    await send("ann", "one");
    await send("ben", "two");
    expect(waiters).toHaveLength(2);
    await send("cy", "three");
    expect(waiters).toHaveLength(2);
    waiters[0]?.({ status: 200, json: answerBody("answer-one"), timedOut: false });
    waiters[1]?.({ status: 200, json: answerBody("answer-two"), timedOut: false });
    await box.service.flush();
    await send("cy", "three");
    await send("dee", "four");
    expect(waiters).toHaveLength(4);
    waiters[2]?.({ status: 200, json: answerBody("answer-three"), timedOut: false });
    await box.service.flush();
    waiters[3]?.({ status: 200, json: answerBody("answer-four"), timedOut: false });
    await box.service.flush();
    expect(spoken.join(" ")).toContain("answer-one");
    expect(spoken.join(" ")).not.toContain("answer-four");
    expect(box.posts).toContain('Jeeves: "answer-four"');
    await send("dee", "five");
    expect(waiters).toHaveLength(4);
    await send("eve", "six");
    expect(waiters).toHaveLength(5);
  });

  it("refunds the asker when the full-speech-list fallback post fails", async () => {
    const waiters: Array<(result: AskFetchResult) => void> = [];
    const spoken: string[] = [];
    const attempts: string[] = [];
    const box = await profile(tmp(), { pendingCap: 2, userCooldownMs: 120_000 }, {
      speech: {
        speak(clips, onDone) {
          spoken.push(...clips.map((clip) => clip.spoken));
          if (clips.every((clip) => clip.spoken.includes(" asks, "))) onDone();
        },
      },
      chat: {
        post: async (text) => {
          attempts.push(text);
          throw new Error("The platform connection is down.");
        },
      },
      fetchCompletion: () => new Promise((resolve) => waiters.push(resolve)),
    });
    const send = (user: string, text: string) => box.service.offer(line(user, `!ask ${text}`));
    await send("ann", "one");
    await send("ben", "two");
    waiters[0]?.({ status: 200, json: answerBody("answer-one"), timedOut: false });
    waiters[1]?.({ status: 200, json: answerBody("answer-two"), timedOut: false });
    await box.service.flush();
    await send("cy", "three");
    await send("dee", "four");
    expect(waiters).toHaveLength(4);
    waiters[2]?.({ status: 200, json: answerBody("answer-three"), timedOut: false });
    await box.service.flush();
    waiters[3]?.({ status: 200, json: answerBody("answer-four"), timedOut: false });
    await box.service.flush();
    expect(attempts).toContain('Jeeves: "answer-four"');
    expect(spoken.join(" ")).not.toContain("answer-four");
    await send("dee", "five");
    expect(waiters).toHaveLength(5);
  });

  it("keeps the asker's cooldown when the full-speech-list fallback post lands", async () => {
    const waiters: Array<(result: AskFetchResult) => void> = [];
    const spoken: string[] = [];
    const box = await profile(tmp(), { pendingCap: 2, userCooldownMs: 120_000 }, {
      speech: {
        speak(clips, onDone) {
          spoken.push(...clips.map((clip) => clip.spoken));
          if (clips.every((clip) => clip.spoken.includes(" asks, "))) onDone();
        },
      },
      fetchCompletion: () => new Promise((resolve) => waiters.push(resolve)),
    });
    const send = (user: string, text: string) => box.service.offer(line(user, `!ask ${text}`));
    await send("ann", "one");
    await send("ben", "two");
    waiters[0]?.({ status: 200, json: answerBody("answer-one"), timedOut: false });
    waiters[1]?.({ status: 200, json: answerBody("answer-two"), timedOut: false });
    await box.service.flush();
    await send("cy", "three");
    await send("dee", "four");
    expect(waiters).toHaveLength(4);
    waiters[2]?.({ status: 200, json: answerBody("answer-three"), timedOut: false });
    await box.service.flush();
    waiters[3]?.({ status: 200, json: answerBody("answer-four"), timedOut: false });
    await box.service.flush();
    expect(box.posts).toContain('Jeeves: "answer-four"');
    await send("dee", "five");
    expect(waiters).toHaveLength(4);
    await send("eve", "six");
    expect(waiters).toHaveLength(5);
  });

  it("refunds the asker when a full speech list has no text to post", async () => {
    const waiters: Array<(result: AskFetchResult) => void> = [];
    const spoken: string[] = [];
    const box = await profile(tmp(), { pendingCap: 2, userCooldownMs: 120_000, chatTemplate: "https://example.com/only" }, {
      speech: {
        speak(clips, onDone) {
          spoken.push(...clips.map((clip) => clip.spoken));
          if (clips.every((clip) => clip.spoken.includes(" asks, "))) onDone();
        },
      },
      fetchCompletion: () => new Promise((resolve) => waiters.push(resolve)),
    });
    const send = (user: string, text: string) => box.service.offer(line(user, `!ask ${text}`));
    await send("ann", "one");
    await send("ben", "two");
    waiters[0]?.({ status: 200, json: answerBody("answer-one"), timedOut: false });
    waiters[1]?.({ status: 200, json: answerBody("answer-two"), timedOut: false });
    await box.service.flush();
    await send("cy", "three");
    await send("dee", "four");
    expect(waiters).toHaveLength(4);
    waiters[2]?.({ status: 200, json: answerBody("answer-three"), timedOut: false });
    await box.service.flush();
    waiters[3]?.({ status: 200, json: answerBody("answer-four"), timedOut: false });
    await box.service.flush();
    expect(box.posts).toEqual([]);
    expect(spoken.join(" ")).toContain("answer-one");
    expect(spoken.join(" ")).not.toContain("answer-four");
    await send("dee", "five");
    expect(waiters).toHaveLength(5);
  });

  it("posts a waiting answer to chat instead of speaking it once it is stale, and keeps that person's cooldown", async () => {
    const spoken: string[] = [];
    const dones: Array<() => void> = [];
    const box = await profile(tmp(), { userCooldownMs: 120_000 }, {
      speech: {
        speak(clips, onDone) {
          spoken.push(...clips.map((clip) => clip.spoken));
          dones.push(onDone);
        },
      },
    });
    await box.service.offer(line("ada", "!ask first"));
    await box.service.flush();
    dones[0]?.();
    await box.service.flush();
    await box.service.offer(line("bea", "!ask second"));
    await box.service.flush();
    expect(spoken.join(" ")).toContain("dragon");
    const spokenBefore = spoken.length;
    box.at(Date.parse("2026-06-15T12:00:00.000Z") + ASK_SPEAK_FRESH_MS + 1_000);
    dones[1]?.();
    await box.service.flush();
    expect(box.posts).toEqual(['Jeeves: "The dragon is east."']);
    expect(spoken).toHaveLength(spokenBefore);
    const calls = box.calls.length;
    await box.service.offer(line("bea", "!ask again"));
    await box.service.flush();
    expect(box.calls).toHaveLength(calls);
    await box.service.offer(line("cy", "!ask next"));
    await box.service.flush();
    expect(box.calls).toHaveLength(calls + 1);
  });

  it("refunds the asker when a stale answer's fallback post fails", async () => {
    const spoken: string[] = [];
    const dones: Array<() => void> = [];
    const attempts: string[] = [];
    const box = await profile(tmp(), { userCooldownMs: 120_000 }, {
      speech: {
        speak(clips, onDone) {
          spoken.push(...clips.map((clip) => clip.spoken));
          dones.push(onDone);
        },
      },
      chat: {
        post: async (text) => {
          attempts.push(text);
          throw new Error("The platform connection is down.");
        },
      },
    });
    await box.service.offer(line("ada", "!ask first"));
    await box.service.flush();
    dones[0]?.();
    await box.service.flush();
    await box.service.offer(line("bea", "!ask second"));
    await box.service.flush();
    expect(spoken.join(" ")).toContain("dragon");
    const spokenBefore = spoken.length;
    box.at(Date.parse("2026-06-15T12:00:00.000Z") + ASK_SPEAK_FRESH_MS + 1_000);
    dones[1]?.();
    await box.service.flush();
    expect(attempts).toEqual(['Jeeves: "The dragon is east."']);
    expect(spoken).toHaveLength(spokenBefore);
    const calls = box.calls.length;
    await box.service.offer(line("bea", "!ask again"));
    await box.service.flush();
    expect(box.calls).toHaveLength(calls + 1);
  });

  it("refunds the asker when a stale answer has no text to post", async () => {
    const spoken: string[] = [];
    const dones: Array<() => void> = [];
    const box = await profile(tmp(), { userCooldownMs: 120_000, chatTemplate: "https://example.com/only" }, {
      speech: {
        speak(clips, onDone) {
          spoken.push(...clips.map((clip) => clip.spoken));
          dones.push(onDone);
        },
      },
    });
    await box.service.offer(line("ada", "!ask first"));
    await box.service.flush();
    dones[0]?.();
    await box.service.flush();
    await box.service.offer(line("bea", "!ask second"));
    await box.service.flush();
    expect(spoken.join(" ")).toContain("dragon");
    const spokenBefore = spoken.length;
    box.at(Date.parse("2026-06-15T12:00:00.000Z") + ASK_SPEAK_FRESH_MS + 1_000);
    dones[1]?.();
    await box.service.flush();
    expect(box.posts).toEqual([]);
    expect(spoken).toHaveLength(spokenBefore);
    const calls = box.calls.length;
    await box.service.offer(line("bea", "!ask again"));
    await box.service.flush();
    expect(box.calls).toHaveLength(calls + 1);
  });

  it("drops a stale answer with no chat post when the chat backup is off, and refunds the asker", async () => {
    const spoken: string[] = [];
    const dones: Array<() => void> = [];
    const box = await profile(tmp(), { userCooldownMs: 120_000, chatBackup: false }, {
      speech: {
        speak(clips, onDone) {
          spoken.push(...clips.map((clip) => clip.spoken));
          dones.push(onDone);
        },
      },
    });
    await box.service.offer(line("ada", "!ask first"));
    await box.service.flush();
    dones[0]?.();
    await box.service.flush();
    await box.service.offer(line("bea", "!ask second"));
    await box.service.flush();
    expect(spoken.join(" ")).toContain("dragon");
    const spokenBefore = spoken.length;
    box.at(Date.parse("2026-06-15T12:00:00.000Z") + ASK_SPEAK_FRESH_MS + 1_000);
    dones[1]?.();
    await box.service.flush();
    expect(box.posts).toEqual([]);
    expect(spoken).toHaveLength(spokenBefore);
    // Nothing was delivered, so the cooldown is refunded: bea can ask again at once.
    const calls = box.calls.length;
    await box.service.offer(line("bea", "!ask again"));
    await box.service.flush();
    expect(box.calls).toHaveLength(calls + 1);
  });

  it("falls back at the profile's custom wait instead of 90 seconds", async () => {
    const spoken: string[] = [];
    const dones: Array<() => void> = [];
    const batches: AskClip[][] = [];
    let answers = 0;
    const box = await profile(tmp(), { chatBackupAfterSec: 5 }, {
      fetchCompletion: async () => {
        answers += 1;
        return { status: 200, json: answerBody(`answer-${answers}`), timedOut: false };
      },
      speech: {
        speak(clips, onDone) {
          batches.push(clips);
          spoken.push(...clips.map((clip) => clip.spoken));
          dones.push(onDone);
        },
      },
    });
    const start = Date.parse("2026-06-15T12:00:00.000Z");
    await box.service.offer(line("ada", "!ask first"));
    await box.service.flush();
    dones[0]?.();
    await box.service.flush();
    // The second answer is ready while the first answer's clips are still queued.
    await box.service.offer(line("bea", "!ask second"));
    await box.service.flush();
    // Three seconds old: still inside the 5-second wait, so it speaks.
    box.at(start + 3_000);
    dones[1]?.();
    await box.service.flush();
    const second = batches.find((clips) => clips.some((clip) => clip.spoken.includes("answer-2")));
    expect(second).toBeDefined();
    for (const clip of second ?? []) expect(clip.expiresAt).toBe(start + 5_000);
    expect(box.posts).toEqual([]);
    const spokenBefore = spoken.length;
    // Ten seconds old, past the 5-second wait: posted to chat, not spoken.
    await box.service.offer(line("cy", "!ask third"));
    await box.service.flush();
    box.at(start + 13_000);
    dones[2]?.();
    await box.service.flush();
    expect(box.posts).toEqual(['Jeeves: "answer-3"']);
    expect(spoken).toHaveLength(spokenBefore);
  });

  it("keeps a full speech queue silent when the chat backup is off, and refunds the asker", async () => {
    const waiters: Array<(result: AskFetchResult) => void> = [];
    const box = await profile(tmp(), { pendingCap: 2, userCooldownMs: 120_000, chatBackup: false }, {
      speech: {
        speak(clips, onDone) {
          if (clips.every((clip) => clip.spoken.includes(" asks, "))) onDone();
        },
      },
      fetchCompletion: () => new Promise((resolve) => waiters.push(resolve)),
    });
    const send = (user: string, text: string) => box.service.offer(line(user, `!ask ${text}`));
    await send("ann", "one");
    await send("ben", "two");
    waiters[0]?.({ status: 200, json: answerBody("answer-one"), timedOut: false });
    waiters[1]?.({ status: 200, json: answerBody("answer-two"), timedOut: false });
    await box.service.flush();
    await send("cy", "three");
    await send("dee", "four");
    waiters[2]?.({ status: 200, json: answerBody("answer-three"), timedOut: false });
    await box.service.flush();
    waiters[3]?.({ status: 200, json: answerBody("answer-four"), timedOut: false });
    await box.service.flush();
    expect(box.posts).toEqual([]);
    // The full queue dropped dee's answer with no post, so dee may ask again.
    await send("dee", "five");
    expect(waiters).toHaveLength(5);
  });

  it("survives a speech failure inside the async pump instead of leaking an unhandled rejection", async () => {
    const spoken: string[] = [];
    const box = await profile(tmp(), {}, {
      speech: {
        speak(clips, onDone) {
          if (clips.some((clip) => clip.spoken.includes("dragon"))) throw new Error("The speech queue is down.");
          spoken.push(...clips.map((clip) => clip.spoken));
          onDone();
        },
      },
    });
    await box.service.offer(line("ada", "!ask first"));
    await box.service.flush();
    expect(box.calls).toHaveLength(1);
    // The answer clip never landed: the pump failure was contained by the
    // completion path, not leaked, and the service still answers.
    expect(spoken.join(" ")).not.toContain("dragon");
    await box.service.offer(line("bea", "!ask second"));
    await box.service.flush();
    expect(box.calls).toHaveLength(2);
  });

  it("does not leak an unhandled rejection when the failure path itself throws", async () => {
    // The provider throws, so the service falls back to speaking the
    // canned error line — and that speak throws too. `begin` runs the
    // completion without awaiting it, so without a catch in the
    // completion path this rejection is unhandled (Vitest fails this
    // file on unhandled errors).
    const box = await profile(tmp(), {}, {
      fetchCompletion: async () => {
        throw new Error("The provider connection is down.");
      },
      speech: {
        speak(clips, onDone) {
          if (clips.some((clip) => clip.spoken.includes("Something went wrong."))) throw new Error("The speech queue is down.");
          onDone();
        },
      },
    });
    await box.service.offer(line("ada", "!ask first"));
    await box.service.flush();
    await box.service.offer(line("bea", "!ask second"));
    await box.service.flush();
    expect(box.service.screen().profiles).toHaveLength(1);
  });

  it("carries the freshness deadline into the speech queue, and a queue-side expiry posts the answer to chat and keeps the cooldown", async () => {
    const batches: { clips: AskClip[]; onDone: () => void }[] = [];
    const box = await profile(tmp(), { userCooldownMs: 120_000 }, {
      speech: {
        speak(clips, onDone) {
          batches.push({ clips, onDone });
        },
      },
    });
    const start = Date.parse("2026-06-15T12:00:00.000Z");
    await box.service.offer(line("ada", "!ask where"));
    await box.service.flush();
    // The intro readout is its own batch; finishing it hands the answer batch to the queue.
    if (batches[0] && !batches[0].clips.some((clip) => clip.expiresAt !== undefined)) {
      batches[0].onDone();
      await box.service.flush();
    }
    const batch = batches.find((item) => item.clips.some((clip) => clip.expiresAt !== undefined));
    expect(batch).toBeDefined();
    if (!batch) return;
    for (const clip of batch.clips) expect(clip.expiresAt).toBe(start + ASK_SPEAK_FRESH_MS);
    const last = batch.clips[batch.clips.length - 1];
    expect(typeof last?.onExpired).toBe("function");
    for (const clip of batch.clips.slice(0, -1)) expect(clip.onExpired).toBeUndefined();
    expect(box.posts).toEqual([]);
    // The shared queue held the clips past the deadline: it drops them and calls back instead of speaking.
    box.at(start + ASK_SPEAK_FRESH_MS + 1_000);
    last?.onExpired?.();
    batch.onDone();
    await box.service.flush();
    expect(box.posts).toEqual(['Jeeves: "The dragon is east."']);
    const calls = box.calls.length;
    await box.service.offer(line("ada", "!ask again"));
    await box.service.flush();
    expect(box.calls).toHaveLength(calls);
    await box.service.offer(line("cy", "!ask next"));
    await box.service.flush();
    expect(box.calls).toHaveLength(calls + 1);  });

  it("says no key is saved when a question is asked without one", async () => {
    const box = harness(tmp(), {
      fetchCompletion: async () => {
        throw new Error("should not call the provider");
      },
    });
    await box.service.create();
    await box.service.test("ask", "What is a lab?");
    expect(box.service.screen().profiles[0]?.status).toBe(ASK_KEY_MISSING);
    expect(box.calls).toHaveLength(0);
  });

  it("stores the key privately and reports a refused key without writing it down", async () => {
    const dir = tmp();
    const seen: { url: string; body: Record<string, unknown> }[] = [];
    const box = await profile(dir, { logEnabled: true }, {
      fetchCompletion: async (input) => {
        seen.push({ url: input.url, body: input.body });
        return { status: 401, json: { error: SECRET }, timedOut: false };
      },
    });
    const keyFile = path.join(dir, "ask-keys.json");
    expectPrivateMode(keyFile, 0o600);
    await box.service.offer(line("ada", `!ask ${SECRET}`));
    await box.service.flush();
    const screen = JSON.stringify(box.service.screen());
    const ask = fs.readFileSync(path.join(dir, "ask.json"), "utf8");
    const log = fs.readFileSync(path.join(dir, "ask-logs", "2026-06-15.jsonl"), "utf8");
    expect(screen).not.toContain(SECRET);
    expect(ask).not.toContain(SECRET);
    expect(log).not.toContain(SECRET);
    expect(log).toContain("[redacted]");
    expect(screen).toContain(ASK_KEY_REFUSED);
    expect(seen[0]?.url).toBe(XAI_CHAT_COMPLETIONS);
    const messages = seen[0]?.body.messages as { role: string; content: string }[];
    expect(messages[0]?.content).not.toContain(SECRET);
    expect(messages[1]?.content).toContain("ada asked:");
    expect(seen[0]?.body).not.toHaveProperty("tools");
    expect(seen[0]?.body.max_completion_tokens).toBe(256);
  });

  it("leaves cost empty when prices are empty", async () => {
    const dir = tmp();
    const box = await profile(dir, { logEnabled: true });
    await box.service.offer(line("ada", "!ask where"));
    await box.service.flush();
    const log = fs.readFileSync(path.join(dir, "ask-logs", "2026-06-15.jsonl"), "utf8");
    expect(log).toContain("\"cost\":null");
    expect(log).toContain("\"promptTokens\":3");
  });

  it("keeps the import secret out of the preview and writes it on accept", async () => {
    const dir = tmp();
    const box = harness(dir);
    const view = box.service.importPreview(JSON.stringify({
      command: "askjeeves",
      api_key: SECRET,
      log: true,
      extra_knob: true,
    }));
    expect(JSON.stringify(view)).not.toContain(SECRET);
    expect(view.found).toBe(true);
    expect(view.secretPresent).toBe(true);
    expect(view.optInWasOn).toBe(true);
    expect(view.hooks).toEqual(["Jeeves hook"]);
    expect(view.actions).toEqual(["Ask rule"]);
    expect(view.unknownKeys).toContain("extra_knob");
    await box.service.importAccept();
    const keys = fs.readFileSync(path.join(dir, "ask-keys.json"), "utf8");
    const ask = fs.readFileSync(path.join(dir, "ask.json"), "utf8");
    expect(keys).toContain(SECRET);
    expect(ask).not.toContain(SECRET);
    expect(JSON.stringify(box.service.screen())).not.toContain(SECRET);
    expectPrivateMode(path.join(dir, "ask-keys.json"), 0o600);
    expect(box.service.owns("!ask hello", "twitch")).toBe(true);
    expect(box.service.owns("!askjeeves hello", "twitch")).toBe(false);
    expect(box.service.owns("!other hello", "twitch")).toBe(false);
  });

  it("deletes a log file older than 14 days", () => {
    const dir = tmp();
    const logs = path.join(dir, "ask-logs");
    fs.mkdirSync(logs);
    fs.writeFileSync(path.join(logs, "2026-05-01.jsonl"), "old\n");
    fs.writeFileSync(path.join(logs, "2026-06-15.jsonl"), "keep\n");
    harness(dir);
    expect(fs.existsSync(path.join(logs, "2026-05-01.jsonl"))).toBe(false);
    expect(fs.readFileSync(path.join(logs, "2026-06-15.jsonl"), "utf8")).toBe("keep\n");
  });

  it("captures the following chat and ignores a line that repeats the posted answer", async () => {
    const dir = tmp();
    const box = await profile(dir, { captureEnabled: true, captureSec: 60, output: "both" });
    await box.service.offer(line("ada", "!ask where"));
    await box.service.flush();
    await box.service.offer(line("bea", "hello after"));
    const capture = fs.readFileSync(path.join(dir, "ask-logs", "capture-2026-06-15.jsonl"), "utf8");
    expect(capture).toContain("hello after");
    expect(capture).not.toContain(SECRET);
    box.at(Date.parse("2026-06-15T12:02:00.000Z"));
    await box.service.offer(line("cy", "too late"));
    expect(fs.readFileSync(path.join(dir, "ask-logs", "capture-2026-06-15.jsonl"), "utf8")).not.toContain("too late");
    const before = box.calls.length;
    await box.service.offer(line("bot", "The dragon is east."));
    await box.service.flush();
    expect(box.calls).toHaveLength(before);
  });

  it("remembers one line per exchange and speaks the persona that was asked", async () => {
    const dir = tmp();
    const spoken: { user: string; voice: string; modelPath: string }[] = [];
    const calls: { body: Record<string, unknown> }[] = [];
    const box = await profile(dir, { memoryEnabled: true, memoryChars: 800, cooldownMs: 0, userCooldownMs: 0 }, {
      speech: {
        speak(clips, onDone) {
          spoken.push(...clips.map((clip) => ({ user: clip.user, voice: clip.voice, modelPath: clip.modelPath })));
          onDone();
        },
      },
      fetchCompletion: async (input) => {
        calls.push({ body: input.body });
        return {
          status: 200,
          json: answerBody("The dragon keeps a very specific joke that must not be quoted back UNIQUEPUNCHLINE."),
          timedOut: false,
        };
      },
    });
    const created = box.service.screen().profiles[0]?.profile;
    if (!created) throw new Error("missing profile");
    const jeeves = created.personas[0];
    if (!jeeves) throw new Error("missing persona");
    await box.service.save({
      ...created,
      memoryEnabled: true,
      personas: [
        { ...jeeves, prompt: "JEEVES-ONLY-PROMPT", voice: "obadiah", voiceModel: "/voices/obadiah.onnx" },
        { ...jeeves, id: "jeff", name: "Jeff", prompt: "JEFF-ONLY-PROMPT", voice: "alan", voiceModel: "/voices/alan.onnx" },
      ],
    });
    await box.service.offer(line("ada", "!ask jeeves where"));
    await box.service.flush();
    await box.service.offer(line("bea", "!ask jeff where next"));
    await box.service.flush();
    const second = calls[1]?.body.messages as { content: string }[] | undefined;
    const system = second?.[0]?.content ?? "";
    expect(system).toContain("JEFF-ONLY-PROMPT");
    expect(system).not.toContain("UNIQUEPUNCHLINE");
    expect(system).not.toContain("JEEVES-ONLY-PROMPT");
    expect(spoken.some((clip) => clip.user === "Jeeves" && clip.voice === "obadiah" && clip.modelPath === "/voices/obadiah.onnx")).toBe(true);
    expect(spoken.some((clip) => clip.user === "Jeff" && clip.voice === "alan" && clip.modelPath === "/voices/alan.onnx")).toBe(true);
    const memory = fs.readFileSync(path.join(dir, "ask-memory.json"), "utf8");
    expect(memory).toContain("UNIQUEPUNCHLINE");
    await box.service.clearMemory(created.id);
    const cleared = fs.readFileSync(path.join(dir, "ask-memory.json"), "utf8");
    expect(cleared).not.toContain("UNIQUEPUNCHLINE");
  });

  it("does not treat a disabled profile's command as its own", async () => {
    const box = await profile(tmp(), { enabled: false });
    expect(box.service.owns("!ask hello", "twitch")).toBe(false);
  });

  it("warms the helper when a question is accepted and speaks each character's voice", async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const clips: { user: string; characterVoice: string; characterPitch: number | null }[] = [];
    const box = await profile(tmp(), { cooldownMs: 0, userCooldownMs: 0 }, {
      fetchCompletion: async () => {
        order.push("fetch");
        await gate;
        return { status: 200, json: answerBody("Hello there."), timedOut: false };
      },
      speech: {
        speak(next, onDone) {
          order.push("speak");
          clips.push(...next.map((clip) => ({ user: clip.user, characterVoice: clip.characterVoice, characterPitch: clip.characterPitch })));
          onDone();
        },
        warmCharacterVoice(persona) {
          order.push(`warm:${persona.characterVoice}`);
        },
      },
      characterVoices: () => ["Narrator", "Robot"],
    });
    const saved = box.service.screen().profiles[0]?.profile;
    if (!saved) throw new Error("missing profile");
    const jeeves = saved.personas[0];
    if (!jeeves) throw new Error("missing character");
    await box.service.save({
      ...saved,
      personas: [
        { ...jeeves, characterVoice: "Narrator", characterPitch: 3 },
        { ...jeeves, id: "host", name: "Host", prompt: "Host.", characterVoice: "Robot", characterPitch: null },
      ],
    });
    const pending = box.service.offer(line("ada", "!ask where"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(order[0]).toBe("warm:Narrator");
    expect(order.indexOf("warm:Narrator")).toBeLessThan(order.indexOf("fetch"));
    release();
    await pending;
    await box.service.flush();
    expect(clips.some((clip) => clip.user === "Jeeves" && clip.characterVoice === "Narrator" && clip.characterPitch === 3)).toBe(true);

    order.length = 0;
    clips.length = 0;
    await box.service.offer(line("bea", "!ask host hello"));
    await box.service.flush();
    expect(order[0]).toBe("warm:Robot");
    expect(clips.some((clip) => clip.user === "Host" && clip.characterVoice === "Robot" && clip.characterPitch === null)).toBe(true);
    expect(box.service.screen().profiles[0]?.voiceNote).toBe("");
  });

  it("notes a character voice that is no longer in the folder", async () => {
    const box = await profile(tmp(), {}, { characterVoices: () => ["Narrator"] });
    const saved = box.service.screen().profiles[0]?.profile;
    if (!saved?.personas[0]) throw new Error("missing profile");
    await box.service.save({
      ...saved,
      personas: [{ ...saved.personas[0], characterVoice: "Gone" }],
    });
    expect(box.service.screen().profiles[0]?.voiceNote).toBe(CHARACTER_VOICE_MISSING_NOTE);
    await box.service.save({
      ...saved,
      piperVoice: "Piper",
      personas: [{ ...saved.personas[0], voice: "", voiceModel: "", characterVoice: "Narrator" }],
    });
    expect(box.service.screen().profiles[0]?.voiceNote).toBe("");
  });

  it("returns the answer from the silent test entry in audio, both, and chat, with no speech plan, no post, and the persona actually used", async () => {
    for (const output of ["audio", "both", "chat"] as const) {
      const box = await profile(tmp(), {
        output,
        memoryEnabled: true,
        personas: [{ ...newAskPersona("Jeeves", "PERSONA-MARKER"), characterVoice: "Robot" }],
      }, {
        // A silent call must never reach the speech seam. Throwing here makes a
        // plan or a queue call a failing test, not a silent one.
        speech: {
          speak() {
            throw new Error("the silent test entry spoke");
          },
          warmCharacterVoice() {
            throw new Error("the silent test entry warmed a voice");
          },
        },
      });
      const text = await box.service.testText(box.id, "where is the tower");
      expect(text, output).toBe("The dragon is east.");
      expect(box.spoken, output).toEqual([]);
      expect(box.posts, output).toEqual([]);
      expect(box.warmed, output).toEqual([]);
      expect(box.calls, output).toHaveLength(1);
      const body = box.calls[0]?.body as { messages?: { role: string; content: string }[] };
      expect(body.messages?.[0]?.content, output).toContain("PERSONA-MARKER");
      // The real pipeline ran: the exchange is in memory and the history has it.
      expect(box.service.screen().profiles[0]?.recall.exchanges, output).toBe(1);
      expect(box.service.recentHistory()[0]?.outcome, output).toBe("answered");
      expect(box.service.recentHistory()[0]?.answer, output).toBe("The dragon is east.");
    }
  });

  it("answers a silent skip and a provider failure as rejections, and speaks neither", async () => {
    const skipped = await profile(tmp(), { prefilter: ["sudo"] });
    await expect(skipped.service.testText(skipped.id, "sudo reboot")).rejects.toThrow("filters");
    expect(skipped.spoken).toEqual([]);
    expect(skipped.calls).toHaveLength(0);
    expect(skipped.service.recentHistory()[0]?.outcome).toBe("skipped");

    const failed = await profile(tmp(), { retries: 0 }, {
      fetchCompletion: async () => ({ status: 500, json: null, timedOut: false }),
    });
    await expect(failed.service.testText(failed.id, "where is the tower")).rejects.toThrow("Something went wrong.");
    expect(failed.spoken).toEqual([]);
    expect(failed.service.recentHistory()[0]?.outcome).toBe("error");
  });

  it("sets no cooldown on the silent test entry, the same as the window's test path", async () => {
    const box = await profile(tmp(), { userCooldownMs: 120_000 });
    expect(await box.service.testText(box.id, "where is the tower")).toBe("The dragon is east.");
    expect(await box.service.testText(box.id, "where is the castle")).toBe("The dragon is east.");
    expect(box.calls).toHaveLength(2);
  });
});
