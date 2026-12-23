import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AskBoard } from "../src/main/ask-board";
import { AskHistory } from "../src/main/ask-history";
import { AskService, type AskServiceDeps } from "../src/main/ask-service";
import { newAskProfile, type AskChatLine, type AskHistoryEntry, type AskProfile } from "../src/shared/ask-ai";
import { flushDurableWrites, setDurablePerformer, writeAtomically } from "../src/shared/durable-write";
import { expectPrivateMode } from "./expect-mode";

const SECRET = "xai-secret-value-should-not-leak";
const FILE = "ask-history.json";

/** Obviously fake secrets. None of these looks like a real credential. */
const FAKE = {
  bearer: "FAKE-BEARER-VALUE-0000",
  oauth: "FAKE-OAUTH-VALUE-0000",
  queryKey: "FAKE-QUERY-KEY-0000",
  apiKey: "FAKE-API-KEY-0000",
};

function asked(n: number): Omit<AskHistoryEntry, "answer"> {
  return {
    at: 1_700_000_000_000 + n,
    question: `question ${n}`,
    displayName: `viewer ${n}`,
    platform: "twitch",
    persona: "Jeeves",
    connectionLabel: "xAI",
    model: "grok-test",
    outcome: "answered",
    durationMs: 10,
  };
}

function entry(n: number, patch: Partial<AskHistoryEntry> = {}): AskHistoryEntry {
  return { ...asked(n), answer: `answer ${n}`, ...patch };
}

/** A skipped question has no `answer` field at all. */
function skip(n: number): AskHistoryEntry {
  return { ...asked(n), outcome: "skipped", durationMs: 0 };
}

function writeHistoryFile(dir: string, value: unknown): void {
  fs.writeFileSync(path.join(dir, FILE), typeof value === "string" ? value : JSON.stringify(value), { mode: 0o600 });
}

function saved(history: AskHistory): { version: number; entries: AskHistoryEntry[] } {
  return JSON.parse(fs.readFileSync(history.file, "utf8")) as { version: number; entries: AskHistoryEntry[] };
}

function answerBody(text: string, finish = "stop") {
  return {
    choices: [{ message: { content: text }, finish_reason: finish }],
    usage: { prompt_tokens: 3, completion_tokens: 4, reasoning_tokens: 1 },
  };
}

function line(user: string, text: string): AskChatLine {
  return { platform: "twitch", text, displayName: user, login: user, userId: `id-${user}`, roles: [], echo: false };
}

function harness(dir: string, patch: Partial<AskServiceDeps> = {}) {
  const spoken: string[] = [];
  const posts: string[] = [];
  let now = Date.parse("2026-06-15T12:00:00.000Z");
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
  return { service: new AskService(deps), spoken, posts, at: (value: number) => { now = value; } };
}

/** A saved profile with a saved key, ready to be asked. */
async function profile(dir: string, patch: Partial<AskProfile> = {}, deps: Partial<AskServiceDeps> = {}) {
  const box = harness(dir, deps);
  await box.service.create();
  const created = box.service.screen().profiles[0]?.profile ?? newAskProfile("ask");
  const next: AskProfile = { ...created, cooldownMs: 0, userCooldownMs: 0, ...patch };
  await box.service.save(next);
  await box.service.setKey(next.id, SECRET);
  return { ...box, id: next.id, dir };
}

function historyFile(dir: string): { version: number; entries: AskHistoryEntry[] } {
  return JSON.parse(fs.readFileSync(path.join(dir, FILE), "utf8")) as { version: number; entries: AskHistoryEntry[] };
}

describe("ask history store", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await flushDurableWrites();
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  function tmp(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ask-history-"));
    dirs.push(dir);
    return dir;
  }

  it("saves a version 1 file that is private, oldest first, and reads it back in a new store", async () => {
    const dir = tmp();
    const history = new AskHistory(dir);
    expect(history.recent()).toEqual([]);
    await history.record(entry(1));
    await history.record(entry(2));

    const file = saved(history);
    expect(file.version).toBe(1);
    expect(file.entries.map((item) => item.question)).toEqual(["question 1", "question 2"]);
    expectPrivateMode(history.file, 0o600);

    const again = new AskHistory(dir);
    expect(again.recent().map((item) => item.question)).toEqual(["question 2", "question 1"]);
    // An entry read back has every field it was saved with, and no other.
    expect(Object.keys(again.recent()[0] ?? {}).sort()).toEqual([
      "answer", "at", "connectionLabel", "displayName", "durationMs", "model", "outcome", "persona", "platform", "question",
    ]);
  });

  it("starts empty on a missing, broken, empty, or newer file, and records from there", async () => {
    const broken = tmp();
    writeHistoryFile(broken, "{ not json");
    const history = new AskHistory(broken);
    expect(history.recent()).toEqual([]);
    await history.record(entry(1));
    expect(saved(history).entries).toHaveLength(1);

    const empty = tmp();
    writeHistoryFile(empty, "");
    expect(new AskHistory(empty).recent()).toEqual([]);

    const wrongShape = tmp();
    writeHistoryFile(wrongShape, { version: 1, entries: "not a list" });
    expect(new AskHistory(wrongShape).recent()).toEqual([]);

    const newer = tmp();
    writeHistoryFile(newer, { version: 2, entries: [entry(1)] });
    expect(new AskHistory(newer).recent()).toEqual([]);

    const missing = tmp();
    fs.rmSync(missing, { recursive: true, force: true });
    expect(new AskHistory(missing).recent()).toEqual([]);
  });

  it("drops the rows it cannot read and keeps the rest", () => {
    const dir = tmp();
    const rows: unknown[] = [entry(1), null, { question: "no outcome" }, { ...entry(2), outcome: "mystery" }, entry(3), "text"];
    writeHistoryFile(dir, { version: 1, entries: rows });
    const history = new AskHistory(dir);
    expect(history.recent().map((item) => item.question)).toEqual(["question 3", "question 1"]);
  });

  it("holds 1,000 entries under a flood and lets the oldest go", async () => {
    const history = new AskHistory(tmp());
    let last: Promise<void> = Promise.resolve();
    for (let n = 0; n < 1_050; n += 1) last = history.record(entry(n));
    await last;

    const file = saved(history);
    expect(file.version).toBe(1);
    expect(file.entries).toHaveLength(1_000);
    expect(file.entries[0]?.question).toBe("question 50");
    expect(file.entries.at(-1)?.question).toBe("question 1049");
    expect(history.recent()).toHaveLength(1_000);
    expect(history.recent()[0]?.question).toBe("question 1049");
    expect(history.recent().some((item) => item.question === "question 49")).toBe(false);
    expectPrivateMode(history.file, 0o600);
    // One more entry moves the ring by one.
    await history.record(entry(1_050));
    expect(saved(history).entries[0]?.question).toBe("question 51");
  });

  it("trims a stored file to the cap when it is loaded, oldest first", () => {
    const dir = tmp();
    writeHistoryFile(dir, { version: 1, entries: Array.from({ length: 1_050 }, (_, n) => entry(n)) });
    const history = new AskHistory(dir);
    expect(history.recent()).toHaveLength(1_000);
    expect(history.recent().at(-1)?.question).toBe("question 50");
  });

  it("lets a skipped question go before an answered one when the ring is full", async () => {
    const dir = tmp();
    // Nine hundred answers and then a burst of skips: fifty entries have to go, and they are the oldest skips.
    writeHistoryFile(dir, {
      version: 1,
      entries: [...Array.from({ length: 900 }, (_, n) => entry(n)), ...Array.from({ length: 150 }, (_, n) => skip(900 + n))],
    });
    const history = new AskHistory(dir);
    const kept = history.recent();
    expect(kept).toHaveLength(1_000);
    expect(kept.filter((item) => item.outcome === "answered")).toHaveLength(900);
    expect(kept.some((item) => item.question === "question 0")).toBe(true);
    expect(kept.some((item) => item.question === "question 949")).toBe(false);
    expect(kept.some((item) => item.question === "question 950")).toBe(true);

    // A skip that arrives after that still costs the oldest skip, never an answer.
    await history.record(skip(1_050));
    await history.record(skip(1_051));
    const after = history.recent();
    expect(after.filter((item) => item.outcome === "answered")).toHaveLength(900);
    expect(after.some((item) => item.question === "question 951")).toBe(false);
    expect(after[0]?.question).toBe("question 1051");
  });

  it("clips a question and an answer at 2,000 characters, and leaves the answer out when there is none", async () => {
    const history = new AskHistory(tmp());
    await history.record(entry(1, { question: "q".repeat(5_000), answer: "a".repeat(5_000) }));
    const stored = history.recent()[0];
    expect(stored?.question).toBe("q".repeat(2_000));
    expect(stored?.answer).toBe("a".repeat(2_000));
    await history.record(entry(2, { question: "short", answer: undefined }));
    // An answer that was not given is left out, whether the field is missing or holds nothing.
    expect(history.recent()[0]).not.toHaveProperty("answer");
    expect(Object.keys(saved(history).entries[1] ?? {})).not.toContain("answer");
  });

  it("redacts a secret in the text before anything is clipped", async () => {
    const history = new AskHistory(tmp());
    await history.record(entry(1, {
      question: `the old token was oauth:${FAKE.oauth}`,
      answer: `Authorization: Bearer ${FAKE.bearer}. The dragon is east.`,
    }));
    const stored = history.recent()[0];
    const text = fs.readFileSync(history.file, "utf8");
    expect(text).not.toContain(FAKE.oauth);
    expect(text).not.toContain(FAKE.bearer);
    expect(stored?.question).toBe("the old token was oauth:[redacted]");
    // The ordinary text around the secret is kept; the secret's marker stands where the secret was.
    expect(stored?.answer).toMatch(/^Authorization: Bearer \[redacted\]/);
    expect(stored?.answer).toMatch(/The dragon is east\.$/);

    // A secret that straddles the clip is gone whole. Clipping first would
    // leave the front of it in the text; redacting first leaves only its marker.
    const straddle = `${"x".repeat(1_980)} Bearer ${FAKE.bearer} tail`;
    expect(straddle.slice(0, 2_000)).toContain(FAKE.bearer.slice(0, 12));
    await history.record(entry(2, { question: straddle }));
    const clipped = history.recent()[0]?.question ?? "";
    expect(clipped).toHaveLength(2_000);
    expect(clipped).not.toContain("FAKE");
    expect(clipped).toContain("Bearer [redacted]");
  });

  it("keeps a URL to its host and path, and never stores a field it does not know", async () => {
    const history = new AskHistory(tmp());
    await history.record(entry(1, { answer: `https://api.example.invalid/v1/answer?api_key=${FAKE.queryKey}#frag` }));
    expect(history.recent()[0]?.answer).toBe("api.example.invalid/v1/answer");

    const extra = { ...entry(2), apiKey: FAKE.apiKey, session: "fake-session-id-0000", userKey: "fake-user-id-0000" };
    await history.record(extra as AskHistoryEntry);
    const text = fs.readFileSync(history.file, "utf8");
    expect(text).not.toContain(FAKE.queryKey);
    expect(text).not.toContain(FAKE.apiKey);
    expect(text).not.toContain("fake-session-id-0000");
    expect(text).not.toContain("fake-user-id-0000");
    const keys = Object.keys(saved(history).entries[1] ?? {});
    expect(keys).not.toContain("apiKey");
    expect(keys).not.toContain("session");
    expect(keys).not.toContain("userKey");
  });

  it("returns the newest entries first, up to a limit, as copies", async () => {
    const history = new AskHistory(tmp());
    for (let n = 0; n < 5; n += 1) await history.record(entry(n));
    const names = ["question 4", "question 3", "question 2", "question 1", "question 0"];
    expect(history.recent().map((item) => item.question)).toEqual(names);
    expect(history.recent(2).map((item) => item.question)).toEqual(names.slice(0, 2));
    expect(history.recent(0)).toEqual([]);
    expect(history.recent(99)).toHaveLength(5);
    const copy = history.recent(1)[0];
    if (!copy) throw new Error("missing entry");
    copy.question = "changed";
    expect(history.recent(1)[0]?.question).toBe("question 4");
  });

  it("keeps the list whole when a save fails, and the next entry saves all of it", async () => {
    const history = new AskHistory(tmp());
    setDurablePerformer(async () => {
      throw new Error("The disk is full.");
    });
    await expect(history.record(entry(1))).resolves.toBeUndefined();
    expect(history.recent().map((item) => item.question)).toEqual(["question 1"]);
    expect(fs.existsSync(history.file)).toBe(false);

    setDurablePerformer(null);
    await history.record(entry(2));
    expect(saved(history).entries.map((item) => item.question)).toEqual(["question 1", "question 2"]);
  });

  it("does not write into a folder that is gone, and saves the whole list once the folder is back", async () => {
    const dir = tmp();
    const history = new AskHistory(dir);
    fs.rmSync(dir, { recursive: true, force: true });
    await history.record(entry(1));
    expect(fs.existsSync(dir)).toBe(false);
    expect(history.recent()).toHaveLength(1);

    fs.mkdirSync(dir, { mode: 0o700 });
    await history.record(entry(2));
    expect(saved(history).entries).toHaveLength(2);
  });
});

describe("ask history", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await flushDurableWrites();
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  function tmp(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-ask-history-desk-"));
    dirs.push(dir);
    return dir;
  }

  /** One ask, waited until its answer path has run and its history entry is saved. */
  async function ask(box: Awaited<ReturnType<typeof profile>>, user: string, text: string): Promise<void> {
    await box.service.offer(line(user, text));
    await box.service.flush();
  }

  it("records one answered entry with the question, asker, persona, connection, model, and answer", async () => {
    const box = await profile(tmp(), { model: "grok-test" });
    await ask(box, "ada", "!ask where is the dragon");

    const history = box.service.recentHistory();
    expect(history).toHaveLength(1);
    expect(history[0]).toEqual({
      at: Date.parse("2026-06-15T12:00:00.000Z"),
      question: "where is the dragon",
      displayName: "ada",
      platform: "twitch",
      persona: "Jeeves",
      connectionLabel: "xAI",
      model: "grok-test",
      answer: "The dragon is east.",
      outcome: "answered",
      durationMs: 0,
    });
    expect(historyFile(box.dir)).toEqual({ version: 1, entries: [history[0]] });
    expectPrivateMode(path.join(box.dir, FILE), 0o600);
  });

  it("names the persona's own model when it has one, and the host for a custom connection", async () => {
    const base = newAskProfile("ask").personas[0];
    if (!base) throw new Error("missing persona");
    const custom = await profile(tmp(), {
      preset: "custom",
      baseUrl: "https://api.example.invalid/v1/chat/completions",
      model: "grok-test",
      personas: [{ ...base, model: "persona-model" }],
    });
    await ask(custom, "ada", "!ask where");
    expect(custom.service.recentHistory()[0]).toMatchObject({ connectionLabel: "api.example.invalid", model: "persona-model" });

    const plain = await profile(tmp(), {
      preset: "custom",
      baseUrl: "https://api.example.invalid/v1/chat/completions",
      model: "grok-test",
    });
    await ask(plain, "ada", "!ask where");
    expect(plain.service.recentHistory()[0]).toMatchObject({ connectionLabel: "api.example.invalid", model: "grok-test" });
  });

  it("measures how long the question took, from accepted to answered", async () => {
    let answer: (result: { status: number; json: unknown; timedOut: boolean }) => void = () => undefined;
    const box = await profile(tmp(), {}, {
      fetchCompletion: () => new Promise((resolve) => {
        answer = resolve;
      }),
    });
    await box.service.offer(line("ada", "!ask where"));
    box.at(Date.parse("2026-06-15T12:00:04.500Z"));
    answer({ status: 200, json: answerBody("The dragon is east."), timedOut: false });
    await box.service.flush();
    expect(box.service.recentHistory()[0]).toMatchObject({ at: Date.parse("2026-06-15T12:00:04.500Z"), durationMs: 4_500 });
  });

  it("records one error entry for a refused key, and none of the key itself", async () => {
    const box = await profile(tmp(), {}, {
      fetchCompletion: async () => ({ status: 401, json: { error: SECRET }, timedOut: false }),
    });
    await ask(box, "ada", "!ask where");
    expect(box.service.recentHistory()).toHaveLength(1);
    expect(box.service.recentHistory()[0]).toMatchObject({ outcome: "error", question: "where", displayName: "ada" });
    expect(box.service.recentHistory()[0]).not.toHaveProperty("answer");
    expect(fs.readFileSync(path.join(box.dir, FILE), "utf8")).not.toContain(SECRET);
  });

  it("records a missing key and a provider error as errors", async () => {
    const noKey = harness(tmp());
    await noKey.service.create();
    await noKey.service.test("ask", "What is a lab?");
    expect(noKey.service.recentHistory()[0]).toMatchObject({ outcome: "error", question: "What is a lab?", platform: "test" });

    const broken = await profile(tmp(), { retries: 1 }, {
      fetchCompletion: async () => ({ status: 503, json: null, timedOut: false }),
    });
    await ask(broken, "ada", "!ask where");
    expect(broken.service.recentHistory()[0]).toMatchObject({ outcome: "error" });

    const refused = await profile(tmp(), {}, {
      fetchCompletion: async () => ({ status: 200, json: answerBody("", "refusal"), timedOut: false }),
    });
    await ask(refused, "ada", "!ask where");
    expect(refused.service.recentHistory()[0]).toMatchObject({ outcome: "error" });
  });

  it("records a timeout as its own outcome, once, after the retries inside the ask", async () => {
    let calls = 0;
    const box = await profile(tmp(), { retries: 1 }, {
      fetchCompletion: async () => {
        calls += 1;
        return { status: null, json: null, timedOut: true };
      },
    });
    await ask(box, "ada", "!ask where");
    expect(calls).toBe(2);
    expect(box.service.recentHistory()).toHaveLength(1);
    expect(box.service.recentHistory()[0]).toMatchObject({ outcome: "timeout", question: "where" });
    expect(box.service.recentHistory()[0]).not.toHaveProperty("answer");
  });

  it("records a skip with no answer", async () => {
    const box = await profile(tmp(), { cooldownMs: 60_000 });
    await ask(box, "ada", "!ask where");
    await ask(box, "bea", "!ask again");

    const history = box.service.recentHistory();
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({
      outcome: "skipped",
      question: "!ask again",
      displayName: "bea",
      platform: "twitch",
      persona: "Jeeves",
      durationMs: 0,
    });
    expect(history[0]).not.toHaveProperty("answer");
    expect(history[1]).toMatchObject({ outcome: "answered", question: "where" });
  });

  it("writes one entry for a question whose answer arrived and whose speech path then failed", async () => {
    const box = await profile(tmp(), {}, {
      speech: {
        speak(clips, onDone) {
          if (clips.some((clip) => clip.spoken.includes("dragon"))) throw new Error("The speech queue is down.");
          onDone();
        },
      },
    });
    await ask(box, "ada", "!ask first");
    await ask(box, "bea", "!ask second");
    // The first answer was answered by the provider; the failure that followed it is not its outcome.
    expect(box.service.recentHistory().map((item) => [item.question, item.outcome, item.answer ?? null])).toEqual([
      ["second", "answered", "The dragon is east."],
      ["first", "answered", "The dragon is east."],
    ]);
  });

  it("records an answer delivered over the Ask seam, and a seam that stays silent as a timeout", async () => {
    const board = new AskBoard();
    board.bind(() => true, () => undefined);
    let answering = true;
    // A seam that answers through the board while `answering` is on, and otherwise stays silent at once.
    const seam = {
      connected: () => board.connected(),
      offer: (card: Parameters<AskBoard["offer"]>[0]) => board.offer(card),
      notify: (card: Parameters<AskBoard["notify"]>[0]) => board.notify(card),
      wait: (id: string, timeoutMs: number) => (answering ? board.wait(id, timeoutMs) : Promise.resolve(null)),
      close: (id: string) => board.close(id),
    };
    const box = await profile(tmp(), { answerer: "mcp", retries: 0 }, { seam });
    await box.service.offer(line("ada", "!ask where"));
    const card = board.pending()[0];
    expect(board.reply(card?.questionId ?? "", "On the hill.").ok).toBe(true);
    await box.service.flush();
    expect(box.service.recentHistory()[0]).toMatchObject({
      outcome: "answered",
      answer: "On the hill.",
      connectionLabel: "mcp",
      model: "",
    });

    answering = false;
    await box.service.offer(line("bea", "!ask again"));
    await box.service.flush();
    const history = box.service.recentHistory();
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({ outcome: "timeout", question: "again", displayName: "bea" });
    expect(history[0]).not.toHaveProperty("answer");
  });

  it("records a webhook timeout as a timeout and a webhook error as an error", async () => {
    const webhook = (result: { answer: string; status: number | null; timedOut: boolean }) => async () => result;
    const slow = await profile(tmp(), {
      answerer: "webhook",
      webhookUrl: "https://hooks.example/ask",
      webhookWait: true,
      retries: 0,
    }, { fetchWebhook: webhook({ answer: "", status: 200, timedOut: true }) });
    await ask(slow, "ada", "!ask where");
    expect(slow.service.recentHistory()[0]).toMatchObject({ outcome: "timeout", connectionLabel: "webhook", model: "" });

    const down = await profile(tmp(), {
      answerer: "webhook",
      webhookUrl: "https://hooks.example/ask",
      webhookWait: true,
      retries: 0,
    }, { fetchWebhook: webhook({ answer: "", status: 500, timedOut: false }) });
    await ask(down, "ada", "!ask where");
    expect(down.service.recentHistory()[0]).toMatchObject({ outcome: "error" });
  });

  it("keeps the saved key and a secret in the text out of the file", async () => {
    const box = await profile(tmp(), {}, {
      fetchCompletion: async () => ({
        status: 200,
        json: answerBody(`Use Authorization: Bearer ${FAKE.bearer} to call it, or oauth:${FAKE.oauth}.`),
        timedOut: false,
      }),
    });
    await ask(box, "ada", `!ask ${SECRET} oauth:${FAKE.oauth}`);

    const text = fs.readFileSync(path.join(box.dir, FILE), "utf8");
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(FAKE.oauth);
    expect(text).not.toContain(FAKE.bearer);
    expect(box.service.recentHistory()[0]).toMatchObject({ question: "[redacted] oauth:[redacted]" });
    expect(box.service.recentHistory()[0]?.answer).toMatch(/^Use Authorization: Bearer \[redacted\] to call it, or oauth:\[redacted\]/);
  });

  it("starts empty on a broken history file, and the next ask is recorded", async () => {
    const dir = tmp();
    writeHistoryFile(dir, "{ not json");
    const box = await profile(dir);
    expect(box.service.recentHistory()).toEqual([]);
    await ask(box, "ada", "!ask where");
    expect(box.service.recentHistory()).toHaveLength(1);
    expect(historyFile(dir).version).toBe(1);
  });

  it("is read back by a new service over the same folder", async () => {
    const box = await profile(tmp());
    await ask(box, "ada", "!ask where");
    await ask(box, "bea", "!ask again");

    const again = harness(box.dir);
    expect(again.service.recentHistory().map((item) => item.question)).toEqual(["again", "where"]);
    expect(again.service.recentHistory(1).map((item) => item.question)).toEqual(["again"]);
  });

  it("speaks the answer while the history write is still waiting on the disk", async () => {
    const box = await profile(tmp());
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held: string[] = [];
    setDurablePerformer(async (request) => {
      held.push(path.basename(request.file));
      if (path.basename(request.file) === FILE) await gate;
      await writeAtomically(request.file, request.data);
    });
    await box.service.offer(line("ada", "!ask where is the dragon"));
    for (let i = 0; i < 100 && !held.includes(FILE); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));

    // The answer is spoken and the save has not held it up.
    expect(box.spoken.some((text) => text.includes("The dragon is east."))).toBe(true);
    expect(box.service.recentHistory()[0]).toMatchObject({ outcome: "answered" });
    expect(fs.existsSync(path.join(box.dir, FILE))).toBe(false);

    release();
    await box.service.flush();
    expect(historyFile(box.dir).entries).toHaveLength(1);
  });
});
