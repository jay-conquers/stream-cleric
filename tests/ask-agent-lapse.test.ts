import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AskBoard, ASK_AGENT_LAPSED_MESSAGE, ASK_QUESTION_CLOSED, type AskQuestionCard, type AskSeam } from "../src/main/ask-board";
import { AskService, ASK_AGENT_LAPSED_LINE, readAskConnections, type AskServiceDeps } from "../src/main/ask-service";
import { McpAudit } from "../src/main/mcp-audit";
import { createMcpRouteHandler, syncMcpRoute, type McpConfirmer, type McpReadDesk } from "../src/main/mcp-server";
import { McpStore } from "../src/main/mcp-store";
import { OverlayServer } from "../src/main/server";
import { askActivityOutcomeLabel, type AskActivityEntry } from "../src/shared/ask-desk";
import { ASK_AGENT_LAPSE_MS, newAskProfile, normalizeAskFile, type AskChatLine, type AskProfile } from "../src/shared/ask-ai";
import { flushDurableWrites, setDurablePerformer, writeAtomically, writeExclusively } from "../src/shared/durable-write";
import { Logger } from "../src/shared/logger";
import { planMcpCall } from "../src/shared/mcp-policy";
import { tempDir } from "./helpers/tmp";
import { testAuth } from "./helpers/overlay-auth";

const START = Date.parse("2026-06-15T12:00:00.000Z");
const SECRET = "xai-secret-value-should-not-leak";
/** The profile's intro for `!ask where` from `ada`, spoken while the answer is awaited. */
const INTRO = "ada asks, where.";

function line(user: string, text: string): AskChatLine {
  return { platform: "twitch", text, displayName: user, login: user, userId: `id-${user}`, roles: [], echo: false };
}

function harness(dir: string, patch: Partial<AskServiceDeps> = {}) {
  const spoken: string[] = [];
  const posts: string[] = [];
  const calls: string[] = [];
  let now = START;
  const deps: AskServiceDeps = {
    dir,
    now: () => now,
    random: () => 0,
    live: () => ({}),
    blockedWords: () => [],
    voices: () => [],
    fetchCompletion: async (input) => {
      calls.push(input.url);
      return {
        status: 200,
        json: { choices: [{ message: { content: "The dragon is east." }, finish_reason: "stop" }] },
        timedOut: false,
      };
    },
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
    calls,
    /** Moves the service's clock without running any timer. */
    tick: (ms: number) => { now += ms; },
  };
}

type Box = Awaited<ReturnType<typeof profile>>;

/**
 * A saved profile, ready to be asked, with the Ask log on. The asker's
 * cooldown is long enough to prove a refund.
 */
async function profile(dir: string, patch: Partial<AskProfile> = {}, deps: Partial<AskServiceDeps> = {}) {
  const box = harness(dir, deps);
  await box.service.create();
  const created = box.service.screen().profiles[0]?.profile ?? newAskProfile("ask");
  const next: AskProfile = { ...created, cooldownMs: 0, userCooldownMs: 120_000, errorAnswer: "", logEnabled: true, ...patch };
  await box.service.save(next);
  return { ...box, id: next.id, dir, saved: next };
}

/** An agent-backed profile whose own timeout and retries sit far from the lapse, so the lapse must ignore both. */
function agent(patch: Partial<AskProfile> = {}): Partial<AskProfile> {
  return { answerer: "agent", timeoutMs: 120_000, retries: 3, ...patch };
}

/** The board with a push the test can see, bound the way the session table binds it. */
function boardWith(connected = true): { board: AskBoard; pushed: AskQuestionCard[] } {
  const board = new AskBoard();
  const pushed: AskQuestionCard[] = [];
  board.bind(() => connected, (card) => pushed.push(card));
  return { board, pushed };
}

/** The board behind a seam that counts what the service asks of it. */
function spied(board: AskBoard): { seam: AskSeam; waits: number[]; checks: () => number } {
  const waits: number[] = [];
  let checks = 0;
  const seam: AskSeam = {
    connected: () => {
      checks += 1;
      return board.connected();
    },
    offer: (card) => board.offer(card),
    notify: (card) => board.notify(card),
    wait: (id, timeoutMs) => {
      waits.push(timeoutMs);
      return board.wait(id, timeoutMs);
    },
    close: (id, after) => board.close(id, after),
  };
  return { seam, waits, checks: () => checks };
}

/** Runs every timer due at the fake clock's current time, and the work each one queues. */
async function settle(turns = 8): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) await vi.advanceTimersByTimeAsync(0);
}

/**
 * `AskService.flush()` under fake timers. It waits a timer turn at a time
 * while a question is in flight, so each turn has to be run for it.
 */
async function flushed(box: Box): Promise<void> {
  let done = false;
  const flushing = box.service.flush().then(() => {
    done = true;
  });
  for (let turn = 0; turn < 200 && !done && vi.isFakeTimers(); turn += 1) await vi.advanceTimersByTimeAsync(0);
  await flushing;
}

/** Moves the service's clock and the fake timers forward together, then lets the work settle. */
async function elapse(box: Box, ms: number): Promise<void> {
  box.tick(ms);
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
}

/** Asks as `ada`, under fake timers, and returns the card the question was offered as. */
async function asked(box: Box, board: AskBoard, text = "!ask where"): Promise<AskQuestionCard> {
  vi.useFakeTimers();
  await box.service.offer(line("ada", text));
  await settle();
  const card = board.pending()[0];
  if (!card) throw new Error("the question was not offered");
  return card;
}

function logLines(dir: string): Record<string, unknown>[] {
  return fs.readFileSync(path.join(dir, "ask-logs", "2026-06-15.jsonl"), "utf8")
    .split("\n").filter(Boolean)
    .map((row) => JSON.parse(row) as Record<string, unknown>);
}

describe("ask board with a reason for closing", () => {
  const card = { questionId: "q-1", displayName: "Ada", platform: "twitch", question: "where" };

  it("offers a question to every session at once and names no token", () => {
    const { board, pushed } = boardWith();
    board.offer(card);
    board.notify(card);
    // The push is the public card: the same question, with the persona filled in as an empty name.
    expect(pushed).toEqual([{ ...card, persona: "" }]);
    expect(board.pending()).toEqual([{ ...card, persona: "" }]);
    // What an assistant is shown: a name, a platform, a question, a persona, and an id to answer. Nothing picks a token.
    expect(Object.keys(pushed[0] ?? {}).sort()).toEqual(["displayName", "persona", "platform", "question", "questionId"]);
  });

  it("gives the answer to the first reply and refuses the second", async () => {
    const board = new AskBoard();
    board.offer(card);
    const first = board.wait("q-1", 20);
    const second = board.wait("q-1", 20);
    expect(board.reply("q-1", " On the hill. ")).toEqual({ ok: true });
    expect(board.reply("q-1", "A different answer")).toEqual({ ok: false, message: "That question has already been answered." });
    expect(board.reply("q-1", "A third answer")).toEqual({ ok: false, message: "That question has already been answered." });
    expect(await Promise.all([first, second])).toEqual(["On the hill.", "On the hill."]);
  });

  it("refuses a reply to a plainly closed question as it always has", async () => {
    const board = new AskBoard();
    board.offer(card);
    const waiting = board.wait("q-1", 20);
    board.close("q-1");
    board.close("q-1");
    expect(board.pending()).toEqual([]);
    expect(board.reply("q-1", "late")).toEqual({ ok: false, message: ASK_QUESTION_CLOSED });
    // A close lets its waiters go with nothing.
    expect(await waiting).toBeNull();
    expect(board.reply("q-none", "late")).toEqual({ ok: false, message: ASK_QUESTION_CLOSED });
  });

  it("refuses a reply after a reasoned close with that reason, and reports each discard", async () => {
    const board = new AskBoard();
    const discarded: string[] = [];
    board.offer(card);
    const waiting = board.wait("q-1", 20);
    board.close("q-1", { message: "That question was withdrawn.", onDiscard: (text) => discarded.push(text) });
    expect(await waiting).toBeNull();
    expect(board.reply(" q-1 ", " Too late. ")).toEqual({ ok: false, message: "That question was withdrawn." });
    expect(board.reply("q-1", "Later still")).toEqual({ ok: false, message: "That question was withdrawn." });
    // The text is the trimmed reply, once for each reply.
    expect(discarded).toEqual(["Too late.", "Later still"]);
    // A reply with nothing in it is no discard: there is nothing to report.
    expect(board.reply("q-1", "   ")).toEqual({ ok: false, message: "That question was withdrawn." });
    expect(discarded).toHaveLength(2);
  });

  it("reports a discard for a close that gave no reason, under the board's own refusal", () => {
    const board = new AskBoard();
    const discarded: string[] = [];
    board.offer(card);
    board.close("q-1", { onDiscard: (text) => discarded.push(text) });
    expect(board.reply("q-1", "late")).toEqual({ ok: false, message: ASK_QUESTION_CLOSED });
    expect(discarded).toEqual(["late"]);
  });

  it("keeps the refusal when the one told about a discard throws", () => {
    const board = new AskBoard();
    board.offer(card);
    board.close("q-1", { message: "Closed for the test.", onDiscard: () => { throw new Error("The log is down."); } });
    expect(() => board.reply("q-1", "late")).not.toThrow();
    expect(board.reply("q-1", "late")).toEqual({ ok: false, message: "Closed for the test." });
  });

  it("leaves a closed question's reason behind when the same id is offered again", () => {
    const board = new AskBoard();
    const discarded: string[] = [];
    board.offer(card);
    board.close("q-1", { message: "Withdrawn.", onDiscard: (text) => discarded.push(text) });
    board.offer({ ...card, question: "again" });
    expect(board.reply("q-1", "A fresh answer")).toEqual({ ok: true });
    expect(discarded).toEqual([]);
  });

  it("names the lapse with the lapse constant", () => {
    expect(ASK_AGENT_LAPSE_MS).toBe(60_000);
    expect(ASK_AGENT_LAPSED_MESSAGE).toBe("That question lapsed: no reply arrived within 60 seconds, so this reply is not used.");
  });
});

describe("agent answerer: the lapse rule", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    vi.useRealTimers();
    setDurablePerformer(null);
    await flushDurableWrites();
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  function tmp(): string {
    const dir = tempDir("cleric-ask-agent-");
    dirs.push(dir);
    return dir;
  }

  it("plays a reply that comes before the deadline, and the lapse then never fires", async () => {
    const { board, pushed } = boardWith();
    const box = await profile(tmp(), agent(), { seam: board });
    const card = await asked(box, board);
    expect(pushed).toEqual([card]);
    // The question is read out while the answer is awaited. Nothing else plays.
    expect(box.spoken).toEqual([]);

    // Roughly the latency the Settings page warns about.
    await elapse(box, 30_000);
    expect(box.spoken).toEqual([INTRO]);
    expect(board.reply(card.questionId, "On the hill.")).toEqual({ ok: true });
    await flushed(box);

    expect(box.spoken).toEqual([INTRO, "On the hill."]);
    expect(box.posts).toEqual([]);
    expect(box.calls).toEqual([]);
    expect(box.service.recentHistory()).toMatchObject([{
      outcome: "agent",
      question: "where",
      displayName: "ada",
      platform: "twitch",
      persona: "Jeeves",
      connectionLabel: "agent",
      model: "",
      answer: "On the hill.",
      at: START + 30_000,
      durationMs: 30_000,
    }]);
    expect(logLines(box.dir).map((row) => row.result)).toEqual(["answer"]);
    expect((box.service.screen().activity ?? []).map((row: AskActivityEntry) => askActivityOutcomeLabel(row))).toEqual(["Spoken via overlay"]);

    // The answer was taken, so no clock is left to run out.
    await elapse(box, ASK_AGENT_LAPSE_MS * 2);
    expect(box.spoken).toEqual([INTRO, "On the hill."]);
    expect(box.service.recentHistory()).toHaveLength(1);
    expect(board.pending()).toEqual([]);
    expect(logLines(box.dir)).toHaveLength(1);
  });

  it("at the deadline: a reply the board takes before the lapse timer has fired is still the answer", async () => {
    const { board } = boardWith();
    const box = await profile(tmp(), agent(), { seam: board });
    const card = await asked(box, board);

    // The clock stands exactly on the deadline, and the lapse timer has not run yet.
    box.tick(ASK_AGENT_LAPSE_MS);
    expect(board.reply(card.questionId, "Just in time.")).toEqual({ ok: true });

    // Now the deadline's timers are due. The lapse must find nothing left to end.
    await settle();
    await elapse(box, 5_000);
    await flushed(box);
    expect(box.spoken).toEqual([INTRO, "Just in time."]);
    expect(box.service.recentHistory().map((row) => [row.outcome, row.answer])).toEqual([["agent", "Just in time."]]);
    expect(logLines(box.dir).map((row) => row.result)).toEqual(["answer"]);
  });

  it("at the deadline: once the lapse timer has fired, a reply in the same millisecond loses", async () => {
    const { board } = boardWith();
    const box = await profile(tmp(), agent(), { seam: board });
    const card = await asked(box, board);

    // The lapse timer runs exactly on the deadline, and the clock does not move past it.
    box.tick(ASK_AGENT_LAPSE_MS);
    await vi.advanceTimersByTimeAsync(ASK_AGENT_LAPSE_MS);
    // Only microtasks have run since the timer: the question is already closed.
    expect(board.reply(card.questionId, "Same millisecond.")).toEqual({ ok: false, message: ASK_AGENT_LAPSED_MESSAGE });
    await settle();
    await flushed(box);

    expect(box.spoken).toEqual([INTRO]);
    expect(box.posts).toEqual([]);
    expect(box.service.recentHistory().map((row) => [row.outcome, row.answer])).toEqual([["timeout", undefined]]);
    expect(logLines(box.dir).map((row) => [row.result, row.answer])).toEqual([["lapsed", undefined], ["late-reply", "Same millisecond."]]);
  });

  it("discards a reply after the deadline: nothing plays, and the discard is in the log", async () => {
    const { board } = boardWith();
    const box = await profile(tmp(), agent(), { seam: board });
    const card = await asked(box, board);
    const offeredAt = START;

    await elapse(box, ASK_AGENT_LAPSE_MS);
    await flushed(box);

    // The lapse is in the history with the question and how long the question took.
    expect(box.service.recentHistory()).toMatchObject([{
      outcome: "timeout",
      question: "where",
      displayName: "ada",
      connectionLabel: "agent",
      model: "",
      at: offeredAt + ASK_AGENT_LAPSE_MS,
      durationMs: ASK_AGENT_LAPSE_MS,
    }]);
    expect(box.service.recentHistory()[0]).not.toHaveProperty("answer");
    expect(logLines(box.dir)).toEqual([{
      time: new Date(offeredAt + ASK_AGENT_LAPSE_MS).toISOString(),
      profileId: box.id,
      platform: "twitch",
      displayName: "ada",
      result: "lapsed",
      latencyMs: ASK_AGENT_LAPSE_MS,
      question: "where",
    }]);
    expect((box.service.screen().activity ?? []).map((row: AskActivityEntry) => [row.outcome, askActivityOutcomeLabel(row)])).toEqual([["rejected", "Rejected: no reply in time"]]);
    expect(box.spoken).toEqual([INTRO]);
    expect(box.posts).toEqual([]);

    // Thirty seconds late, the agent answers. The board refuses it.
    await elapse(box, 30_000);
    expect(board.reply(card.questionId, "Too late to be the answer.")).toEqual({ ok: false, message: ASK_AGENT_LAPSED_MESSAGE });
    await elapse(box, 5_000);

    // Nothing played the reply and nothing posted it.
    expect(box.spoken).toEqual([INTRO]);
    expect(box.posts).toEqual([]);
    // The discard is written with what was replied and how long after the offer it arrived.
    expect(logLines(box.dir)[1]).toEqual({
      time: new Date(offeredAt + ASK_AGENT_LAPSE_MS + 30_000).toISOString(),
      profileId: box.id,
      platform: "twitch",
      displayName: "ada",
      result: "late-reply",
      latencyMs: ASK_AGENT_LAPSE_MS + 30_000,
      question: "where",
      answer: "Too late to be the answer.",
    });
    // The history keeps the one entry the lapse wrote. The discarded reply is no answer, so none is added.
    expect(box.service.recentHistory()).toHaveLength(1);
    expect(box.service.recentHistory()[0]).not.toHaveProperty("answer");
    expect(board.pending()).toEqual([]);

    // The asker's cooldown was refunded at the lapse, so the same person can ask again at once.
    await box.service.offer(line("ada", "!ask again"));
    await settle();
    expect(board.pending().map((row) => row.question)).toEqual(["again"]);
    expect(box.service.recentHistory().map((row) => [row.question, row.outcome])).toEqual([["where", "timeout"]]);
  });

  it("runs down the same clock when no Ask session is connected", async () => {
    const { board, pushed } = boardWith(false);
    const { seam, checks } = spied(board);
    const box = await profile(tmp(), agent(), { seam });
    const card = await asked(box, board);

    // Nobody is connected. The question is offered and pushed all the same.
    expect(board.connected()).toBe(false);
    expect(pushed).toEqual([card]);
    await elapse(box, ASK_AGENT_LAPSE_MS - 1);
    expect(box.service.recentHistory()).toEqual([]);
    await elapse(box, 1);
    await flushed(box);

    expect(box.service.recentHistory()).toMatchObject([{ outcome: "timeout", question: "where", durationMs: ASK_AGENT_LAPSE_MS, connectionLabel: "agent" }]);
    // The agent answerer never asks who is connected, so there is no "no agent" path to take.
    expect(checks()).toBe(0);
    expect(logLines(box.dir).map((row) => row.result)).toEqual(["lapsed"]);
    expect(box.spoken).toEqual([INTRO]);
    expect(box.posts).toEqual([]);
    // The question is closed, so a reply now is a discard like any other.
    expect(board.reply(card.questionId, "Nobody was listening.")).toEqual({ ok: false, message: ASK_AGENT_LAPSED_MESSAGE });
    expect(logLines(box.dir)[1]).toMatchObject({ result: "late-reply", answer: "Nobody was listening." });
  });

  it("keeps the clock at sixty seconds whatever the profile's own timeout and retries say", async () => {
    const { board } = boardWith();
    const { seam, waits } = spied(board);
    // On its own settings this profile would give up after four five-second tries.
    const box = await profile(tmp(), agent({ timeoutMs: 5_000, retries: 3 }), { seam });
    await asked(box, board);

    await elapse(box, 5_000);
    expect(waits).toEqual([ASK_AGENT_LAPSE_MS]);
    await elapse(box, ASK_AGENT_LAPSE_MS - 5_000 - 1);
    expect(waits).toEqual([ASK_AGENT_LAPSE_MS]);
    expect(box.service.recentHistory()).toEqual([]);
    await elapse(box, 1);
    await flushed(box);
    // One wait of exactly the lapse, and no second try after it.
    expect(waits).toEqual([ASK_AGENT_LAPSE_MS]);
    expect(box.service.recentHistory()).toMatchObject([{ outcome: "timeout", durationMs: ASK_AGENT_LAPSE_MS }]);
  });

  it("starts the clock when the question is offered, not when it was asked in chat", async () => {
    const { board } = boardWith();
    const box = await profile(tmp(), agent(), { seam: board });
    let release: () => void = () => undefined;
    let writing: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const atSave = new Promise<void>((resolve) => { writing = resolve; });
    setDurablePerformer(async (request) => {
      if (path.basename(request.file) === "ask.json") {
        writing();
        await gate;
      }
      if (request.exclusive) await writeExclusively(request.file, request.data);
      else await writeAtomically(request.file, request.data);
    });
    vi.useFakeTimers();
    // A save holds the queue a question has to wait in.
    const saving = box.service.save(box.saved);
    await atSave;
    const asking = box.service.offer(line("ada", "!ask where"));

    // Asked, but not yet offered: no clock has started, however long the wait.
    await settle();
    expect(board.pending()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    await elapse(box, 20_000);
    expect(board.pending()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);

    // The save finishes and the question is offered now. Its sixty seconds start here.
    release();
    await saving;
    await asking;
    await settle();
    const card = board.pending()[0];
    expect(card?.question).toBe("where");

    // Fifty-nine seconds after the offer is seventy-nine seconds after the ask. The clock did not start at the ask.
    await elapse(box, ASK_AGENT_LAPSE_MS - 1);
    expect(board.reply(card?.questionId ?? "", "On the hill.")).toEqual({ ok: true });
    await flushed(box);
    expect(box.spoken).toEqual([INTRO, "On the hill."]);
    expect(box.service.recentHistory()[0]).toMatchObject({ outcome: "agent", at: START + 20_000 + ASK_AGENT_LAPSE_MS - 1, durationMs: ASK_AGENT_LAPSE_MS - 1 });
  });

  it("reads the question out while the agent works, and speaks the error line when it lapses", async () => {
    const { board } = boardWith();
    const box = await profile(tmp(), agent({ errorAnswer: "Something went wrong." }), { seam: board });
    await asked(box, board);
    await elapse(box, ASK_AGENT_LAPSE_MS);
    await flushed(box);
    // The intro, then the profile's error line at the lapse. No answer ever plays.
    expect(box.spoken).toEqual([INTRO, "Something went wrong."]);
  });
});

describe("agent answerer: the silent test entry", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    vi.useRealTimers();
    await flushDurableWrites();
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  function tmp(): string {
    const dir = tempDir("cleric-ask-agent-test-");
    dirs.push(dir);
    return dir;
  }

  it("offers the test question under the same lapse and returns the reply as text only", async () => {
    const { board, pushed } = boardWith();
    const { seam, waits } = spied(board);
    const box = await profile(tmp(), agent(), { seam });
    vi.useFakeTimers();

    const answer = box.service.testText(box.id, "where is the dragon");
    await settle();
    expect(pushed.map((card) => [card.platform, card.question])).toEqual([["test", "where is the dragon"]]);

    await elapse(box, 30_000);
    expect(board.reply(pushed[0]?.questionId ?? "", "On the hill.")).toEqual({ ok: true });
    await expect(answer).resolves.toBe("On the hill.");
    await flushed(box);

    // Text only, whatever the profile's output: nothing is spoken, the intro included, and nothing is posted.
    expect(box.spoken).toEqual([]);
    expect(box.posts).toEqual([]);
    expect(waits).toEqual([ASK_AGENT_LAPSE_MS]);
    expect(box.service.recentHistory()[0]).toMatchObject({ outcome: "agent", platform: "test", answer: "On the hill.", connectionLabel: "agent" });
    expect(logLines(box.dir).map((row) => row.result)).toEqual(["answer"]);
    // The silent entry leaves the activity feed alone, as it does for every answerer.
    expect(box.service.screen().activity).toEqual([]);
  });

  it("lapses a silent test the same way: the text is refused, nothing is spoken, the clock is the same", async () => {
    const { board } = boardWith(false);
    const { seam, waits } = spied(board);
    const box = await profile(tmp(), agent({ errorAnswer: "Something went wrong.", output: "both" }), { seam });
    vi.useFakeTimers();

    let settled: string | undefined;
    void box.service.testText(box.id, "where is the dragon").then(
      () => { settled = "answered"; },
      (err: Error) => { settled = err.message; },
    );
    // The question is accepted at the clock's start; its clock is the offer from then.
    await settle();
    expect(box.spoken).toEqual([]);
    await elapse(box, ASK_AGENT_LAPSE_MS - 1);
    expect(settled).toBeUndefined();
    await elapse(box, 1);
    await flushed(box);

    expect(settled).toBe(ASK_AGENT_LAPSED_LINE);
    expect(ASK_AGENT_LAPSED_LINE).toBe("No reply arrived within 60 seconds of the question being offered, so the question lapsed.");
    expect(box.spoken).toEqual([]);
    expect(box.posts).toEqual([]);
    expect(waits).toEqual([ASK_AGENT_LAPSE_MS]);
    expect(box.service.recentHistory()[0]).toMatchObject({ outcome: "timeout", platform: "test", durationMs: ASK_AGENT_LAPSE_MS, connectionLabel: "agent" });
    expect(logLines(box.dir).map((row) => row.result)).toEqual(["lapsed"]);
  });
});

describe("the other answerers are untouched by the agent answerer", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    vi.useRealTimers();
    await flushDurableWrites();
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  function tmp(): string {
    const dir = tempDir("cleric-ask-agent-others-");
    dirs.push(dir);
    return dir;
  }

  it("keeps a direct connection on the provider: no offer, no clock, the answer as before", async () => {
    const { board, pushed } = boardWith();
    const { seam, waits, checks } = spied(board);
    const box = await profile(tmp(), {}, { seam });
    await box.service.setKey(box.id, SECRET);
    await box.service.offer(line("ada", "!ask where"));
    await flushed(box);

    expect(box.calls).toHaveLength(1);
    expect(box.spoken.filter((text) => text.includes("The dragon is east."))).toHaveLength(1);
    expect(pushed).toEqual([]);
    expect(board.pending()).toEqual([]);
    expect(waits).toEqual([]);
    expect(checks()).toBe(0);
    expect(box.service.recentHistory()[0]).toMatchObject({ outcome: "answered", connectionLabel: "xAI", answer: "The dragon is east." });
    expect(logLines(box.dir).map((row) => row.result)).toEqual(["answer"]);
    expect(readAskConnections(box.dir).map((row) => row.id)).toEqual([box.id]);
  });

  it("keeps the older assistant answerer on its own rule: no session is an error at once, not a lapse", async () => {
    const { board } = boardWith(false);
    const { seam, waits, checks } = spied(board);
    const box = await profile(tmp(), { answerer: "mcp", retries: 0, timeoutMs: 2_000, errorAnswer: "Something went wrong." }, { seam });
    vi.useFakeTimers();
    await box.service.offer(line("ada", "!ask where"));
    await settle();

    expect(checks()).toBe(1);
    expect(waits).toEqual([]);
    expect(box.spoken).toEqual(["Something went wrong."]);
    expect(box.service.recentHistory()[0]).toMatchObject({ outcome: "error", connectionLabel: "mcp" });
    expect(logLines(box.dir).map((row) => row.result)).toEqual(["no-agent"]);
  });

  it("keeps the older assistant answerer's own timeout, and records its answers as answered", async () => {
    const { board } = boardWith();
    const { seam, waits } = spied(board);
    const box = await profile(tmp(), { answerer: "mcp", retries: 0, timeoutMs: 2_000 }, { seam });
    vi.useFakeTimers();
    await box.service.offer(line("ada", "!ask where"));
    await settle();
    expect(board.reply(board.pending()[0]?.questionId ?? "", "On the hill.")).toEqual({ ok: true });
    await flushed(box);
    expect(box.service.recentHistory()[0]).toMatchObject({ outcome: "answered", answer: "On the hill.", connectionLabel: "mcp" });
    expect(waits).toEqual([2_000]);
  });

  it("loads the agent choice and keeps the direct connection as the default", () => {
    expect(newAskProfile("ask").answerer).toBe("builtin");
    const kept = normalizeAskFile({ v: 2, profiles: [{ id: "ask", command: "ask", answerer: "agent" }] });
    if (kept.status !== "ready") throw new Error("the agent answerer did not load");
    expect(kept.file.profiles[0]?.answerer).toBe("agent");
    // A value the file does not know is the default, so a typo cannot route questions anywhere.
    for (const answerer of ["AGENT", "assistant", "", null, 1, {}, true]) {
      const read = normalizeAskFile({ v: 2, profiles: [{ id: "ask", command: "ask", answerer }] });
      if (read.status !== "ready") throw new Error(`a profile with answerer ${String(answerer)} did not load`);
      expect(read.file.profiles[0]?.answerer, String(answerer)).toBe("builtin");
    }
  });

  it("saves an agent-backed profile and reads it back, and treats it as no model connection", async () => {
    const dir = tmp();
    const box = await profile(dir, agent());
    expect(box.service.screen().profiles[0]?.profile.answerer).toBe("agent");
    expect(JSON.parse(fs.readFileSync(path.join(dir, "ask.json"), "utf8"))).toMatchObject({ profiles: [{ answerer: "agent" }] });
    expect(readAskConnections(dir)).toEqual([]);
  });
});

describe("agent answerer through the assistant server", () => {
  const servers: OverlayServer[] = [];
  const dirs: string[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.stop()));
    await flushDurableWrites();
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  function tmp(): string {
    const dir = tempDir("cleric-ask-agent-mcp-");
    dirs.push(dir);
    return dir;
  }

  /** The app's own Ask entries, reached the way the assistant desk reaches them. Nothing else on the desk is used here. */
  function askDesk(box: Box): McpReadDesk {
    return {
      askProfiles: () => box.service.screen(),
      testAskText: (id: string, question: string, personaId: string | undefined) => box.service.testText(id, question, personaId),
    } as unknown as McpReadDesk;
  }

  async function start(desk: McpReadDesk, board: AskBoard): Promise<{
    port: number;
    token: string;
    store: McpStore;
    audit: McpAudit;
    confirm: ReturnType<typeof vi.fn<McpConfirmer>>;
    grantAsk: () => Promise<void>;
  }> {
    const dir = tmp();
    const store = new McpStore(dir);
    await store.setEnabled(true);
    const created = await store.create("Cursor");
    const audit = new McpAudit(dir);
    const log = new Logger(null);
    const server = new OverlayServer(() => [], log, { auth: testAuth() });
    servers.push(server);
    const confirm = vi.fn<McpConfirmer>(async () => "allow");
    syncMcpRoute(server, true, createMcpRouteHandler({ desk, tokens: () => store.records(), log, version: "0.40.0", confirm, audit, board }));
    return {
      port: await server.start(0),
      token: created.secret,
      store,
      audit,
      confirm,
      grantAsk: async () => {
        // The session needs the Ask grant, and ask_test sits behind the speech grant (#626).
        await store.setGrants(store.state().tokens[0]?.id ?? "", { ask: true, speech: true });
      },
    };
  }

  function call(port: number, token: string, name: string, args: unknown): Promise<{ isError: boolean; text: string }> {
    const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    return new Promise((resolve, reject) => {
      const req = http.request({
        hostname: "127.0.0.1",
        port,
        method: "POST",
        path: "/mcp",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          // The server answers as JSON, or as a stream whose data lines carry the same JSON.
          const text = Buffer.concat(chunks).toString("utf8").trim();
          const payload = text.startsWith("{") ? text : text.split("\n").filter((row) => row.startsWith("data:")).map((row) => row.slice(5).trim()).join("");
          const body = JSON.parse(payload) as { result?: { content?: { text?: string }[]; isError?: boolean } };
          resolve({ isError: body.result?.isError === true, text: body.result?.content?.[0]?.text ?? "" });
        });
      });
      req.on("error", reject);
      req.write(payload);
      req.end();
    });
  }

  /** Real time, a few milliseconds at a time, until the board holds the offered question. */
  async function questionId(board: AskBoard): Promise<string> {
    for (let turn = 0; turn < 400 && board.pending().length === 0; turn += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    const id = board.pending()[0]?.questionId ?? "";
    if (!id) throw new Error("the question was never offered");
    return id;
  }

  it("offers an ask_test question to the board and returns the session's reply as text", async () => {
    const { board } = boardWith();
    const box = await profile(tmp(), agent({ logEnabled: false }), { seam: board });
    const started = await start(askDesk(box), board);
    await started.grantAsk();

    const testing = call(started.port, started.token, "ask_test", { id: box.id, question: "where is the dragon" });
    const id = await questionId(board);
    expect(box.spoken).toEqual([]);

    const reply = await call(started.port, started.token, "ask_reply", { questionId: id, text: "On the hill." });
    expect(reply).toEqual({ isError: false, text: JSON.stringify({ questionId: id }) });
    expect(await testing).toEqual({ isError: false, text: JSON.stringify({ ok: true, id: box.id, text: "On the hill." }) });
    // The test is text only: the reply was never spoken or posted.
    expect(box.spoken).toEqual([]);
    expect(box.posts).toEqual([]);
    expect(box.service.recentHistory()[0]).toMatchObject({ outcome: "agent", platform: "test", answer: "On the hill." });
  });

  it("answers a lapsed test with the lapse line, and refuses and records a reply that comes after it", async () => {
    const { board } = boardWith(false);
    const offered: string[] = [];
    // A seam whose clock has run out the moment it is asked: the question is offered and lapses at once.
    const seam: AskSeam = {
      connected: () => board.connected(),
      offer: (card) => {
        offered.push(card.questionId);
        board.offer(card);
      },
      notify: (card) => board.notify(card),
      wait: async () => null,
      close: (id, after) => board.close(id, after),
    };
    const box = await profile(tmp(), agent({ logEnabled: false }), { seam });
    const started = await start(askDesk(box), board);
    await started.grantAsk();

    const tested = await call(started.port, started.token, "ask_test", { id: box.id, question: "where is the dragon" });
    expect(tested).toEqual({ isError: true, text: ASK_AGENT_LAPSED_LINE });
    expect(offered).toHaveLength(1);
    const id = offered[0] ?? "";

    // The agent's reply arrives after the lapse. The tool is refused with the lapse's own reason, and the refusal is on record with the reply.
    const late = await call(started.port, started.token, "ask_reply", { questionId: id, text: "Too late." });
    expect(late).toEqual({ isError: true, text: ASK_AGENT_LAPSED_MESSAGE });
    const replies = started.audit.recent().filter((row) => row.tool === "ask_reply");
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({
      result: "error",
      summary: ASK_AGENT_LAPSED_MESSAGE,
      args: { tool: "ask_reply", questionId: id, text: "Too late." },
    });
    expect(box.spoken).toEqual([]);
    expect(box.posts).toEqual([]);
    expect(box.service.recentHistory()[0]).toMatchObject({ outcome: "timeout", platform: "test" });
  });

  it("keeps the new-webhook allowance away from Ask profiles", async () => {
    const { board } = boardWith();
    const savedBase = "https://ask.example.invalid/v1/chat/completions";
    const savedHook = "https://hook.example.invalid/ask";
    const box = await profile(tmp(), agent({ preset: "custom", baseUrl: savedBase, webhookUrl: savedHook }), { seam: board });
    const started = await start(askDesk(box), board);
    const id = started.store.state().tokens[0]?.id ?? "";
    await started.store.setGrants(id, { speech: true });
    // The allowance that lets a saved action use a new webhook address is on for this token.
    await started.store.setAllow(id, { allowNewWebhooks: true });
    expect(started.store.records()[0]?.allowNewWebhooks).toBe(true);

    // A web address no saved profile carries is still refused for an Ask profile, before any dialog.
    for (const field of ["baseUrl", "webhookUrl"]) {
      const refused = await call(started.port, started.token, "ask_profiles_save", { id: box.id, preset: "custom", [field]: "https://new.example.invalid/ask" });
      expect(refused.isError, field).toBe(true);
      expect(refused.text, field).toContain("already saved on a profile");
      expect(refused.text, field).not.toContain("new.example.invalid");
    }
    expect(started.confirm).not.toHaveBeenCalled();
    // The saved profile is as it was, and still answers through the agent.
    expect(box.service.screen().profiles[0]?.profile).toMatchObject({ answerer: "agent", baseUrl: savedBase, webhookUrl: savedHook });
  });
});

describe("who may choose the answerer", () => {
  it("keeps the choice in Settings: no assistant tool sets an answerer, in either direction", () => {
    // The planner takes only the fields it names, so an answerer argument is refused before anything is read.
    for (const answerer of ["agent", "builtin", "mcp", "webhook", ""]) {
      const planned = planMcpCall("ask_profiles_save", { id: "ask", answerer });
      expect(planned.ok, answerer).toBe(false);
      if (!planned.ok) expect(planned.refused, answerer).toBe(true);
    }
    // The fields the tool does take are unaffected.
    expect(planMcpCall("ask_profiles_save", { id: "ask", model: "grok-5" }).ok).toBe(true);
  });
});
