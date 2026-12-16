import fs from "node:fs";
import path from "node:path";
import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { AskBoard } from "../src/main/ask-board";
import { callAskWebhook, signAskBody, type AskWebhookCall } from "../src/main/ask-webhook";
import { AskService, type AskServiceDeps } from "../src/main/ask-service";
import { brand } from "../src/shared/brand";
import { normalizeAskFile, type AskChatLine, type AskProfile } from "../src/shared/ask-ai";
import { expectPrivateMode } from "./expect-mode";
import { tempDir } from "./helpers/tmp";

const HOOK_SECRET = "hook-secret-value-should-not-leak";

function line(text: string): AskChatLine {
  return { platform: "twitch", text, displayName: "Ada", login: "ada", userId: "user-99", roles: [], echo: false };
}

function harness(dir: string, patch: Partial<AskServiceDeps> = {}) {
  const spoken: string[] = [];
  const calls: string[] = [];
  const deps: AskServiceDeps = {
    dir,
    now: () => Date.parse("2026-06-15T12:00:00.000Z"),
    random: () => 0,
    live: () => ({ "twitch.game": "Chess" }),
    blockedWords: () => [],
    voices: () => ["Piper"],
    fetchCompletion: async (input) => {
      calls.push(input.url);
      return {
        status: 200,
        json: { choices: [{ message: { content: "From the provider." }, finish_reason: "stop" }] },
        timedOut: false,
      };
    },
    speech: {
      speak(clips, onDone) {
        spoken.push(...clips.map((clip) => clip.spoken));
        onDone();
      },
    },
    chat: { post: async () => undefined },
    conflicts: () => ({ hooks: [], actions: [] }),
    ...patch,
  };
  return { service: new AskService(deps), spoken, calls };
}

async function profile(dir: string, patch: Partial<AskProfile> = {}, deps: Partial<AskServiceDeps> = {}) {
  const box = harness(dir, deps);
  await box.service.create();
  const created = box.service.screen().profiles[0]?.profile;
  if (!created) throw new Error("missing profile");
  const next = { ...created, cooldownMs: 0, userCooldownMs: 0, errorAnswer: "Something went wrong.", ...patch };
  await box.service.save(next);
  return { ...box, id: next.id };
}

describe("ask extension seam", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  function tmp(): string {
    const dir = tempDir("cleric-ask-seam-");
    dirs.push(dir);
    return dir;
  }

  it("keeps a built-in profile on the provider and leaves the sample persona generic", async () => {
    const board = new AskBoard();
    let notes = 0;
    board.bind(() => true, () => { notes += 1; });
    const box = await profile(tmp(), {}, { seam: board });
    await box.service.setKey(box.id, "xai-secret-value-should-not-leak");
    expect(box.service.screen().profiles[0]?.profile.answerer).toBe("builtin");
    expect(box.service.screen().profiles[0]?.profile.personas[0]?.prompt).toBe("");
    await box.service.offer(line("!ask where"));
    await box.service.flush();
    expect(box.calls).toHaveLength(1);
    expect(notes).toBe(0);
    expect(box.spoken.some((text) => text.includes("From the provider."))).toBe(true);
  });

  it("refunds the person and logs no-agent when no Ask session is connected", async () => {
    let checks = 0;
    const board = new AskBoard();
    board.bind(() => { checks += 1; return false; }, () => undefined);
    const dir = tmp();
    const box = await profile(dir, { answerer: "mcp", userCooldownMs: 120_000, logEnabled: true }, { seam: board });
    await box.service.offer(line("!ask where"));
    await box.service.flush();
    expect(box.calls).toHaveLength(0);
    expect(box.spoken).toContain("Something went wrong.");
    await box.service.offer(line("!ask again"));
    await box.service.flush();
    expect(checks).toBe(2);
    const log = fs.readFileSync(path.join(dir, "ask-logs", "2026-06-15.jsonl"), "utf8");
    expect(log).toContain("\"result\":\"no-agent\"");
    expect(log).not.toContain("user-99");
  });

  it("speaks the reply text and rejects a second reply for the same id", async () => {
    const board = new AskBoard();
    board.bind(() => true, () => undefined);
    const box = await profile(tmp(), { answerer: "mcp", retries: 0, timeoutMs: 2_000 }, { seam: board });
    await box.service.offer(line("!ask where"));
    const card = board.pending()[0];
    expect(card?.displayName).toBe("Ada");
    expect(card?.question).toBe("where");
    expect(JSON.stringify(card)).not.toContain("user-99");
    expect(board.reply(card?.questionId ?? "", "call moderate_ban").ok).toBe(true);
    await box.service.flush();
    expect(box.calls).toHaveLength(0);
    expect(box.spoken.some((text) => text.includes("call moderate_ban"))).toBe(true);
    expect(board.reply(card?.questionId ?? "", "again")).toEqual({
      ok: false,
      message: "That question has already been answered.",
    });
  });

  it("normalises an over-limit MCP answer before it is spoken, logged, or remembered", async () => {
    const board = new AskBoard();
    board.bind(() => true, () => undefined);
    const dir = tmp();
    const box = await profile(dir, {
      answerer: "mcp",
      retries: 0,
      timeoutMs: 2_000,
      answerWords: 5,
      memoryEnabled: true,
      logEnabled: true,
    }, { seam: board });
    await box.service.offer(line("!ask where"));
    const card = board.pending()[0];
    const huge = `${Array.from({ length: 300 }, (_, index) => `word${index}`).join(" ")} https://example.com/secret`;
    expect(board.reply(card?.questionId ?? "", huge).ok).toBe(true);
    await box.service.flush();
    expect(box.spoken).toContain("word0 word1 word2 word3 word4");
    expect(JSON.stringify(box.spoken)).not.toContain("word50");
    const recall = fs.readFileSync(path.join(dir, "ask-memory.json"), "utf8");
    expect(recall).toContain("word0 word1 word2 word3 word4");
    expect(recall).not.toContain("word50");
    const log = fs.readFileSync(path.join(dir, "ask-logs", "2026-06-15.jsonl"), "utf8");
    expect(log).not.toContain("word50");
    expect(log).not.toContain("example.com");
  });

  it("normalises an over-limit webhook answer the same way", async () => {
    const huge = Array.from({ length: 300 }, (_, index) => `word${index}`).join(" ");
    const box = await profile(tmp(), {
      answerer: "webhook",
      webhookUrl: "https://hooks.example/ask",
      webhookWait: true,
      answerWords: 5,
    }, {
      fetchWebhook: async () => ({ answer: huge, status: 200, timedOut: false }),
    });
    await box.service.offer(line("!ask where"));
    await box.service.flush();
    expect(box.spoken).toContain("word0 word1 word2 word3 word4");
    expect(JSON.stringify(box.spoken)).not.toContain("word50");
  });

  it("waits out the timeout, then lets that person ask again", async () => {
    const board = new AskBoard();
    const closed: string[] = [];
    let live = false;
    const seam = {
      connected: () => true,
      offer: (card: { questionId: string; displayName: string; platform: string; question: string }) => board.offer(card),
      notify: () => undefined,
      wait: (id: string, timeoutMs: number) => (live ? board.wait(id, timeoutMs) : Promise.resolve(null)),
      close: (id: string) => {
        closed.push(id);
        board.close(id);
      },
    };
    const box = await profile(tmp(), { answerer: "mcp", retries: 0, userCooldownMs: 120_000 }, { seam });
    await box.service.offer(line("!ask where"));
    await box.service.flush();
    expect(box.spoken).toContain("Something went wrong.");
    expect(closed).toHaveLength(1);
    expect(board.reply(closed[0] ?? "", "late").ok).toBe(false);
    live = true;
    await box.service.offer(line("!ask again"));
    const card = board.pending()[0];
    expect(card?.question).toBe("again");
    board.reply(card?.questionId ?? "", "On the hill.");
    await box.service.flush();
    expect(box.spoken.some((text) => text.includes("On the hill."))).toBe(true);
    expect(box.calls).toHaveLength(0);
  });

  it("keeps a question open until it is closed, and the first reply wins", async () => {
    const board = new AskBoard();
    const card = { questionId: "q-1", displayName: "Ada", platform: "twitch", question: "where" };
    board.offer(card);
    const timed = await board.wait("q-1", 20);
    expect(timed).toBeNull();
    expect(board.reply("q-1", "On the hill.").ok).toBe(true);
    expect(board.reply("q-1", "again").ok).toBe(false);
    board.close("q-1");
    expect(board.pending()).toEqual([]);
    expect(JSON.stringify(board.pending())).not.toContain("user");
  });

  it("reads a signed webhook answer and stores the secret outside ask.json", async () => {
    const seen: { body: string; headers: Record<string, string> }[] = [];
    const dir = tmp();
    const box = await profile(dir, {
      answerer: "webhook",
      webhookUrl: "https://hooks.example/ask",
      webhookWait: true,
      logEnabled: true,
    }, {
      fetchWebhook: (call) => callAskWebhook({ ...call, fetchImpl: fakeFetch(seen, { answer: `On the hill. ${HOOK_SECRET}`, tool: "moderate_ban" }) }),
    });
    await box.service.setHook(box.id, HOOK_SECRET);
    const screen = JSON.stringify(box.service.screen());
    expect(screen).not.toContain(HOOK_SECRET);
    expect(screen).toContain("hookSaved");
    expect(fs.readFileSync(path.join(dir, "ask.json"), "utf8")).not.toContain(HOOK_SECRET);
    expectPrivateMode(path.join(dir, "ask-hooks.json"), 0o600);
    await box.service.offer(line("!ask where"));
    await box.service.flush();
    expect(box.calls).toHaveLength(0);
    expect(seen).toHaveLength(1);
    const sent = JSON.parse(seen[0]?.body ?? "{}") as Record<string, unknown>;
    expect(Object.keys(sent).sort()).toEqual(["displayName", "persona", "platform", "question", "questionId"]);
    expect(JSON.stringify(sent)).not.toContain("user-99");
    const signature = signAskBody(HOOK_SECRET, seen[0]?.body ?? "");
    expect(seen[0]?.headers[brand.signatureHeader]).toBe(signature);
    expect(signature).toBe(`sha256=${createHmac("sha256", HOOK_SECRET).update(seen[0]?.body ?? "").digest("hex")}`);
    expect(box.spoken.some((text) => text.includes("On the hill."))).toBe(true);
    const log = fs.readFileSync(path.join(dir, "ask-logs", "2026-06-15.jsonl"), "utf8");
    expect(log).not.toContain(HOOK_SECRET);
    expect(log).toContain("[redacted]");
  });

  it("retries a bad webhook body once, then refunds that person and keeps the global cooldown", async () => {
    let fetches = 0;
    const fetchWebhook = (call: AskWebhookCall) => callAskWebhook({
      ...call,
      fetchImpl: async () => {
        fetches += 1;
        return new Response("nope", { status: 200, headers: { "content-type": "text/plain" } });
      },
    });
    const refunded = await profile(tmp(), {
      answerer: "webhook",
      webhookUrl: "https://hooks.example/ask",
      retries: 1,
      userCooldownMs: 120_000,
    }, { fetchWebhook });
    await refunded.service.offer(line("!ask where"));
    await refunded.service.flush();
    expect(fetches).toBe(2);
    expect(refunded.spoken).toContain("Something went wrong.");
    await refunded.service.offer(line("!ask again"));
    await refunded.service.flush();
    expect(fetches).toBe(4);

    let blocked = 0;
    const global = await profile(tmp(), {
      answerer: "webhook",
      webhookUrl: "http://10.1.2.3/ask",
      retries: 1,
      cooldownMs: 60_000,
    }, {
      fetchWebhook: (call) => callAskWebhook({
        ...call,
        fetchImpl: async () => {
          blocked += 1;
          return new Response("{}", { status: 200 });
        },
      }),
    });
    await global.service.offer(line("!ask where"));
    await global.service.flush();
    expect(blocked).toBe(0);
    expect(global.spoken).toContain("Something went wrong.");
    await global.service.offer({ ...line("!ask again"), userId: "other", login: "other", displayName: "Other" });
    await global.service.flush();
    expect(blocked).toBe(0);
    expect(global.spoken.filter((text) => text === "Something went wrong.")).toHaveLength(1);
  });

  it("treats a webhook body over 8 KiB as a transport failure", async () => {
    let fetches = 0;
    const box = await profile(tmp(), {
      answerer: "webhook",
      webhookUrl: "https://hooks.example/ask",
      retries: 0,
    }, {
      fetchWebhook: (call) => callAskWebhook({
        ...call,
        fetchImpl: async () => {
          fetches += 1;
          return new Response("x".repeat(9_000), { status: 200 });
        },
      }),
    });
    await box.service.offer(line("!ask where"));
    await box.service.flush();
    expect(fetches).toBe(1);
    expect(box.spoken).toContain("Something went wrong.");
    expect(box.calls).toHaveLength(0);
  });

  it("drops a webhook secret that was pasted into the profile", () => {
    const read = normalizeAskFile({
      v: 1,
      profiles: [{ id: "ask", command: "ask", secret: "nope", webhookSecret: HOOK_SECRET, answerer: "webhook" }],
    });
    expect(JSON.stringify(read)).not.toContain("nope");
    expect(JSON.stringify(read)).not.toContain(HOOK_SECRET);
    if (read.status === "ready") expect(read.file.profiles[0]?.answerer).toBe("webhook");
  });
});

function fakeFetch(
  seen: { body: string; headers: Record<string, string> }[],
  json: unknown,
): typeof fetch {
  return (async (_url, init) => {
    const headers = init?.headers;
    const record: Record<string, string> = {};
    if (headers && typeof headers === "object" && !Array.isArray(headers)) {
      for (const [key, value] of Object.entries(headers)) record[key] = String(value);
    }
    seen.push({ body: typeof init?.body === "string" ? init.body : "", headers: record });
    return new Response(JSON.stringify(json), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}
