import { describe, expect, it } from "vitest";
import { ruleForTrigger } from "../src/main/actions/trigger";
import { McpRateLimit } from "../src/main/mcp-limit";
import {
  categoryGranted,
  categorySkipped,
  confirmSentence,
  confirmationAlwaysSkipped,
  confirmationSkipped,
  confirmationSkippedForToken,
  planAskMemoryRead,
  planCategorySearch,
  planMcpCall,
  rateBucket,
  toolCategory,
  toolClass,
  toolGranted,
  visibleToolNames,
  SPEECH_SETTABLE_FIELDS,
  SPEECH_UNSAVED_FIELDS,
  type McpAskProfilesSaveCall,
} from "../src/shared/mcp-policy";
import { MCP_CATEGORIES, defaultMcpGrants, defaultMcpOptOut, type McpCategoryKey, type McpGrants, type McpOptOut } from "../src/shared/mcp";
import { ASK_PROMPT_MAX, ASK_QUESTION_CHARS_MAX } from "../src/shared/ask-ai";
import { ASK_TOOL_NAMES, GUARDED_TOOL_NAMES, LIVE_TOOL_NAMES, LOCAL_TOOL_NAMES, READ_TOOL_NAMES, SPEECH_PATH_FIELDS } from "../src/shared/mcp-tools";
import { DEFAULT_BUILTIN_TTS, normalizeBuiltinTts, type BuiltinTtsSettings } from "../src/shared/tts-builtin";

/** A saved base address no tool may echo. */
const SAVED = "https://ask.example.invalid/v1/chat/completions";

/** Every guarded tool that has shipped in one category. */
function guardedIn(category: McpCategoryKey): string[] {
  return GUARDED_TOOL_NAMES.filter((name) => toolCategory(name) === category);
}

/** Every category key set to one value. */
function eachCategory(value: boolean): Record<McpCategoryKey, boolean> {
  return Object.fromEntries(MCP_CATEGORIES.map(({ key }) => [key, value])) as Record<McpCategoryKey, boolean>;
}

/** One category turned on, or off, over the default flags. */
function onlyCategory<F extends object>(flags: F, key: McpCategoryKey, value: boolean): F & Record<McpCategoryKey, boolean> {
  return { ...flags, [key]: value } as F & Record<McpCategoryKey, boolean>;
}

describe("mcp call policy", () => {
  it("plans a category search: query required and scrubbed, platform twitch or kick, no extra keys", () => {
    expect(planCategorySearch({ query: "Cozy games" })).toEqual({
      ok: true,
      call: { tool: "category_search", query: "Cozy games", platform: "twitch" },
    });
    expect(planCategorySearch({ query: "Cozy", platform: "kick" })).toEqual({
      ok: true,
      call: { tool: "category_search", query: "Cozy", platform: "kick" },
    });
    expect(planCategorySearch({ query: "  Cozy  " })).toEqual({
      ok: true,
      call: { tool: "category_search", query: "Cozy", platform: "twitch" },
    });
    const scrubbed = planCategorySearch({ query: "Cozy https://evil.example/x" });
    expect(scrubbed.ok && scrubbed.call.query).toBe("Cozy");
    const long = planCategorySearch({ query: "a".repeat(200) });
    expect(long.ok && long.call.query.length).toBe(100);

    for (const args of [{}, { query: "" }, { query: "   " }, { query: 7 }, { query: "/home/user/game" }, null, "text"]) {
      expect(planCategorySearch(args).ok, JSON.stringify(args)).toBe(false);
    }
    for (const platform of ["youtube", "Twitch", "", 1]) {
      expect(planCategorySearch({ query: "Cozy", platform }).ok, String(platform)).toBe(false);
    }
    expect(planCategorySearch({ query: "Cozy", extra: true })).toMatchObject({ ok: false, refused: true });
    expect(planCategorySearch({ query: "Cozy", platform: "kick", query2: "x" })).toMatchObject({ ok: false, refused: true });
  });

  it("names the assistant, the person, the timeout, and the Shield Mode change", () => {
    const planned = planMcpCall("moderate_timeout", { messageId: "msg-1", seconds: 600 });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(confirmSentence("Cursor", planned.call, "@someone")).toBe("Cursor wants to time out @someone for 10 minutes.");
    const on = planMcpCall("shield_set", { active: true });
    expect(on.ok).toBe(true);
    if (on.ok) {
      expect(confirmSentence("Cursor", on.call))
        .toBe("Cursor wants to turn Shield Mode on, so chat switches to your stricter Shield rules right away.");
    }
    const off = planMcpCall("shield_set", { active: false });
    expect(off.ok).toBe(true);
    if (off.ok) {
      expect(confirmSentence("Cursor", off.call))
        .toBe("Cursor wants to turn Shield Mode off, so chat goes back to your usual rules.");
    }
  });

  it("names the resolved rule, redeem, command, timer, and sound timer", () => {
    const action = planMcpCall("action_trigger", { ruleId: "rule-1" });
    expect(action.ok).toBe(true);
    if (action.ok) {
      expect(confirmSentence("Cursor", action.call, "", { name: "Raid thanks", steps: ["webhook", "chat"] }))
        .toBe("Cursor wants to run saved action \"Raid thanks\" (steps: webhook, chat).");
      expect(confirmSentence("Cursor", action.call)).toBe("Cursor wants to run saved action rule-1.");
      expect(confirmSentence("Cursor", action.call, "", { name: "Raid thanks" }))
        .toBe("Cursor wants to run saved action \"Raid thanks\".");
    }
    const redeemTest = planMcpCall("redeem_test", { rewardId: "reward-1" });
    expect(redeemTest.ok).toBe(true);
    if (redeemTest.ok) {
      expect(confirmSentence("Cursor", redeemTest.call, "", { name: "Horn blast" }))
        .toBe("Cursor wants to test channel redeem \"Horn blast\".");
      expect(confirmSentence("Cursor", redeemTest.call)).toBe("Cursor wants to test channel redeem \"reward-1\".");
    }
    const redeemDelete = planMcpCall("redeem_delete", { rewardId: "reward-1" });
    expect(redeemDelete.ok).toBe(true);
    if (redeemDelete.ok) {
      expect(confirmSentence("Cursor", redeemDelete.call, "", { name: "Horn blast" }))
        .toBe("Cursor wants to delete channel redeem \"Horn blast\".");
    }
    const commandDelete = planMcpCall("command_delete", { id: "cmd-1" });
    expect(commandDelete.ok).toBe(true);
    if (commandDelete.ok) {
      expect(confirmSentence("Cursor", commandDelete.call, "", { name: "hi" }))
        .toBe("Cursor wants to delete bot command \"hi\".");
      expect(confirmSentence("Cursor", commandDelete.call)).toBe("Cursor wants to delete bot command \"cmd-1\".");
    }
    const timerDelete = planMcpCall("timer_delete", { id: "timer-1" });
    expect(timerDelete.ok).toBe(true);
    if (timerDelete.ok) {
      expect(confirmSentence("Cursor", timerDelete.call, "", { name: "soon" }))
        .toBe("Cursor wants to delete bot timer \"soon\".");
    }
    const soundTest = planMcpCall("sound_timer_test", { id: "sound-1" });
    expect(soundTest.ok).toBe(true);
    if (soundTest.ok) {
      expect(confirmSentence("Cursor", soundTest.call, "", { name: "Air horn" }))
        .toBe("Cursor wants to test sound timer \"Air horn\".");
      expect(confirmSentence("Cursor", soundTest.call)).toBe("Cursor wants to test sound timer \"sound-1\".");
    }
  });

  it("names the stream fields being changed", () => {
    const all = planMcpCall("stream_update", { applyAll: true, title: "New title", edits: [] });
    expect(all.ok).toBe(true);
    if (all.ok) {
      expect(confirmSentence("Cursor", all.call))
        .toBe("Cursor wants to update the stream title to \"New title\" on all platforms.");
    }
    const edits = planMcpCall("stream_update", {
      applyAll: false,
      edits: [
        { platform: "twitch", title: "New title", gameId: "123", tags: ["fun", "games"] },
        { platform: "youtube", title: "YT title" },
      ],
    });
    expect(edits.ok).toBe(true);
    if (edits.ok) {
      expect(confirmSentence("Cursor", edits.call))
        .toBe("Cursor wants to update twitch title to \"New title\" with category \"123\" and tags \"fun\", \"games\"; youtube title to \"YT title\".");
    }
  });

  it("shows the exact chat payload, however long, with an email-shaped string intact", () => {
    const text = `${"a".repeat(90)} someone@example.com`;
    const planned = planMcpCall("chat_send", { text, platforms: ["twitch"] });
    expect(planned.ok).toBe(true);
    if (planned.ok) {
      expect(confirmSentence("Cursor", planned.call)).toBe(`Cursor wants to post in chat: ${text}`);
    }
  });

  it("plans a spoken line with and without a saved voice name", () => {
    expect(planMcpCall("tts_speak", { text: "Welcome back, everyone." })).toEqual({
      ok: true,
      call: { tool: "tts_speak", text: "Welcome back, everyone." },
    });
    expect(planMcpCall("tts_speak", { text: "Welcome back.", name: "Aria" })).toEqual({
      ok: true,
      call: { tool: "tts_speak", text: "Welcome back.", name: "Aria" },
    });
    // The accepted line is the scrubbed line: control characters never reach the speech path.
    expect(planMcpCall("tts_speak", { text: "Hi\u0000 there" })).toEqual({
      ok: true,
      call: { tool: "tts_speak", text: "Hi there" },
    });
    expect(rateBucket("tts_speak")).toBe("live");
    expect(confirmationSkipped(defaultMcpOptOut(), "tts_speak")).toBe(false);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), actWithoutAsking: true }, "tts_speak")).toBe(true);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), moderation: true }, "tts_speak")).toBe(false);
  });

  it("refuses a spoken line that is missing, too long, a URL or path, secret-shaped, or has an extra key", () => {
    for (const args of [undefined, {}, { text: "" }, { text: "   " }, { text: 42 }, { text: "a".repeat(501) }]) {
      const planned = planMcpCall("tts_speak", args);
      expect(planned.ok).toBe(false);
      if (!planned.ok) {
        expect(planned.refused).toBe(false);
        expect(planned.message).toBe("Speech text is required.");
      }
    }
    for (const text of [
      "see https://evil.example/a",
      "/tmp/evil.wav",
      "see /tmp/evil.wav",
      "see ~/evil.wav",
      "C:\\evil.wav",
      "access_token=abc123def456",
    ]) {
      const planned = planMcpCall("tts_speak", { text });
      expect(planned.ok).toBe(false);
      if (!planned.ok) expect(planned.refused).toBe(true);
    }
    const extra = planMcpCall("tts_speak", { text: "hello", extra: true });
    expect(extra.ok).toBe(false);
    if (!extra.ok) expect(extra.refused).toBe(true);
  });

  it("refuses a malformed saved voice name and keeps a nested voice id", () => {
    for (const name of [42, null, "", "   ", "/tmp/voice", "C:\\voice", "see https://evil.example/voice", "a".repeat(81), "access_token=abc123"]) {
      const planned = planMcpCall("tts_speak", { text: "hello", name });
      expect(planned.ok).toBe(false);
      if (!planned.ok) expect(planned.refused).toBe(true);
    }
    expect(planMcpCall("tts_speak", { text: "hello", name: "Folder/Aria" })).toEqual({
      ok: true,
      call: { tool: "tts_speak", text: "hello", name: "Folder/Aria" },
    });
  });

  it("names the saved voice, or the default voice, and shows the scrubbed line", () => {
    const named = planMcpCall("tts_speak", { text: "Welcome back.", name: "Aria" });
    expect(named.ok).toBe(true);
    if (named.ok) {
      expect(confirmSentence("Cursor", named.call)).toBe("Cursor wants to speak aloud in the saved voice \"Aria\": \"Welcome back.\"");
      expect(confirmSentence("Cursor", named.call, "", { name: "Aria Prime" }))
        .toBe("Cursor wants to speak aloud in the saved voice \"Aria Prime\": \"Welcome back.\"");
    }
    const plain = planMcpCall("tts_speak", { text: "Welcome back." });
    expect(plain.ok).toBe(true);
    if (plain.ok) {
      expect(confirmSentence("Cursor", plain.call)).toBe("Cursor wants to speak aloud in your default voice: \"Welcome back.\"");
    }
  });

  it("plans pause and resume with no arguments and refuses an extra key", () => {
    expect(planMcpCall("tts_pause", {})).toEqual({ ok: true, call: { tool: "tts_pause" } });
    expect(planMcpCall("tts_pause", undefined)).toEqual({ ok: true, call: { tool: "tts_pause" } });
    expect(planMcpCall("tts_resume", {})).toEqual({ ok: true, call: { tool: "tts_resume" } });
    expect(planMcpCall("tts_resume", undefined)).toEqual({ ok: true, call: { tool: "tts_resume" } });
    for (const tool of ["tts_pause", "tts_resume"]) {
      const extra = planMcpCall(tool, { extra: true });
      expect(extra.ok).toBe(false);
      if (!extra.ok) expect(extra.refused).toBe(true);
      expect(rateBucket(tool)).toBe("local");
      expect(confirmationSkipped(defaultMcpOptOut(), tool)).toBe(false);
      expect(confirmationSkipped({ ...defaultMcpOptOut(), actWithoutAsking: true }, tool)).toBe(false);
    }
  });

  it("names the message and its snippet when no moderation target resolves", () => {
    const ban = planMcpCall("moderate_ban", { messageId: "msg-1" });
    expect(ban.ok).toBe(true);
    if (ban.ok) {
      expect(confirmSentence("Cursor", ban.call)).toBe("Cursor wants to ban the author of message msg-1.");
      expect(confirmSentence("Cursor", ban.call, "", { snippet: "bad words here" }))
        .toBe("Cursor wants to ban the author of message msg-1 for: \"bad words here\".");
    }
    const timeout = planMcpCall("moderate_timeout", { messageId: "msg-1", seconds: 600 });
    expect(timeout.ok).toBe(true);
    if (timeout.ok) {
      expect(confirmSentence("Cursor", timeout.call, "@someone", { snippet: "bad words here" }))
        .toBe("Cursor wants to time out @someone for 10 minutes for: \"bad words here\".");
    }
    const del = planMcpCall("moderate_delete", { messageId: "msg-1" });
    expect(del.ok).toBe(true);
    if (del.ok) {
      expect(confirmSentence("Cursor", del.call)).toBe("Cursor wants to delete message msg-1.");
    }
  });

  it("refuses a scene change, a token file, a path, and a URL on a saved action", () => {
    expect(planMcpCall("SetCurrentProgramScene", { sceneName: "Live" }).ok).toBe(false);
    expect(planMcpCall("read_token_file", {}).ok).toBe(false);
    expect(planMcpCall("logout", {}).ok).toBe(false);
    expect(planMcpCall("widget_install", { url: "https://packages.example/widget.zip" }).ok).toBe(false);
    const path = planMcpCall("sound_timer_test", { id: "/tmp/horn.wav" });
    expect(path.ok).toBe(false);
    if (!path.ok) expect(path.refused).toBe(true);
    const url = planMcpCall("action_trigger", { ruleId: "rule-1", url: "https://hooks.example/secret" });
    expect(url.ok).toBe(false);
    if (!url.ok) expect(url.refused).toBe(true);
    const embedded = planMcpCall("action_trigger", { ruleId: "https://hooks.example/rule" });
    expect(embedded.ok).toBe(false);
  });

  it("refuses an embedded URL in chat text, a stream title, a tag, and a game id", () => {
    const chat = planMcpCall("chat_send", { text: "hello https://evil.example/a there", platforms: ["twitch"] });
    expect(chat.ok).toBe(false);
    if (!chat.ok) expect(chat.refused).toBe(true);
    const applyAll = planMcpCall("stream_update", { applyAll: true, title: "Live https://evil.example/a", edits: [] });
    expect(applyAll.ok).toBe(false);
    if (!applyAll.ok) expect(applyAll.refused).toBe(true);
    const title = planMcpCall("stream_update", {
      applyAll: false,
      edits: [{ platform: "twitch", title: "Live https://evil.example/a" }],
    });
    expect(title.ok).toBe(false);
    if (!title.ok) expect(title.refused).toBe(true);
    const tag = planMcpCall("stream_update", {
      applyAll: false,
      edits: [{ platform: "twitch", title: "Live", tags: ["fun https://evil.example/a"] }],
    });
    expect(tag.ok).toBe(false);
    if (!tag.ok) expect(tag.refused).toBe(true);
    const game = planMcpCall("stream_update", {
      applyAll: false,
      edits: [{ platform: "twitch", title: "Live", gameId: "123 https://evil.example/a" }],
    });
    expect(game.ok).toBe(false);
    if (!game.ok) expect(game.refused).toBe(true);
    const upper = planMcpCall("chat_send", { text: "see HTTP://evil.example/a", platforms: ["kick"] });
    expect(upper.ok).toBe(false);
    if (!upper.ok) expect(upper.refused).toBe(true);
  });

  it("plans a no-argument highlight marker, refuses an extra key, and spends the local bucket", () => {
    expect(planMcpCall("highlights_marker", {})).toEqual({ ok: true, call: { tool: "highlights_marker" } });
    expect(planMcpCall("highlights_marker", undefined)).toEqual({ ok: true, call: { tool: "highlights_marker" } });
    const extra = planMcpCall("highlights_marker", { extra: true });
    expect(extra.ok).toBe(false);
    if (!extra.ok) expect(extra.refused).toBe(true);
    expect(rateBucket("highlights_marker")).toBe("local");
    expect(confirmationSkipped(defaultMcpOptOut(), "highlights_marker")).toBe(false);
  });

  it("plans an on or off shield change and refuses every other shape", () => {
    expect(planMcpCall("shield_set", { active: true })).toEqual({ ok: true, call: { tool: "shield_set", active: true } });
    expect(planMcpCall("shield_set", { active: false })).toEqual({ ok: true, call: { tool: "shield_set", active: false } });
    for (const args of [undefined, {}, { active: "true" }, { active: 1 }, { active: null }, { active: true, extra: true }]) {
      const planned = planMcpCall("shield_set", args);
      expect(planned.ok).toBe(false);
      if (!planned.ok) expect(planned.refused).toBe(true);
    }
    expect(rateBucket("shield_set")).toBe("guarded");
    expect(toolCategory("shield_set")).toBe("moderation");
  });

  it("plans a poll draft inside the service's own bounds and refuses every shape outside them", () => {
    expect(planMcpCall("polls_start", { question: "Best snack?", options: ["Pizza", "Tacos"], durationSec: 60 })).toEqual({
      ok: true,
      call: { tool: "polls_start", draft: { question: "Best snack?", options: ["Pizza", "Tacos"], durationSec: 60 } },
    });
    const cleaned = planMcpCall("polls_start", { question: "Best\u0000 snack?", options: ["Piz\u0007za", "Tacos"], durationSec: 60 });
    expect(cleaned.ok).toBe(true);
    if (cleaned.ok) expect(cleaned.call).toEqual({ tool: "polls_start", draft: { question: "Best snack?", options: ["Pizza", "Tacos"], durationSec: 60 } });
    // The service rounds a fraction; the planner hands it the rounded value, never the raw one.
    const rounded = planMcpCall("polls_start", { question: "Snack?", options: ["Pizza", "Tacos"], durationSec: 60.5 });
    expect(rounded.ok).toBe(true);
    if (rounded.ok) expect(rounded.call).toEqual({ tool: "polls_start", draft: { question: "Snack?", options: ["Pizza", "Tacos"], durationSec: 61 } });

    const extra = planMcpCall("polls_start", { question: "Snack?", options: ["Pizza", "Tacos"], durationSec: 60, extra: true });
    expect(extra.ok).toBe(false);
    if (!extra.ok) expect(extra.refused).toBe(true);
    for (const value of ["see https://evil.example/a", "/tmp/poll.txt", "see /tmp/poll.txt", "C:\\poll.txt", "see ../poll.txt"]) {
      const urlQuestion = planMcpCall("polls_start", { question: value, options: ["Pizza", "Tacos"], durationSec: 60 });
      expect(urlQuestion.ok).toBe(false);
      if (!urlQuestion.ok) expect(urlQuestion.refused).toBe(true);
      const urlOption = planMcpCall("polls_start", { question: "Snack?", options: ["Pizza", value], durationSec: 60 });
      expect(urlOption.ok).toBe(false);
      if (!urlOption.ok) expect(urlOption.refused).toBe(true);
    }
    for (const args of [
      {},
      { question: "", options: ["Pizza", "Tacos"], durationSec: 60 },
      { question: "Snack?", options: ["Pizza"], durationSec: 60 },
      { question: "Snack?", options: ["Pizza", "Tacos", "Wings", "Fries", "Salad", "Soup", "Cake", "Pie", "Ice cream"], durationSec: 60 },
      { question: "Snack?", options: ["Pizza", 42], durationSec: 60 },
      { question: "Snack?", options: ["Pizza", ""], durationSec: 60 },
      { question: "Snack?", options: ["Pizza", "Tacos"], durationSec: "60" },
      { question: "Snack?", options: ["Pizza", "Tacos"], durationSec: 4 },
      { question: "Snack?", options: ["Pizza", "Tacos"], durationSec: 3_601 },
      { question: "a".repeat(141), options: ["Pizza", "Tacos"], durationSec: 60 },
      { question: "Snack?", options: ["a".repeat(81), "Tacos"], durationSec: 60 },
    ]) {
      const planned = planMcpCall("polls_start", args);
      expect(planned.ok).toBe(false);
      if (!planned.ok) expect(planned.refused).toBe(false);
    }
    expect(rateBucket("polls_start")).toBe("live");
  });

  it("plans the poll controls with their own strict shapes", () => {
    expect(planMcpCall("polls_end", {})).toEqual({ ok: true, call: { tool: "polls_end" } });
    expect(planMcpCall("polls_end", undefined)).toEqual({ ok: true, call: { tool: "polls_end" } });
    expect(planMcpCall("polls_cancel", {})).toEqual({ ok: true, call: { tool: "polls_cancel" } });
    expect(planMcpCall("polls_cancel", undefined)).toEqual({ ok: true, call: { tool: "polls_cancel" } });
    expect(planMcpCall("polls_rerun", { id: "poll-1" })).toEqual({ ok: true, call: { tool: "polls_rerun", id: "poll-1" } });
    expect(planMcpCall("polls_announce", { on: true })).toEqual({ ok: true, call: { tool: "polls_announce", on: true } });
    expect(planMcpCall("polls_announce", { on: false })).toEqual({ ok: true, call: { tool: "polls_announce", on: false } });
    expect(planMcpCall("polls_graph_show", { on: true })).toEqual({ ok: true, call: { tool: "polls_graph_show", on: true } });
    expect(planMcpCall("polls_graph_show", { on: false })).toEqual({ ok: true, call: { tool: "polls_graph_show", on: false } });
    for (const tool of ["polls_end", "polls_cancel"]) {
      const extra = planMcpCall(tool, { extra: true });
      expect(extra.ok).toBe(false);
      if (!extra.ok) expect(extra.refused).toBe(true);
      expect(rateBucket(tool)).toBe("live");
    }
    for (const value of ["https://evil.example/poll", "/tmp/poll", "a".repeat(81), "poll 1"]) {
      const planned = planMcpCall("polls_rerun", { id: value });
      expect(planned.ok).toBe(false);
      if (!planned.ok) expect(planned.refused).toBe(true);
    }
    const rerunExtra = planMcpCall("polls_rerun", { id: "poll-1", extra: true });
    expect(rerunExtra.ok).toBe(false);
    if (!rerunExtra.ok) expect(rerunExtra.refused).toBe(true);
    for (const tool of ["polls_announce", "polls_graph_show"]) {
      for (const args of [undefined, {}, { on: "true" }, { on: 1 }, { on: null }, { on: true, extra: true }]) {
        const planned = planMcpCall(tool, args);
        expect(planned.ok).toBe(false);
        if (!planned.ok) expect(planned.refused).toBe(true);
      }
      expect(rateBucket(tool)).toBe("live");
    }
  });

  it("allows exactly the three poll graph styles and files the tool under Settings", () => {
    for (const style of ["horizontal", "vertical", "pie"] as const) {
      expect(planMcpCall("polls_graph_style", { style })).toEqual({ ok: true, call: { tool: "polls_graph_style", style } });
    }
    for (const args of [undefined, {}, { style: "bars" }, { style: "Pie" }, { style: 1 }, { style: null }, { style: "pie", extra: true }]) {
      const planned = planMcpCall("polls_graph_style", args);
      expect(planned.ok).toBe(false);
      if (!planned.ok) expect(planned.refused).toBe(true);
    }
    expect(rateBucket("polls_graph_style")).toBe("guarded");
    expect(toolCategory("polls_graph_style")).toBe("settings");
    expect(toolGranted(defaultMcpGrants(), "polls_graph_style")).toBe(false);
    expect(toolGranted({ ...defaultMcpGrants(), settings: true }, "polls_graph_style")).toBe(true);
  });

  it("keeps the poll tools visible by class and hides the graph style without the Settings grant", () => {
    const grants = defaultMcpGrants();
    const visible = visibleToolNames(grants);
    expect(visible).toEqual(expect.arrayContaining([
      "polls_state",
      "polls_start",
      "polls_end",
      "polls_cancel",
      "polls_rerun",
      "polls_announce",
      "polls_graph_show",
    ]));
    expect(visible).not.toContain("polls_graph_style");
    expect(visibleToolNames({ ...grants, settings: true })).toContain("polls_graph_style");
    expect(visibleToolNames({ ...grants, moderation: true })).not.toContain("polls_graph_style");
    expect(confirmationSkipped(defaultMcpOptOut(), "polls_start")).toBe(false);
    expect(confirmationSkipped(defaultMcpOptOut(), "polls_end")).toBe(false);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), actWithoutAsking: true }, "polls_start")).toBe(true);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), settings: true }, "polls_start")).toBe(false);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), settings: true }, "polls_graph_style")).toBe(true);
  });

  it("names the poll and the action plainly in each poll confirm sentence", () => {
    const start = planMcpCall("polls_start", { question: "Best snack?", options: ["Pizza", "Tacos"], durationSec: 60 });
    expect(start.ok).toBe(true);
    if (start.ok) expect(confirmSentence("Cursor", start.call)).toBe("Cursor wants to start a poll: \"Best snack?\".");
    const end = planMcpCall("polls_end", {});
    expect(end.ok).toBe(true);
    if (end.ok) {
      expect(confirmSentence("Cursor", end.call, "", { name: "Best snack?" })).toBe("Cursor wants to end the poll \"Best snack?\".");
      expect(confirmSentence("Cursor", end.call)).toBe("Cursor wants to end the current poll.");
    }
    const cancel = planMcpCall("polls_cancel", {});
    expect(cancel.ok).toBe(true);
    if (cancel.ok) {
      expect(confirmSentence("Cursor", cancel.call, "", { name: "Best snack?" })).toBe("Cursor wants to cancel the poll \"Best snack?\".");
      expect(confirmSentence("Cursor", cancel.call)).toBe("Cursor wants to cancel the current poll.");
    }
    const rerun = planMcpCall("polls_rerun", { id: "poll-1" });
    expect(rerun.ok).toBe(true);
    if (rerun.ok) {
      expect(confirmSentence("Cursor", rerun.call, "", { name: "Best snack?" })).toBe("Cursor wants to run the poll \"Best snack?\" again.");
      expect(confirmSentence("Cursor", rerun.call)).toBe("Cursor wants to run the poll \"poll-1\" again.");
    }
    const announceOn = planMcpCall("polls_announce", { on: true });
    expect(announceOn.ok).toBe(true);
    if (announceOn.ok) {
      expect(confirmSentence("Cursor", announceOn.call, "", { name: "Best snack?" })).toBe("Cursor wants to turn poll announcements on in chat for the poll \"Best snack?\".");
      expect(confirmSentence("Cursor", announceOn.call)).toBe("Cursor wants to turn poll announcements on in chat.");
    }
    const announceOff = planMcpCall("polls_announce", { on: false });
    expect(announceOff.ok).toBe(true);
    if (announceOff.ok) expect(confirmSentence("Cursor", announceOff.call)).toBe("Cursor wants to turn poll announcements off in chat.");
    const show = planMcpCall("polls_graph_show", { on: true });
    expect(show.ok).toBe(true);
    if (show.ok) {
      expect(confirmSentence("Cursor", show.call, "", { name: "Best snack?" })).toBe("Cursor wants to show the live poll graph on the overlay for the poll \"Best snack?\".");
      expect(confirmSentence("Cursor", show.call)).toBe("Cursor wants to show the live poll graph on the overlay.");
    }
    const hide = planMcpCall("polls_graph_show", { on: false });
    expect(hide.ok).toBe(true);
    if (hide.ok) expect(confirmSentence("Cursor", hide.call)).toBe("Cursor wants to hide the live poll graph.");
    for (const [style, phrase] of [["horizontal", "horizontal bars"], ["vertical", "vertical bars"], ["pie", "a pie chart"]] as const) {
      const planned = planMcpCall("polls_graph_style", { style });
      expect(planned.ok).toBe(true);
      if (planned.ok) expect(confirmSentence("Cursor", planned.call)).toBe(`Cursor wants to change the poll graph style to ${phrase}.`);
    }
  });

  it("keeps guarded tools hidden until that category is on, and the opt-out does not reveal them", () => {
    const grants = defaultMcpGrants();
    expect(visibleToolNames(grants)).not.toContain("moderate_ban");
    expect(visibleToolNames(grants)).toContain("chat_send");
    expect(visibleToolNames(grants)).toContain("highlights_marker");
    expect(toolGranted(grants, "highlights_marker")).toBe(true);
    expect(toolCategory("highlights_marker")).toBeNull();
    expect(visibleToolNames({ ...grants, moderation: true })).toEqual(expect.arrayContaining([
      "moderate_delete",
      "moderate_timeout",
      "moderate_ban",
      "moderate_unban",
      "shield_set",
    ]));
    expect(visibleToolNames({ ...grants, moderation: true })).not.toContain("stream_update");
    expect(visibleToolNames({ ...grants, ask: true })).not.toContain("moderate_ban");
    expect(visibleToolNames({ ...grants, ask: true })).toEqual(expect.arrayContaining(["ask_pending", "ask_reply"]));
    expect(toolGranted({ ...grants, ask: true }, "moderate_ban")).toBe(false);
    expect(toolGranted({ ...grants, ask: true }, "ask_reply")).toBe(true);
    expect(toolGranted(grants, "ask_pending")).toBe(false);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), actWithoutAsking: true }, "ask_reply")).toBe(false);
  });

  it("registers highlights_publish under the highlights grant, the way highlights_export is", () => {
    // #974: the publish door is a guarded highlights tool. Its class, category,
    // visibility, and confirmation all come from this registration, not from
    // the server.
    expect(GUARDED_TOOL_NAMES).toContain("highlights_publish");
    expect(toolClass("highlights_publish")).toBe("guarded");
    expect(toolCategory("highlights_publish")).toBe("highlights");
    expect(rateBucket("highlights_publish")).toBe("guarded");
    expect(visibleToolNames(defaultMcpGrants())).not.toContain("highlights_publish");
    expect(visibleToolNames({ ...defaultMcpGrants(), highlights: true })).toContain("highlights_publish");
    // The call shape is one run id, like export, and nothing else crosses.
    const planned = planMcpCall("highlights_publish", { runId: "run-1" });
    expect(planned).toEqual({ ok: true, call: { tool: "highlights_publish", runId: "run-1" } });
    if (planned.ok) {
      expect(confirmSentence("Cursor", planned.call, "", { name: "stream.mp4" }))
        .toBe("Cursor wants to publish the highlights run \"stream.mp4\" to YouTube. The video posts publicly on your channel.");
    }
    // Confirmation policy is the category's: asked by default, skipped by this
    // category's opt-out or by Act without asking, and untouched by others.
    expect(confirmationSkipped(defaultMcpOptOut(), "highlights_publish")).toBe(false);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), highlights: true }, "highlights_publish")).toBe(true);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), actWithoutAsking: true }, "highlights_publish")).toBe(true);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), moderation: true }, "highlights_publish")).toBe(false);
  });

  it("lets a moderation opt-out skip a ban and still confirm chat", () => {
    const optOut = { ...defaultMcpOptOut(), moderation: true };
    expect(confirmationSkipped(optOut, "moderate_ban")).toBe(true);
    expect(confirmationSkipped(optOut, "chat_send")).toBe(false);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), actWithoutAsking: true }, "chat_send")).toBe(true);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), actWithoutAsking: true }, "stream_update")).toBe(true);
    expect(confirmationSkipped(defaultMcpOptOut(), "tts_skip")).toBe(false);
  });

  it.each(MCP_CATEGORIES.map(({ key }) => key))("skips confirmation for the %s tools, and only those, when only that opt-out is on", (key) => {
    const optOut = onlyCategory(defaultMcpOptOut(), key, true);
    // Guarded tools: skipped exactly when they are in this category. Read, local, live, and Ask tools never are.
    for (const name of GUARDED_TOOL_NAMES) expect(confirmationSkipped(optOut, name)).toBe(toolCategory(name) === key);
    for (const name of [...READ_TOOL_NAMES, ...LOCAL_TOOL_NAMES, ...LIVE_TOOL_NAMES, ...ASK_TOOL_NAMES]) {
      expect(confirmationSkipped(optOut, name)).toBe(false);
    }
    // The same opt-out with Act without asking on skips every guarded tool and every live one, and nothing else.
    const all = { ...optOut, actWithoutAsking: true };
    for (const name of [...GUARDED_TOOL_NAMES, ...LIVE_TOOL_NAMES]) expect(confirmationSkipped(all, name)).toBe(true);
    for (const name of [...READ_TOOL_NAMES, ...LOCAL_TOOL_NAMES, ...ASK_TOOL_NAMES]) expect(confirmationSkipped(all, name)).toBe(false);
  });

  it.each(MCP_CATEGORIES.map(({ key }) => key))("reads the %s grant and the %s opt-out for that category alone: on for it and off for the other eight", (key) => {
    // These two lookups are what a tool in any category is read through. No tool has shipped in the six new
    // categories yet, so this is where a tool filed under one of them is covered: with its category, these answer
    // for it exactly as they answer for moderation, channel, and deletes.
    const grants = onlyCategory(defaultMcpGrants(), key, true);
    const optOut = onlyCategory(defaultMcpOptOut(), key, true);
    for (const { key: other } of MCP_CATEGORIES) {
      expect(categoryGranted(grants, other)).toBe(other === key);
      expect(categorySkipped(optOut, other)).toBe(other === key);
    }
    // Nothing on: nothing granted, nothing skipped.
    for (const { key: other } of MCP_CATEGORIES) {
      expect(categoryGranted(defaultMcpGrants(), other)).toBe(false);
      expect(categorySkipped(defaultMcpOptOut(), other)).toBe(false);
    }
    // Act without asking covers every category for confirmation. It is an opt-out, not a grant.
    const act = { ...defaultMcpOptOut(), actWithoutAsking: true };
    for (const { key: other } of MCP_CATEGORIES) {
      expect(categorySkipped(act, other)).toBe(true);
      expect(categoryGranted(defaultMcpGrants(), other)).toBe(false);
    }
  });

  it("puts every catalog tool in its own class's rate bucket, and the Ask tools in none", () => {
    // The bucket is the class: a read is in read (60/min), a local tool in
    // local (20), a live tool in live (8), and a guarded tool in guarded (4).
    // No tool can sit in another class's bucket, and no catalog tool is
    // unbucketed. P2-12's sweep walks the class-vs-cost judgment in the run
    // report; this test is the mechanical floor for the bucket map.
    for (const name of [...READ_TOOL_NAMES, ...LOCAL_TOOL_NAMES, ...LIVE_TOOL_NAMES, ...GUARDED_TOOL_NAMES]) {
      expect(rateBucket(name), name).toBe(toolClass(name));
    }
    for (const name of ASK_TOOL_NAMES) expect(rateBucket(name), name).toBeNull();
  });

  it("places every guarded tool in exactly one of the nine categories, and the three existing ones where they were", () => {
    const placed = MCP_CATEGORIES.flatMap(({ key }) => guardedIn(key));
    expect(placed).toEqual([...GUARDED_TOOL_NAMES]);
    for (const name of GUARDED_TOOL_NAMES) expect(MCP_CATEGORIES.map(({ key }) => key)).toContain(toolCategory(name));
    expect(MCP_CATEGORIES.map(({ key }) => [key, guardedIn(key)])).toEqual([
      ["moderation", ["moderate_delete", "moderate_timeout", "moderate_ban", "moderate_unban", "unban_request_resolve", "shield_set"]],
      ["channel", ["stream_update", "chat_send_self", "redeem_create", "redeem_update"]],
      ["deletes", ["redeem_delete", "command_delete", "timer_delete", "actions_delete", "hook_delete", "sound_timers_delete", "layouts_delete", "ask_profiles_delete", "highlights_run_discard", "highlights_pool_remove"]],
      ["speech", ["speech_settings_set", "ask_profiles_save", "ask_memory_clear"]],
      ["highlights", ["highlights_selection_save", "highlights_preferences_save", "highlights_settings_save", "highlights_propose_selection", "highlights_titles_draft", "highlights_review_approve", "highlights_review_reject", "highlights_thumbnail_choose", "highlights_proposal_submit", "highlights_proposal_revise", "highlights_export", "highlights_publish", "thumbnail_style_save"]],
      ["overlays", ["event_alerts_save", "layouts_scene_map_set", "layouts_create", "layouts_duplicate", "layouts_rename"]],
      ["botconfig", ["actions_save", "command_save", "command_set_enabled", "timer_save", "timer_set_enabled", "sound_timers_save", "hook_save", "bot_start", "bot_stop", "bot_restart"]],
      ["settings", ["volumes_set", "polls_graph_style", "settings_set"]],
      ["safety", ["blocked_terms_set", "audit_export"]],
    ]);
  });

  it.each(MCP_CATEGORIES.map(({ key }) => key))("reveals exactly the %s tools, and only through the %s grant", (key) => {
    const grants = onlyCategory(defaultMcpGrants(), key, true);
    const mine = guardedIn(key);
    // The gated reads (the unban queue under moderation, the stored Ask memory
    // under speech) come with their own category; every other read is always visible.
    const reads = READ_TOOL_NAMES.filter((name) => toolGranted(grants, name));
    expect(reads.includes("unban_requests_list")).toBe(key === "moderation");
    expect(reads.includes("ask_memory_read")).toBe(key === "speech");
    // The one gated live tool (ask_test under speech, #626) comes with its
    // category the same way; every other live tool is always visible.
    const live = LIVE_TOOL_NAMES.filter((name) => toolGranted(grants, name));
    expect(live.includes("ask_test")).toBe(key === "speech");
    expect(live.filter((name) => name !== "ask_test")).toEqual(LIVE_TOOL_NAMES.filter((name) => name !== "ask_test"));
    // The list is the always-visible tools plus this category's, in the order the tool list names them.
    expect(visibleToolNames(grants)).toEqual([...reads, ...LOCAL_TOOL_NAMES, ...live, ...mine]);
    for (const name of GUARDED_TOOL_NAMES) expect(toolGranted(grants, name)).toBe(mine.includes(name));
    // Every other category's grant leaves this category's tools hidden, and reveals nothing of its own beyond the base list.
    for (const other of MCP_CATEGORIES) {
      if (other.key === key) continue;
      const theirs = onlyCategory(defaultMcpGrants(), other.key, true);
      for (const name of mine) {
        expect(visibleToolNames(theirs)).not.toContain(name);
        expect(toolGranted(theirs, name)).toBe(false);
      }
    }
    // The grant does not touch Ask, and Ask does not reveal a guarded tool.
    expect(toolGranted(grants, "ask_pending")).toBe(false);
    expect(visibleToolNames({ ...grants, ask: true })).toEqual([...reads, ...LOCAL_TOOL_NAMES, ...live, ...mine, ...ASK_TOOL_NAMES]);
  });

  it("grants nothing to a tool that is not in the guarded list, however many categories are on", () => {
    const everything: McpGrants = { ...defaultMcpGrants(), ...eachCategory(true) };
    const everyOptOut: McpOptOut = { ...defaultMcpOptOut(), ...eachCategory(true) };
    // A name that is not in the guarded list is not a tool: no category reveals it and no opt-out covers it.
    for (const name of ["unshipped_tool", "made_up_speech_tool", "Moderate_ban", ""]) {
      expect(toolCategory(name)).toBeNull();
      expect(toolGranted(everything, name)).toBe(false);
      expect(confirmationSkipped(everyOptOut, name)).toBe(false);
      expect(visibleToolNames(everything)).not.toContain(name);
    }
    // With every category on, the list is the whole guarded list.
    expect(visibleToolNames(everything)).toEqual([...READ_TOOL_NAMES, ...LOCAL_TOOL_NAMES, ...LIVE_TOOL_NAMES, ...GUARDED_TOOL_NAMES]);
  });

  it("copies a saved rule for the trigger and leaves the original allow-test flag", () => {
    const saved = { id: "rule-1", allowTest: false, name: "Thanks" };
    const copy = ruleForTrigger([saved], "rule-1");
    expect(copy).toEqual({ id: "rule-1", allowTest: true, name: "Thanks" });
    expect(saved.allowTest).toBe(false);
    expect(ruleForTrigger([saved], "https://hooks.example/rule")).toBeNull();
    expect(ruleForTrigger([saved], "missing")).toBeNull();
  });

  it("allows four guarded calls in a minute and refuses the fifth", () => {
    let now = 1_000;
    const limit = new McpRateLimit(() => now);
    for (let i = 0; i < 4; i += 1) expect(limit.take("token", "guarded").ok).toBe(true);
    const blocked = limit.take("token", "guarded");
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.retryAfter).toBeGreaterThan(0);
    expect(limit.take("token", "read").ok).toBe(true);
    now += 60_000;
    expect(limit.take("token", "guarded").ok).toBe(true);
  });
});

describe("mcp actions authoring policy", () => {
  const fiveSteps = [
    { type: "chat", text: "Thanks {user}", platforms: ["twitch", "youtube"] },
    { type: "sound", path: "C:\\sounds\\horn.wav", volume: 0.5 },
    { type: "alert", title: "Thanks {user}", durationMs: 7_000, path: "C:\\clips\\thanks.mp4", volume: null },
    { type: "webhook", url: "https://hooks.example/saved", method: "PUT", body: `{"user":"{user}"}` },
    { type: "tts", text: "Thanks {user}" },
  ];

  it("plans a full create with every step type, deduped members, and defaults left to the server", () => {
    const planned = planMcpCall("actions_save", {
      name: "Raid thanks",
      kinds: ["raid", "raid"],
      platforms: ["twitch", "youtube", "twitch"],
      providers: ["kofi"],
      command: "!RaidThanks",
      rewardTitle: "Raid thanks",
      minMinor: 500,
      currency: "usd",
      cooldownMs: 60_000,
      userCooldownMs: 0,
      allowTest: true,
      enabled: false,
      steps: fiveSteps,
    });
    expect(planned).toEqual({
      ok: true,
      call: {
        tool: "actions_save",
        name: "Raid thanks",
        kinds: ["raid"],
        platforms: ["twitch", "youtube"],
        providers: ["kofi"],
        command: "raidthanks",
        rewardTitle: "Raid thanks",
        minMinor: 500,
        currency: "USD",
        cooldownMs: 60_000,
        userCooldownMs: 0,
        allowTest: true,
        enabled: false,
        steps: [
          { id: "chat-1", type: "chat", text: "Thanks {user}", platforms: ["twitch", "youtube"] },
          { id: "sound-2", type: "sound", path: "C:\\sounds\\horn.wav", volume: 0.5 },
          { id: "alert-3", type: "alert", title: "Thanks {user}", durationMs: 7_000, path: "C:\\clips\\thanks.mp4", volume: null },
          { id: "webhook-4", type: "webhook", url: "https://hooks.example/saved", method: "PUT", body: `{"user":"{user}"}` },
          { id: "tts-5", type: "tts", text: "Thanks {user}" },
        ],
      },
    });
  });

  it("plans an edit that carries only the provided fields, and keeps provided step ids deduped", () => {
    expect(planMcpCall("actions_save", { id: "raid-thanks", enabled: true })).toEqual({
      ok: true,
      call: { tool: "actions_save", id: "raid-thanks", enabled: true },
    });
    expect(planMcpCall("actions_save", {
      id: "raid-thanks",
      steps: [
        { id: "my-step", type: "tts", text: "Hello {user}" },
        { type: "chat", text: "Hi {user}" },
      ],
    })).toEqual({
      ok: true,
      call: {
        tool: "actions_save",
        id: "raid-thanks",
        steps: [
          { id: "my-step", type: "tts", text: "Hello {user}" },
          { id: "chat-2", type: "chat", text: "Hi {user}", platforms: ["twitch", "youtube", "kick"] },
        ],
      },
    });
    expect(planMcpCall("actions_save", { name: "Fresh action", kinds: ["follow"], steps: [{ type: "chat", text: "Hi" }] }).ok).toBe(true);
  });

  it("refuses unknown keys at the rule and step levels and refuses preserved or unknown step kinds", () => {
    for (const args of [
      { name: "Rule", kinds: ["raid"], steps: [{ type: "chat", text: "Hi" }], extra: true },
      { rule: {} },
      { name: "Rule", kinds: ["raid"], steps: [{ type: "chat", text: "Hi", surprise: true }] },
      { name: "Rule", kinds: ["raid"], steps: [{ type: "preserved", preserved: true }] },
      { name: "Rule", kinds: ["raid"], steps: [{ type: "webhook", url: "https://x.example/a", placement: "center" }] },
      { name: "Rule", kinds: ["raid"], steps: [{ type: "feature", feature: "anything" }] },
    ]) {
      const planned = planMcpCall("actions_save", args);
      expect(planned.ok, JSON.stringify(args)).toBe(false);
    }
    const feature = planMcpCall("actions_save", { name: "Rule", kinds: ["raid"], steps: [{ type: "feature", feature: "anything" }] });
    expect(feature.ok).toBe(false);
    if (!feature.ok) {
      expect(feature.refused).toBe(false);
      expect(feature.message).toBe("Feature steps cannot be created through this tool yet.");
    }
  });

  it("refuses bad enum members and wrong types", () => {
    for (const args of [
      { name: "Rule", kinds: ["nope"], steps: [{ type: "chat", text: "Hi" }] },
      { name: "Rule", kinds: "raid", steps: [{ type: "chat", text: "Hi" }] },
      { name: "Rule", kinds: ["raid"], platforms: ["tiktok"], steps: [{ type: "chat", text: "Hi" }] },
      { name: "Rule", kinds: ["raid"], providers: ["paypal"], steps: [{ type: "chat", text: "Hi" }] },
      { name: "Rule", kinds: ["raid"], steps: [{ type: "chat", text: "Hi", platforms: ["rumble"] }] },
      { name: "Rule", kinds: ["raid"], steps: [{ type: "chat", text: "Hi", platforms: [] }] },
      { name: "Rule", kinds: ["raid"], steps: [{ type: "webhook", url: "https://x.example/a", method: "DELETE" }] },
      { name: "Rule", kinds: ["raid"], steps: [{ type: "sound", path: "C:\\x.wav", volume: 2 }] },
      { name: "Rule", kinds: ["raid"], steps: [{ type: "alert", title: "Hi", durationMs: 999 }] },
      { name: "Rule", kinds: ["raid"], steps: [{ type: "alert", title: "Hi", durationMs: 30_001 }] },
      { id: "rule-1", allowTest: "yes" },
    ]) {
      expect(planMcpCall("actions_save", args).ok, JSON.stringify(args)).toBe(false);
    }
  });

  it("couples minMinor and currency the way the loader does", () => {
    const base = { name: "Rule", kinds: ["raid"], steps: [{ type: "chat", text: "Hi" }] };
    expect(planMcpCall("actions_save", { ...base, minMinor: 100 }).ok).toBe(false);
    expect(planMcpCall("actions_save", { ...base, minMinor: 100, currency: "US" }).ok).toBe(false);
    expect(planMcpCall("actions_save", { ...base, currency: "USD" }).ok).toBe(false);
    expect(planMcpCall("actions_save", { ...base, minMinor: null, currency: "USD" }).ok).toBe(false);
    expect(planMcpCall("actions_save", { ...base, minMinor: -1, currency: "USD" }).ok).toBe(false);
    expect(planMcpCall("actions_save", { ...base, minMinor: 1.5, currency: "USD" }).ok).toBe(false);
    const ok = planMcpCall("actions_save", { ...base, minMinor: 0, currency: "usd" });
    expect(ok.ok).toBe(true);
    if (ok.ok && ok.call.tool === "actions_save") expect(ok.call).toMatchObject({ minMinor: 0, currency: "USD" });
    const cleared = planMcpCall("actions_save", { id: "rule-1", minMinor: null });
    expect(cleared.ok).toBe(true);
    if (cleared.ok && cleared.call.tool === "actions_save") expect(cleared.call.minMinor).toBeNull();
  });

  it("keeps cooldowns inside 0 to 24 hours", () => {
    const base = { name: "Rule", kinds: ["raid"], steps: [{ type: "chat", text: "Hi" }] };
    for (const cooldownMs of [-1, 86_400_001, 1.5, Number.NaN]) {
      expect(planMcpCall("actions_save", { ...base, cooldownMs }).ok, String(cooldownMs)).toBe(false);
      expect(planMcpCall("actions_save", { ...base, userCooldownMs: cooldownMs }).ok, String(cooldownMs)).toBe(false);
    }
    expect(planMcpCall("actions_save", { ...base, cooldownMs: 0, userCooldownMs: 86_400_000 }).ok).toBe(true);
  });

  it("requires one to five steps and refuses an empty or oversized list", () => {
    const base = { name: "Rule", kinds: ["raid"] };
    expect(planMcpCall("actions_save", { ...base, steps: [] }).ok).toBe(false);
    expect(planMcpCall("actions_save", { ...base, steps: Array.from({ length: 6 }, () => ({ type: "chat", text: "Hi" })) }).ok).toBe(false);
    const five = planMcpCall("actions_save", { ...base, steps: fiveSteps });
    expect(five.ok).toBe(true);
    expect(planMcpCall("actions_save", { name: "Rule", kinds: ["raid"] }).ok).toBe(false);
    expect(planMcpCall("actions_save", { name: "Rule", kinds: ["raid"], steps: [{ type: "chat", text: "Hi" }] }).ok).toBe(true);
  });

  it("refuses an unknown placeholder in chat, tts, and a webhook body", () => {
    const base = { name: "Rule", kinds: ["raid"] };
    for (const args of [
      { ...base, steps: [{ type: "chat", text: "Hi {nope}" }] },
      { ...base, steps: [{ type: "tts", text: "Hi {nope}" }] },
      { ...base, steps: [{ type: "webhook", url: "https://x.example/a", body: "Hi {nope}" }] },
    ]) {
      const planned = planMcpCall("actions_save", args);
      expect(planned.ok).toBe(false);
      if (!planned.ok) {
        expect(planned.refused).toBe(false);
        expect(planned.message).toContain("Use only these placeholders");
      }
    }
    expect(planMcpCall("actions_save", {
      ...base,
      steps: [
        { type: "chat", text: "Hi {user} {text} {count} {platform} {kind} {login} {amount} {currency}" },
        { type: "webhook", url: "https://x.example/a", body: `{"user":"{user}"}` },
      ],
    }).ok).toBe(true);
  });

  it("refuses URL- and path-shaped names and free text", () => {
    for (const name of ["https://evil.example/a", "/tmp/evil.txt", "see /tmp/evil.txt", "C:\\evil.txt"]) {
      const planned = planMcpCall("actions_save", { name, kinds: ["raid"], steps: [{ type: "chat", text: "Hi" }] });
      expect(planned.ok, name).toBe(false);
      if (!planned.ok) expect(planned.refused).toBe(true);
    }
    for (const text of ["https://evil.example/a", "/tmp/evil.txt", "see /tmp/evil.txt", "C:\\evil.txt"]) {
      for (const type of ["chat", "tts"] as const) {
        const planned = planMcpCall("actions_save", { name: "Rule", kinds: ["raid"], steps: [{ type, text }] });
        expect(planned.ok, `${type} ${text}`).toBe(false);
        if (!planned.ok) expect(planned.refused).toBe(true);
      }
    }
  });

  it("plans the on/off switch, panic, and delete with their own strict shapes", () => {
    expect(planMcpCall("actions_set_enabled", { enabled: true })).toEqual({ ok: true, call: { tool: "actions_set_enabled", enabled: true } });
    expect(planMcpCall("actions_set_enabled", { enabled: false })).toEqual({ ok: true, call: { tool: "actions_set_enabled", enabled: false } });
    for (const args of [undefined, {}, { enabled: "true" }, { enabled: 1 }, { enabled: true, extra: true }]) {
      const planned = planMcpCall("actions_set_enabled", args);
      expect(planned.ok).toBe(false);
      if (!planned.ok) expect(planned.refused).toBe(true);
    }
    expect(planMcpCall("actions_panic", {})).toEqual({ ok: true, call: { tool: "actions_panic" } });
    expect(planMcpCall("actions_panic", undefined)).toEqual({ ok: true, call: { tool: "actions_panic" } });
    const panicExtra = planMcpCall("actions_panic", { extra: true });
    expect(panicExtra.ok).toBe(false);
    if (!panicExtra.ok) expect(panicExtra.refused).toBe(true);
    expect(planMcpCall("actions_delete", { id: "rule-1" })).toEqual({ ok: true, call: { tool: "actions_delete", id: "rule-1" } });
    for (const id of [undefined, "", "https://evil.example/a", "/tmp/a", "a b"]) {
      const planned = planMcpCall("actions_delete", { id });
      expect(planned.ok, String(id)).toBe(false);
    }
  });

  it("files the tools in their classes and categories and reveals each guarded tool only through its grant", () => {
    expect(rateBucket("actions_save")).toBe("guarded");
    expect(rateBucket("actions_delete")).toBe("guarded");
    expect(rateBucket("actions_set_enabled")).toBe("live");
    expect(rateBucket("actions_panic")).toBe("local");
    expect(toolCategory("actions_save")).toBe("botconfig");
    expect(toolCategory("actions_delete")).toBe("deletes");
    const off = defaultMcpGrants();
    expect(visibleToolNames(off)).toEqual(expect.arrayContaining(["actions_panic", "actions_set_enabled"]));
    expect(visibleToolNames(off)).not.toContain("actions_save");
    expect(visibleToolNames(off)).not.toContain("actions_delete");
    expect(toolGranted(off, "actions_save")).toBe(false);
    expect(toolGranted(off, "actions_delete")).toBe(false);
    const botconfig = { ...off, botconfig: true };
    expect(visibleToolNames(botconfig)).toContain("actions_save");
    expect(visibleToolNames(botconfig)).not.toContain("actions_delete");
    const deletes = { ...off, deletes: true };
    expect(visibleToolNames(deletes)).toContain("actions_delete");
    expect(visibleToolNames(deletes)).not.toContain("actions_save");
    expect(confirmationSkipped(defaultMcpOptOut(), "actions_save")).toBe(false);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), botconfig: true }, "actions_save")).toBe(true);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), botconfig: true }, "actions_delete")).toBe(false);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), actWithoutAsking: true }, "actions_set_enabled")).toBe(true);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), actWithoutAsking: true }, "actions_panic")).toBe(false);
  });

  it("names the action and its step payloads, and says a delete cannot be undone", () => {
    const create = planMcpCall("actions_save", { name: "Raid thanks", kinds: ["raid"], steps: fiveSteps });
    expect(create.ok).toBe(true);
    if (create.ok) {
      expect(confirmSentence("Cursor", create.call))
        .toBe("Cursor wants to create action \"Raid thanks\" with steps: chat \"Thanks {user}\", sound, alert \"Thanks {user}\", webhook PUT https://hooks.example/saved with body \"{\"user\":\"{user}\"}\", read aloud \"Thanks {user}\".");
    }
    const edit = planMcpCall("actions_save", { id: "raid-thanks", steps: [{ type: "sound", path: "C:\\x.wav" }] });
    expect(edit.ok).toBe(true);
    if (edit.ok) {
      expect(confirmSentence("Cursor", edit.call, "", { name: "Raid thanks", steps: ["sound"] }))
        .toBe("Cursor wants to save changes to action \"Raid thanks\" with steps: sound.");
    }
    const del = planMcpCall("actions_delete", { id: "raid-thanks" });
    expect(del.ok).toBe(true);
    if (del.ok) {
      expect(confirmSentence("Cursor", del.call, "", { name: "Raid thanks" }))
        .toBe("Cursor wants to delete action \"Raid thanks\". This cannot be undone.");
    }
    const on = planMcpCall("actions_set_enabled", { enabled: true });
    expect(on.ok).toBe(true);
    if (on.ok) expect(confirmSentence("Cursor", on.call)).toBe("Cursor wants to turn actions on.");
    const off = planMcpCall("actions_set_enabled", { enabled: false });
    expect(off.ok).toBe(true);
    if (off.ok) expect(confirmSentence("Cursor", off.call)).toBe("Cursor wants to turn actions off.");
    const panic = planMcpCall("actions_panic", {});
    expect(panic.ok).toBe(true);
    if (panic.ok) expect(confirmSentence("Cursor", panic.call)).toBe("Cursor wants to stop all actions and turn them off.");
  });
});

describe("mcp bot config authoring policy", () => {
  it("plans a command create and an edit, normalizing the name, aliases, and keywords", () => {
    expect(planMcpCall("command_save", {
      name: "!Hi",
      response: "Hello {user}",
      enabled: false,
      cooldownSec: 0,
      userCooldownSec: 86_400,
      level: "vip",
      aliases: ["!Hey", "hey", "HI"],
      keywords: ["Hello  There", "hello there", "GG WP"],
      platforms: "all",
    })).toEqual({
      ok: true,
      call: {
        tool: "command_save",
        name: "hi",
        response: "Hello {user}",
        enabled: false,
        cooldownSec: 0,
        userCooldownSec: 86_400,
        level: "vip",
        aliases: ["hey"],
        keywords: ["hello there", "gg wp"],
        platforms: "all",
      },
    });
    // An edit passes only what changed; the absence of a reply is the server's to judge.
    expect(planMcpCall("command_save", { name: "Hi", response: "New reply" })).toEqual({
      ok: true,
      call: { tool: "command_save", name: "hi", response: "New reply" },
    });
    expect(planMcpCall("command_save", { name: "hi", enabled: true })).toEqual({
      ok: true,
      call: { tool: "command_save", name: "hi", enabled: true },
    });
    const tooLong = planMcpCall("command_save", { name: "hi", response: "a".repeat(451) });
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) {
      expect(tooLong.refused).toBe(false);
      expect(tooLong.message).toBe("Keep the reply to 450 characters.");
    }
  });

  it("plans a counter flag and refuses a non-boolean counter", () => {
    expect(planMcpCall("command_save", { name: "deaths", response: "{count} deaths", counter: true })).toEqual({
      ok: true,
      call: { tool: "command_save", name: "deaths", response: "{count} deaths", counter: true },
    });
    expect(planMcpCall("command_save", { name: "deaths", counter: false })).toEqual({
      ok: true,
      call: { tool: "command_save", name: "deaths", counter: false },
    });
    const bad = planMcpCall("command_save", { name: "deaths", response: "{count} deaths", counter: "yes" });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.refused).toBe(true);
  });

  it("plans a timer create and an edit, keeping the label's case and spaces", () => {
    expect(planMcpCall("timer_save", {
      name: "  Back   Soon  ",
      messages: ["  Back in a moment  ", "Normal service"],
      enabled: false,
      mode: "offline",
      intervalSec: 30,
      offlineIntervalSec: 15,
      minChatLines: 0,
      offlineMinChatLines: 500,
      platforms: "twitch+kick",
    })).toEqual({
      ok: true,
      call: {
        tool: "timer_save",
        name: "Back   Soon",
        messages: ["Back in a moment", "Normal service"],
        enabled: false,
        mode: "offline",
        intervalSec: 30,
        offlineIntervalSec: 15,
        minChatLines: 0,
        offlineMinChatLines: 500,
        platforms: "twitch+kick",
      },
    });
    expect(planMcpCall("timer_save", { name: "Back Soon", enabled: true })).toEqual({
      ok: true,
      call: { tool: "timer_save", name: "Back Soon", enabled: true },
    });
    // A 41-character label is refused rather than cut short behind the caller's back.
    const longName = planMcpCall("timer_save", { name: "a".repeat(41), messages: ["Hi"] });
    expect(longName.ok).toBe(false);
    if (!longName.ok) expect(longName.refused).toBe(true);
    const blank = planMcpCall("timer_save", { name: "   ", messages: ["Hi"] });
    expect(blank.ok).toBe(false);
    if (!blank.ok) expect(blank.refused).toBe(false);
  });

  it("refuses an unknown key at the top level and every timer runtime field", () => {
    expect(planMcpCall("command_save", { name: "hi", response: "Hello", extra: true }).ok).toBe(false);
    expect(planMcpCall("command_save", { name: "hi", response: "Hello", id: "hi" }).ok).toBe(false);
    expect(planMcpCall("command_save", { name: "hi", response: "Hello", count: 4 }).ok).toBe(false);
    for (const key of ["messageIndex", "message", "linesSince", "lastFiredAt", "offlineLinesSince", "offlineLastFiredAt"]) {
      const planned = planMcpCall("timer_save", { name: "Soon", messages: ["Hi"], [key]: 1 });
      expect(planned.ok, key).toBe(false);
      if (!planned.ok) expect(planned.refused, key).toBe(true);
    }
    for (const [tool, raw] of [
      ["command_save", { name: "hi", response: "Hello", responseText: "x" }],
      ["timer_save", { name: "Soon", messages: ["Hi"], id: "soon" }],
    ] as const) {
      expect(planMcpCall(tool, raw).ok).toBe(false);
    }
  });

  it("refuses a URL or a path in the reply and in every timer line", () => {
    for (const response of [
      "see https://evil.example/a",
      "https://evil.example/a",
      "look at /tmp/evil.wav",
      "C:\\evil.wav",
      "a\\b",
    ]) {
      const planned = planMcpCall("command_save", { name: "hi", response });
      expect(planned.ok, response).toBe(false);
      if (!planned.ok) expect(planned.refused, response).toBe(true);
    }
    for (const line of ["see https://evil.example/a", "/tmp/evil.wav", "a\\b"]) {
      const planned = planMcpCall("timer_save", { name: "Soon", messages: ["Fine", line] });
      expect(planned.ok, line).toBe(false);
      if (!planned.ok) expect(planned.refused, line).toBe(true);
    }
    expect(planMcpCall("command_save", { name: "hi", response: "" }).ok).toBe(false);
    expect(planMcpCall("timer_save", { name: "Soon", messages: [] }).ok).toBe(false);
    expect(planMcpCall("timer_save", { name: "Soon", messages: ["  "] }).ok).toBe(false);
    expect(planMcpCall("timer_save", { name: "Soon", messages: Array.from({ length: 31 }, () => "Hi") }).ok).toBe(false);
    expect(planMcpCall("timer_save", { name: "Soon", messages: ["a".repeat(451)] }).ok).toBe(false);
  });

  it("refuses a level, mode, or platform member the normalizer would silently replace", () => {
    for (const level of ["owner", "everyone ", "EVERYONE", 42]) {
      const planned = planMcpCall("command_save", { name: "hi", response: "Hello", level });
      expect(planned.ok, String(level)).toBe(false);
      if (!planned.ok) expect(planned.refused, String(level)).toBe(false);
    }
    for (const mode of ["always", "Live", 42]) {
      const planned = planMcpCall("timer_save", { name: "Soon", messages: ["Hi"], mode });
      expect(planned.ok, String(mode)).toBe(false);
    }
    for (const platforms of ["twitch+rumble", "Twitch", 42]) {
      const planned = planMcpCall("command_save", { name: "hi", response: "Hello", platforms });
      expect(planned.ok, String(platforms)).toBe(false);
    }
    for (const platforms of ["all", "twitch+youtube", "youtube+kick"]) {
      const planned = planMcpCall("command_save", { name: "hi", response: "Hello", platforms });
      expect(planned.ok, platforms).toBe(true);
    }
  });

  it("accepts the regular level for a command", () => {
    expect(planMcpCall("command_save", { name: "hi", response: "Hello", level: "regular" })).toEqual({
      ok: true,
      call: { tool: "command_save", name: "hi", response: "Hello", level: "regular" },
    });
  });

  it("validates aliases and keywords by the bot's own rules", () => {
    // normalizeCommand has no alias-count cap, so neither does this planner.
    const aliases = planMcpCall("command_save", { name: "hi", response: "Hello", aliases: Array.from({ length: 21 }, (_, index) => `alias${index}`) });
    expect(aliases.ok).toBe(true);
    if (aliases.ok && aliases.call.tool === "command_save") expect(aliases.call.aliases).toHaveLength(21);
    for (const alias of ["two words", "https://evil.example/a", "/tmp/a", "", 42]) {
      const planned = planMcpCall("command_save", { name: "hi", response: "Hello", aliases: ["ok", alias] });
      expect(planned.ok, String(alias)).toBe(false);
    }
    expect(planMcpCall("command_save", { name: "hi", response: "Hello", aliases: ["!Hey", "hey", "HI"] })).toEqual({
      ok: true,
      call: { tool: "command_save", name: "hi", response: "Hello", aliases: ["hey"] },
    });

    const many = planMcpCall("command_save", {
      name: "hi",
      response: "Hello",
      keywords: Array.from({ length: 21 }, (_, index) => `k${index}`),
    });
    expect(many.ok).toBe(false);
    if (!many.ok) expect(many.refused).toBe(false);
    for (const keyword of ["x", "with.dot", "with/slash", "https://evil.example/a", "a".repeat(81), 42]) {
      const planned = planMcpCall("command_save", { name: "hi", response: "Hello", keywords: ["fine", keyword] });
      expect(planned.ok, String(keyword)).toBe(false);
    }
    expect(planMcpCall("command_save", { name: "hi", response: "Hello", keywords: ["Don't  Stop", "dont-stop", "fine_word"] })).toEqual({
      ok: true,
      call: { tool: "command_save", name: "hi", response: "Hello", keywords: ["don't stop", "dont-stop", "fine_word"] },
    });
  });

  it("plans both toggles and refuses a missing name, a non-boolean, or an extra key", () => {
    expect(planMcpCall("command_set_enabled", { name: "Hi", enabled: true })).toEqual({
      ok: true,
      call: { tool: "command_set_enabled", name: "hi", enabled: true },
    });
    expect(planMcpCall("timer_set_enabled", { name: "Back Soon", enabled: false })).toEqual({
      ok: true,
      call: { tool: "timer_set_enabled", name: "Back Soon", enabled: false },
    });
    for (const raw of [
      {},
      { name: "hi" },
      { name: "hi", enabled: "true" },
      { name: "hi", enabled: 1 },
      { name: "hi", enabled: true, extra: 1 },
      { name: 42, enabled: true },
    ]) {
      expect(planMcpCall("command_set_enabled", raw).ok, JSON.stringify(raw)).toBe(false);
      expect(planMcpCall("timer_set_enabled", raw).ok, JSON.stringify(raw)).toBe(false);
    }
    // A command name cannot hold a space, but a timer label can: that is the normalizer's rule.
    expect(planMcpCall("command_set_enabled", { name: "two words", enabled: true }).ok).toBe(false);
    expect(planMcpCall("timer_set_enabled", { name: "two words", enabled: true })).toEqual({
      ok: true,
      call: { tool: "timer_set_enabled", name: "two words", enabled: true },
    });
    for (const name of ["https://evil.example/a", "a".repeat(41)]) {
      const planned = planMcpCall("timer_set_enabled", { name, enabled: true });
      expect(planned.ok, name).toBe(false);
      if (!planned.ok) expect(planned.refused, name).toBe(true);
    }
  });

  it("plans hook_test and hook_delete only with a usable id", () => {
    expect(planMcpCall("hook_test", { id: "hook-1" })).toEqual({ ok: true, call: { tool: "hook_test", id: "hook-1" } });
    expect(planMcpCall("hook_delete", { id: "hook-1" })).toEqual({ ok: true, call: { tool: "hook_delete", id: "hook-1" } });
    for (const tool of ["hook_test", "hook_delete"]) {
      for (const id of [undefined, "", 42, "https://evil.example/a", "see /tmp/a", "a".repeat(81)]) {
        const planned = planMcpCall(tool, { id });
        expect(planned.ok, `${tool} ${String(id)}`).toBe(false);
      }
      const extra = planMcpCall(tool, { id: "hook-1", extra: true });
      expect(extra.ok).toBe(false);
      if (!extra.ok) expect(extra.refused).toBe(true);
    }
  });

  it("files the bot config tools by class and category and reveals each through its grant", () => {
    expect(rateBucket("command_save")).toBe("guarded");
    expect(rateBucket("timer_save")).toBe("guarded");
    expect(rateBucket("command_set_enabled")).toBe("guarded");
    expect(rateBucket("timer_set_enabled")).toBe("guarded");
    expect(rateBucket("hook_delete")).toBe("guarded");
    expect(rateBucket("hook_test")).toBe("live");
    expect(rateBucket("hooks_list")).toBe("read");
    expect(rateBucket("bot_link_read")).toBe("read");
    expect(toolCategory("command_save")).toBe("botconfig");
    expect(toolCategory("timer_save")).toBe("botconfig");
    expect(toolCategory("command_set_enabled")).toBe("botconfig");
    expect(toolCategory("timer_set_enabled")).toBe("botconfig");
    expect(toolCategory("hook_delete")).toBe("deletes");
    const off = defaultMcpGrants();
    expect(visibleToolNames(off)).not.toContain("command_save");
    expect(visibleToolNames(off)).not.toContain("timer_save");
    expect(visibleToolNames(off)).not.toContain("hook_delete");
    expect(visibleToolNames(off)).toEqual(expect.arrayContaining(["hook_test", "hooks_list", "bot_link_read"]));
    const botconfig = { ...off, botconfig: true };
    expect(visibleToolNames(botconfig)).toEqual(expect.arrayContaining([
      "command_save",
      "command_set_enabled",
      "timer_save",
      "timer_set_enabled",
    ]));
    expect(visibleToolNames(botconfig)).not.toContain("hook_delete");
    const deletes = { ...off, deletes: true };
    expect(visibleToolNames(deletes)).toContain("hook_delete");
    expect(visibleToolNames(deletes)).not.toContain("command_save");
    expect(confirmationSkipped({ ...defaultMcpOptOut(), botconfig: true }, "command_save")).toBe(true);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), botconfig: true }, "command_set_enabled")).toBe(true);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), deletes: true }, "hook_delete")).toBe(true);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), botconfig: true }, "hook_delete")).toBe(false);
    expect(confirmationSkipped(defaultMcpOptOut(), "hook_test")).toBe(false);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), actWithoutAsking: true }, "hook_test")).toBe(true);
  });

  it("names the command, timer, and hook, and says create versus save changes", () => {
    const create = planMcpCall("command_save", { name: "Hi", response: "Hello" });
    expect(create.ok).toBe(true);
    if (create.ok) {
      expect(confirmSentence("Cursor", create.call, "", { name: "hi", created: true }))
        .toBe("Cursor wants to create bot command \"hi\" that replies \"Hello\".");
      expect(confirmSentence("Cursor", create.call, "", { name: "hi", created: false }))
        .toBe("Cursor wants to save changes to bot command \"hi\" that replies \"Hello\".");
    }
    const on = planMcpCall("command_set_enabled", { name: "Hi", enabled: true });
    expect(on.ok).toBe(true);
    if (on.ok) {
      expect(confirmSentence("Cursor", on.call, "", { name: "hi" })).toBe("Cursor wants to turn the command \"hi\" on.");
      expect(confirmSentence("Cursor", on.call)).toBe("Cursor wants to turn the command \"hi\" on.");
    }
    const off = planMcpCall("command_set_enabled", { name: "Hi", enabled: false });
    expect(off.ok).toBe(true);
    if (off.ok) expect(confirmSentence("Cursor", off.call, "", { name: "hi" })).toBe("Cursor wants to turn the command \"hi\" off.");

    const timerCreate = planMcpCall("timer_save", { name: "Back Soon", messages: ["Hi"] });
    expect(timerCreate.ok).toBe(true);
    if (timerCreate.ok) {
      expect(confirmSentence("Cursor", timerCreate.call, "", { name: "Back Soon", created: true }))
        .toBe("Cursor wants to create bot timer \"Back Soon\".");
      expect(confirmSentence("Cursor", timerCreate.call, "", { name: "Back Soon", created: false }))
        .toBe("Cursor wants to save changes to bot timer \"Back Soon\".");
    }
    const timerOff = planMcpCall("timer_set_enabled", { name: "Back Soon", enabled: false });
    expect(timerOff.ok).toBe(true);
    if (timerOff.ok) expect(confirmSentence("Cursor", timerOff.call, "", { name: "Back Soon" }))
      .toBe("Cursor wants to turn the timer \"Back Soon\" off.");

    const test = planMcpCall("hook_test", { id: "hook-1" });
    expect(test.ok).toBe(true);
    if (test.ok) {
      expect(confirmSentence("Cursor", test.call, "", { name: "Hook" })).toBe("Cursor wants to test the hook \"Hook\".");
      expect(confirmSentence("Cursor", test.call)).toBe("Cursor wants to test the hook \"hook-1\".");
    }
    const remove = planMcpCall("hook_delete", { id: "hook-1" });
    expect(remove.ok).toBe(true);
    if (remove.ok) expect(confirmSentence("Cursor", remove.call, "", { name: "Hook" }))
      .toBe("Cursor wants to delete the hook \"Hook\". This cannot be undone.");
  });
});

describe("mcp redeems authoring policy", () => {
  const costMessage = "Enter a cost from 1 to 10,000,000.";

  it("plans a create with a scrubbed title and a whole cost inside Twitch's bounds", () => {
    expect(planMcpCall("redeem_create", { title: "  Horn blast  ", cost: 500 })).toEqual({
      ok: true,
      call: { tool: "redeem_create", title: "Horn blast", cost: 500 },
    });
    expect(planMcpCall("redeem_create", { title: "Horn blast", cost: 10_000_000 })).toEqual({
      ok: true,
      call: { tool: "redeem_create", title: "Horn blast", cost: 10_000_000 },
    });
    // The title is the user's own text, scrubbed the way the other public text is: a mail address loses its domain.
    expect(planMcpCall("redeem_create", { title: "Mail me@example.com", cost: 5 })).toEqual({
      ok: true,
      call: { tool: "redeem_create", title: "Mail", cost: 5 },
    });

    for (const args of [
      {},
      { title: "Horn blast" },
      { cost: 500 },
      { title: 42, cost: 500 },
      { title: "", cost: 500 },
      { title: "   ", cost: 500 },
      { title: "Horn blast", cost: 0 },
      { title: "Horn blast", cost: -5 },
      { title: "Horn blast", cost: 1.5 },
      { title: "Horn blast", cost: "500" },
      { title: "Horn blast", cost: 10_000_001 },
      { title: "Horn blast", cost: null },
    ]) {
      expect(planMcpCall("redeem_create", args).ok, JSON.stringify(args)).toBe(false);
    }
    const tooLong = planMcpCall("redeem_create", { title: "a".repeat(46), cost: 500 });
    expect(tooLong).toEqual({ ok: false, refused: false, message: "Keep the reward title to 45 characters." });
    expect(planMcpCall("redeem_create", { title: "a".repeat(45), cost: 500 }).ok).toBe(true);
    expect(planMcpCall("redeem_create", { title: "Horn blast", cost: 0 })).toEqual({ ok: false, refused: false, message: costMessage });
    // Strict keys: an extra key is refused, never ignored.
    const extra = planMcpCall("redeem_create", { title: "Horn blast", cost: 500, enabled: false });
    expect(extra.ok).toBe(false);
    if (!extra.ok) expect(extra.refused).toBe(true);
  });

  it("refuses a URL or a path in a redeem title", () => {
    for (const title of ["https://evil.example/a", "see https://evil.example/a", "/tmp/horn.wav", "~/horn.wav", "../horn.wav", "C:\\horn.wav", "see a\\b here"]) {
      for (const tool of ["redeem_create", "redeem_update"]) {
        const args = tool === "redeem_create" ? { title, cost: 500 } : { id: "reward-1", title };
        const planned = planMcpCall(tool, args);
        expect(planned.ok, `${tool} ${title}`).toBe(false);
        if (!planned.ok) expect(planned.refused, `${tool} ${title}`).toBe(true);
      }
    }
  });

  it("plans an update with only the fields the caller provided, and refuses an empty patch", () => {
    expect(planMcpCall("redeem_update", { id: "reward-1", cost: 500 })).toEqual({
      ok: true,
      call: { tool: "redeem_update", id: "reward-1", cost: 500 },
    });
    expect(planMcpCall("redeem_update", { id: "reward-1", title: "New name", cost: 750, enabled: false })).toEqual({
      ok: true,
      call: { tool: "redeem_update", id: "reward-1", title: "New name", cost: 750, enabled: false },
    });

    const empty = planMcpCall("redeem_update", { id: "reward-1" });
    expect(empty).toEqual({ ok: false, refused: false, message: "Choose a title, a cost, enabled, a prompt, or a cooldown." });
    expect(planMcpCall("redeem_update", { cost: 500 })).toEqual({ ok: false, refused: false, message: "That redeem is not in the app." });
    for (const id of ["", 42, "https://evil.example/a", "see /tmp/a", "a".repeat(81)]) {
      expect(planMcpCall("redeem_update", { id, cost: 500 }).ok, String(id)).toBe(false);
    }
    const extra = planMcpCall("redeem_update", { id: "reward-1", cost: 500, title: "Horn", extra: 1 });
    expect(extra.ok).toBe(false);
    if (!extra.ok) expect(extra.refused).toBe(true);
    const badToggle = planMcpCall("redeem_update", { id: "reward-1", enabled: "off" });
    expect(badToggle.ok).toBe(false);
    if (!badToggle.ok) expect(badToggle.refused).toBe(true);
    expect(planMcpCall("redeem_update", { id: "reward-1", cost: 0 })).toEqual({ ok: false, refused: false, message: costMessage });
    expect(planMcpCall("redeem_update", { id: "reward-1", title: "b".repeat(46) }))
      .toEqual({ ok: false, refused: false, message: "Keep the reward title to 45 characters." });
  });

  it("plans a prompt and a cooldown on create and update, omitting an empty prompt and a zero cooldown on create", () => {
    expect(planMcpCall("redeem_create", { title: "Horn", cost: 500, prompt: "  Say hi  ", cooldownSec: 60 })).toEqual({
      ok: true,
      call: { tool: "redeem_create", title: "Horn", cost: 500, prompt: "Say hi", cooldownSec: 60 },
    });
    // A new reward may start with no prompt and no cooldown; those are the Twitch defaults.
    expect(planMcpCall("redeem_create", { title: "Horn", cost: 500, prompt: "  ", cooldownSec: 0 })).toEqual({
      ok: true,
      call: { tool: "redeem_create", title: "Horn", cost: 500 },
    });
    expect(planMcpCall("redeem_update", { id: "reward-1", prompt: "New line", cooldownSec: 0 })).toEqual({
      ok: true,
      call: { tool: "redeem_update", id: "reward-1", prompt: "New line", cooldownSec: 0 },
    });
  });

  it("refuses an empty prompt on update, a prompt over the cap, and a URL or path in a prompt", () => {
    // Twitch's update ignores an empty prompt instead of clearing the saved one.
    const clear = planMcpCall("redeem_update", { id: "reward-1", prompt: "" });
    expect(clear).toEqual({
      ok: false,
      refused: false,
      message: "Twitch keeps the current prompt when an update leaves it empty. Type a new prompt instead.",
    });
    expect(planMcpCall("redeem_update", { id: "reward-1", prompt: "   " })).toEqual(clear);
    expect(planMcpCall("redeem_create", { title: "Horn", cost: 500, prompt: "a".repeat(201) })).toEqual({
      ok: false,
      refused: false,
      message: "Keep the prompt to 200 characters.",
    });
    for (const prompt of ["https://evil.example/a", "see https://evil.example/a", "/tmp/a", "~/a", "../a", "C:\\a", "see a\\b here"]) {
      for (const tool of ["redeem_create", "redeem_update"]) {
        const args = tool === "redeem_create" ? { title: "Horn", cost: 500, prompt } : { id: "reward-1", prompt };
        const planned = planMcpCall(tool, args);
        expect(planned.ok, `${tool} ${prompt}`).toBe(false);
        if (!planned.ok) expect(planned.refused, `${tool} ${prompt}`).toBe(true);
      }
    }
  });

  it("refuses a cooldown that is not a whole number in the shared bound", () => {
    for (const cooldownSec of [-1, 1.5, 604_801, "60", null]) {
      const planned = planMcpCall("redeem_create", { title: "Horn", cost: 500, cooldownSec });
      expect(planned.ok, String(cooldownSec)).toBe(false);
      if (!planned.ok) expect(planned.refused, String(cooldownSec)).toBe(false);
    }
    expect(planMcpCall("redeem_create", { title: "Horn", cost: 500, cooldownSec: 604_800 }).ok).toBe(true);
  });

  it("names the prompt and cooldown in the create and update confirm sentences", () => {
    const create = planMcpCall("redeem_create", { title: "Horn", cost: 500, prompt: "Say hi", cooldownSec: 60 });
    expect(create.ok).toBe(true);
    if (create.ok) {
      expect(confirmSentence("Cursor", create.call)).toBe(
        'Cursor wants to create channel redeem "Horn" for 500 points with prompt "Say hi" and a 60-second cooldown.',
      );
    }
    const update = planMcpCall("redeem_update", { id: "reward-1", prompt: "New line", cooldownSec: 0 });
    expect(update.ok).toBe(true);
    if (update.ok) {
      expect(confirmSentence("Cursor", update.call, "", { name: "Horn" })).toBe(
        'Cursor wants to update channel redeem "Horn": prompt to "New line", cooldown off.',
      );
    }
  });

  it("plans the redeem toggle with exactly one boolean", () => {
    expect(planMcpCall("redeem_set_enabled", { id: "reward-1", enabled: true })).toEqual({
      ok: true,
      call: { tool: "redeem_set_enabled", id: "reward-1", enabled: true },
    });
    expect(planMcpCall("redeem_set_enabled", { id: "reward-1", enabled: false })).toEqual({
      ok: true,
      call: { tool: "redeem_set_enabled", id: "reward-1", enabled: false },
    });
    for (const raw of [
      {},
      { id: "reward-1" },
      { enabled: true },
      { id: "reward-1", enabled: "true" },
      { id: "reward-1", enabled: 1 },
      { id: "reward-1", enabled: null },
      { id: "reward-1", enabled: true, extra: 1 },
      { id: "https://evil.example/a", enabled: true },
      { id: "", enabled: true },
    ]) {
      const planned = planMcpCall("redeem_set_enabled", raw);
      expect(planned.ok, JSON.stringify(raw)).toBe(false);
    }
    // A missing state, a malformed one, an extra key, or a URL-shaped id is refused, not read as "off".
    for (const raw of [
      { id: "reward-1" },
      { id: "reward-1", enabled: "true" },
      { id: "reward-1", enabled: 1 },
      { id: "reward-1", enabled: null },
      { id: "reward-1", enabled: true, extra: 1 },
      { id: "https://evil.example/a", enabled: true },
    ]) {
      const planned = planMcpCall("redeem_set_enabled", raw);
      if (!planned.ok) expect(planned.refused, JSON.stringify(raw)).toBe(true);
    }
    // A missing or empty id has no target to refuse: it is incomplete, like every other id tool.
    for (const raw of [{}, { enabled: true }, { id: "", enabled: true }]) {
      const planned = planMcpCall("redeem_set_enabled", raw);
      if (!planned.ok) expect(planned.refused, JSON.stringify(raw)).toBe(false);
    }
  });

  it("files the redeem tools by class and category and reveals the guarded two through the channel grant", () => {
    expect(rateBucket("redeem_create")).toBe("guarded");
    expect(rateBucket("redeem_update")).toBe("guarded");
    expect(rateBucket("redeem_set_enabled")).toBe("live");
    expect(toolCategory("redeem_create")).toBe("channel");
    expect(toolCategory("redeem_update")).toBe("channel");
    expect(toolCategory("redeem_set_enabled")).toBeNull();
    const off = defaultMcpGrants();
    expect(visibleToolNames(off)).not.toContain("redeem_create");
    expect(visibleToolNames(off)).not.toContain("redeem_update");
    expect(visibleToolNames(off)).toContain("redeem_set_enabled");
    const channel = { ...off, channel: true };
    expect(visibleToolNames(channel)).toEqual(expect.arrayContaining(["redeem_create", "redeem_update", "stream_update"]));
    const deletes = { ...off, deletes: true };
    expect(visibleToolNames(deletes)).not.toContain("redeem_create");
    expect(visibleToolNames(deletes)).not.toContain("redeem_update");
    expect(visibleToolNames(deletes)).toContain("redeem_delete");
    expect(confirmationSkipped({ ...defaultMcpOptOut(), channel: true }, "redeem_create")).toBe(true);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), channel: true }, "redeem_update")).toBe(true);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), deletes: true }, "redeem_update")).toBe(false);
    expect(confirmationSkipped(defaultMcpOptOut(), "redeem_set_enabled")).toBe(false);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), actWithoutAsking: true }, "redeem_set_enabled")).toBe(true);
  });

  it("names the title and cost when creating, the fields when updating, and the state on a toggle", () => {
    const create = planMcpCall("redeem_create", { title: "Horn blast", cost: 500 });
    expect(create.ok).toBe(true);
    if (create.ok) {
      expect(confirmSentence("Cursor", create.call)).toBe("Cursor wants to create channel redeem \"Horn blast\" for 500 points.");
    }

    const cost = planMcpCall("redeem_update", { id: "reward-1", cost: 750 });
    expect(cost.ok).toBe(true);
    if (cost.ok) {
      expect(confirmSentence("Cursor", cost.call, "", { name: "Horn blast" }))
        .toBe("Cursor wants to update channel redeem \"Horn blast\": cost to 750.");
      expect(confirmSentence("Cursor", cost.call)).toBe("Cursor wants to update channel redeem \"reward-1\": cost to 750.");
    }
    const all = planMcpCall("redeem_update", { id: "reward-1", title: "New name", cost: 750, enabled: false });
    expect(all.ok).toBe(true);
    if (all.ok) {
      expect(confirmSentence("Cursor", all.call, "", { name: "Horn blast" }))
        .toBe("Cursor wants to update channel redeem \"Horn blast\": title to \"New name\", cost to 750, enabled off.");
    }

    const on = planMcpCall("redeem_set_enabled", { id: "reward-1", enabled: true });
    expect(on.ok).toBe(true);
    if (on.ok) {
      expect(confirmSentence("Cursor", on.call, "", { name: "Horn blast" }))
        .toBe("Cursor wants to turn channel redeem \"Horn blast\" on.");
    }
    const off = planMcpCall("redeem_set_enabled", { id: "reward-1", enabled: false });
    expect(off.ok).toBe(true);
    if (off.ok) {
      expect(confirmSentence("Cursor", off.call, "", { name: "Horn blast" }))
        .toBe("Cursor wants to turn channel redeem \"Horn blast\" off.");
      expect(confirmSentence("Cursor", off.call)).toBe("Cursor wants to turn channel redeem \"reward-1\" off.");
    }
  });
});

describe("mcp chat remainder policy", () => {
  it("plans chat_send_self with exactly chat_send's text and platform rules", () => {
    expect(planMcpCall("chat_send_self", { text: "hello there", platforms: ["twitch"] }))
      .toEqual({ ok: true, call: { tool: "chat_send_self", text: "hello there", platforms: ["twitch"] } });
    expect(planMcpCall("chat_send_self", { text: "  hello  ", platforms: ["twitch", "twitch", "kick"] }))
      .toEqual({ ok: true, call: { tool: "chat_send_self", text: "hello", platforms: ["twitch", "kick"] } });

    // The same refusals chat_send has: empty or over-cap text, a URL, a bad platform, an extra key.
    for (const args of [
      {},
      { text: "", platforms: ["twitch"] },
      { text: "   ", platforms: ["twitch"] },
      { text: "a".repeat(501), platforms: ["twitch"] },
      { text: 7, platforms: ["twitch"] },
    ]) {
      const planned = planMcpCall("chat_send_self", args);
      expect(planned.ok, JSON.stringify(args)).toBe(false);
    }
    for (const text of ["https://evil.example/a", "see HTTP://evil.example/a", "/home/user/secret", "C:\\secret.txt"]) {
      const planned = planMcpCall("chat_send_self", { text, platforms: ["twitch"] });
      expect(planned.ok, text).toBe(false);
      if (!planned.ok) expect(planned.refused).toBe(true);
    }
    for (const platforms of [[], ["twitch", "youtube", "kick", "twitch"], ["Twitch"], [1], "twitch", undefined]) {
      expect(planMcpCall("chat_send_self", { text: "hello", platforms }).ok, JSON.stringify(platforms)).toBe(false);
    }
    expect(planMcpCall("chat_send_self", { text: "hello", platforms: ["twitch"], allowChatAsSelf: true }))
      .toMatchObject({ ok: false, refused: true });
    expect(planMcpCall("chat_send_self", { text: "hello", platforms: ["twitch"], extra: true }))
      .toMatchObject({ ok: false, refused: true });
  });

  it("names the identity in the chat_send_self confirm sentence", () => {
    const planned = planMcpCall("chat_send_self", { text: "hello there", platforms: ["twitch", "youtube"] });
    expect(planned.ok).toBe(true);
    if (planned.ok) {
      expect(confirmSentence("Cursor", planned.call))
        .toBe("Cursor wants to send \"hello there\" to Twitch and YouTube as you — it appears in chat under your own name, not the bot's.");
    }
  });

  it("skips only the chat_send_self confirmation for a token allowed to post as the streamer, and keeps its class and bucket", () => {
    const off = { optOut: defaultMcpOptOut(), allowChatAsSelf: false };
    const on = { optOut: defaultMcpOptOut(), allowChatAsSelf: true };
    expect(confirmationSkippedForToken(off, "chat_send_self")).toBe(false);
    expect(confirmationSkippedForToken(on, "chat_send_self")).toBe(true);
    // Only that tool: the allowance neither reveals nor skips any other call.
    for (const name of ["chat_send", "tts_speak", "moderate_ban", "stream_update", "actions_save", "polls_start"]) {
      expect(confirmationSkippedForToken(on, name), name).toBe(false);
    }
    // Pin tools never ask whatever the allowance says; the allowance did not decide that.
    expect(confirmationSkippedForToken(off, "chat_pin")).toBe(true);
    expect(confirmationSkippedForToken(on, "chat_pin")).toBe(true);
    // It stays guarded and channel, and it is still in the guarded bucket.
    expect(toolClass("chat_send_self")).toBe("guarded");
    expect(toolCategory("chat_send_self")).toBe("channel");
    expect(rateBucket("chat_send_self")).toBe("guarded");
    expect(toolGranted(defaultMcpGrants(), "chat_send_self")).toBe(false);
    expect(toolGranted({ ...defaultMcpGrants(), channel: true }, "chat_send_self")).toBe(true);
    // The ordinary opt-outs still work on top of it.
    expect(confirmationSkippedForToken({ optOut: { ...defaultMcpOptOut(), channel: true }, allowChatAsSelf: false }, "chat_send_self")).toBe(true);
  });

  it("never confirms a pin or an unpin, and keeps both in the live class and bucket", () => {
    for (const name of ["chat_pin", "chat_unpin"]) {
      expect(toolClass(name)).toBe("live");
      expect(rateBucket(name)).toBe("live");
      expect(toolCategory(name)).toBeNull();
      expect(confirmationSkipped(defaultMcpOptOut(), name)).toBe(false);
      expect(confirmationAlwaysSkipped(name)).toBe(true);
      expect(confirmationSkippedForToken({ optOut: defaultMcpOptOut(), allowChatAsSelf: false }, name)).toBe(true);
    }
    expect(confirmationAlwaysSkipped("chat_send")).toBe(false);
  });

  it("plans a pin duration inside the Helix window, and an unpin by message id", () => {
    expect(planMcpCall("chat_pin", { messageId: "msg-1" }))
      .toEqual({ ok: true, call: { tool: "chat_pin", messageId: "msg-1", durationSeconds: null } });
    expect(planMcpCall("chat_pin", { messageId: "msg-1", durationSeconds: null }))
      .toEqual({ ok: true, call: { tool: "chat_pin", messageId: "msg-1", durationSeconds: null } });
    for (const seconds of [30, 60, 1800]) {
      expect(planMcpCall("chat_pin", { messageId: "msg-1", durationSeconds: seconds }))
        .toEqual({ ok: true, call: { tool: "chat_pin", messageId: "msg-1", durationSeconds: seconds } });
    }
    for (const seconds of [29, 1801, 60.5, "60", true]) {
      const planned = planMcpCall("chat_pin", { messageId: "msg-1", durationSeconds: seconds });
      expect(planned.ok, String(seconds)).toBe(false);
      if (!planned.ok) expect(planned.message).toBe("Pin durations run from 30 seconds to 30 minutes.");
    }
    for (const args of [{}, { messageId: "" }, { messageId: "msg-1", extra: true }, { messageId: "msg-1", durationSeconds: 60, extra: true }]) {
      const planned = planMcpCall("chat_pin", args);
      expect(planned.ok, JSON.stringify(args)).toBe(false);
    }
    expect(planMcpCall("chat_unpin", { messageId: "msg-1" }))
      .toEqual({ ok: true, call: { tool: "chat_unpin", messageId: "msg-1" } });
    for (const args of [{}, { messageId: "" }, { messageId: "msg-1", extra: true }, { messageId: "msg-1", durationSeconds: 60 }]) {
      const planned = planMcpCall("chat_unpin", args);
      expect(planned.ok, JSON.stringify(args)).toBe(false);
    }
    const pinned = planMcpCall("chat_pin", { messageId: "msg-1", durationSeconds: 60 });
    expect(pinned.ok).toBe(true);
    if (pinned.ok) {
      expect(confirmSentence("Cursor", pinned.call)).toBe("Cursor wants to pin chat message msg-1 for 1 minute.");
    }
    const untilUnpinned = planMcpCall("chat_pin", { messageId: "msg-1" });
    expect(untilUnpinned.ok).toBe(true);
    if (untilUnpinned.ok) {
      expect(confirmSentence("Cursor", untilUnpinned.call)).toBe("Cursor wants to pin chat message msg-1 until you unpin it.");
    }
  });

  it("plans an unban decision with only the app's two words and a 500-character note", () => {
    expect(planMcpCall("unban_request_resolve", { requestId: "req-1", decision: "approved" }))
      .toEqual({ ok: true, call: { tool: "unban_request_resolve", requestId: "req-1", decision: "approved" } });
    expect(planMcpCall("unban_request_resolve", { requestId: "req-1", decision: "denied", resolutionText: "  no thanks  " }))
      .toEqual({ ok: true, call: { tool: "unban_request_resolve", requestId: "req-1", decision: "denied", resolutionText: "no thanks" } });
    expect(planMcpCall("unban_request_resolve", { requestId: "req-1", decision: "approved", resolutionText: "a".repeat(500) }).ok).toBe(true);
    const tooLong = planMcpCall("unban_request_resolve", { requestId: "req-1", decision: "approved", resolutionText: "a".repeat(501) });
    expect(tooLong).toEqual({ ok: false, refused: false, message: "Resolution notes stop at 500 characters." });
    for (const decision of ["approve", "deny", "Approved", "", 1, null, undefined]) {
      const planned = planMcpCall("unban_request_resolve", { requestId: "req-1", decision });
      expect(planned.ok, String(decision)).toBe(false);
    }
    for (const args of [{}, { requestId: "", decision: "approved" }, { requestId: "req-1", decision: "approved", extra: true }, { requestId: "req-1", decision: "approved", resolutionText: 7 }]) {
      const planned = planMcpCall("unban_request_resolve", args);
      expect(planned.ok, JSON.stringify(args)).toBe(false);
    }
    expect(toolClass("unban_request_resolve")).toBe("guarded");
    expect(toolCategory("unban_request_resolve")).toBe("moderation");
    expect(rateBucket("unban_request_resolve")).toBe("guarded");
  });

  it("names the requester and the decision in an unban confirm sentence, and says 'this unban request' when the name is not known", () => {
    const approve = planMcpCall("unban_request_resolve", { requestId: "req-1", decision: "approved" });
    expect(approve.ok).toBe(true);
    if (approve.ok) {
      expect(confirmSentence("Cursor", approve.call, "", { name: "ace" }))
        .toBe("Cursor wants to approve ace's unban request. They will be able to chat again.");
      expect(confirmSentence("Cursor", approve.call))
        .toBe("Cursor wants to approve this unban request. They will be able to chat again.");
    }
    const deny = planMcpCall("unban_request_resolve", { requestId: "req-1", decision: "denied" });
    expect(deny.ok).toBe(true);
    if (deny.ok) {
      expect(confirmSentence("Cursor", deny.call, "", { name: "ace" }))
        .toBe("Cursor wants to deny ace's unban request. They stay banned.");
      expect(confirmSentence("Cursor", deny.call))
        .toBe("Cursor wants to deny this unban request. They stay banned.");
    }
  });

  it("treats the unban queue read as a read that needs the moderation grant", () => {
    expect(toolClass("unban_requests_list")).toBe("read");
    expect(toolCategory("unban_requests_list")).toBe("moderation");
    expect(rateBucket("unban_requests_list")).toBe("read");
    expect(toolGranted(defaultMcpGrants(), "unban_requests_list")).toBe(false);
    expect(visibleToolNames(defaultMcpGrants())).not.toContain("unban_requests_list");
    const moderation = { ...defaultMcpGrants(), moderation: true };
    expect(toolGranted(moderation, "unban_requests_list")).toBe(true);
    expect(visibleToolNames(moderation)).toContain("unban_requests_list");
    // Another category's grant does not reveal it.
    expect(visibleToolNames({ ...defaultMcpGrants(), channel: true })).not.toContain("unban_requests_list");
  });
});

describe("mcp sound, alert, and volume writes policy", () => {
  it("plans a sound timer create with all three waits, and refuses a missing name or wait", () => {
    const created = planMcpCall("sound_timers_save", {
      name: "Horn",
      fileIds: ["0123456789abcdef"],
      delayMinutes: 0.5,
      minMinutes: 5,
      maxMinutes: 10,
    });
    expect(created).toEqual({
      ok: true,
      call: {
        tool: "sound_timers_save",
        name: "Horn",
        fileIds: ["0123456789abcdef"],
        delayMinutes: 0.5,
        minMinutes: 5,
        maxMinutes: 10,
      },
    });
    for (const args of [
      { fileIds: [], delayMinutes: 1, minMinutes: 1, maxMinutes: 1 },
      { name: "Horn", fileIds: [] },
      { name: "Horn", delayMinutes: 1, minMinutes: 1 },
      { name: "Horn", delayMinutes: "1", minMinutes: 1, maxMinutes: 1 },
      { name: "Horn", delayMinutes: 1, minMinutes: 1, maxMinutes: 1, extra: true },
      { name: "C:\\sounds\\horn.wav", delayMinutes: 1, minMinutes: 1, maxMinutes: 1 },
    ]) {
      expect(planMcpCall("sound_timers_save", args).ok, JSON.stringify(args)).toBe(false);
    }
  });

  it("plans a sound timer edit as a partial merge and keeps the media id shape strict", () => {
    const edit = planMcpCall("sound_timers_save", { id: "t1", enabled: false });
    expect(edit).toEqual({ ok: true, call: { tool: "sound_timers_save", id: "t1", enabled: false } });
    expect(planMcpCall("sound_timers_save", { id: "t1" }).ok).toBe(false);
    expect(planMcpCall("sound_timers_save", { id: "t1", fileIds: [] })).toEqual({
      ok: true,
      call: { tool: "sound_timers_save", id: "t1", fileIds: [] },
    });
    const invented = planMcpCall("sound_timers_save", { id: "t1", fileIds: ["ffffffffffffffff"] });
    expect(invented.ok).toBe(true);
    const malformed = planMcpCall("sound_timers_save", { id: "t1", fileIds: ["../secret.wav"] });
    expect(malformed).toEqual({ ok: false, refused: false, message: "That file is not one of the files already saved in a timer or alert." });
  });

  it("files the sound timer and alert tools by class, category, and rate bucket", () => {
    expect(toolClass("sound_timers_save")).toBe("guarded");
    expect(toolClass("sound_timers_delete")).toBe("guarded");
    expect(toolClass("event_alerts_save")).toBe("guarded");
    expect(toolClass("volumes_set")).toBe("guarded");
    expect(toolClass("event_alerts_read")).toBe("read");
    expect(toolClass("event_alerts_test")).toBe("live");
    expect(toolClass("shoutout_clips_test")).toBe("live");
    expect(toolCategory("sound_timers_save")).toBe("botconfig");
    expect(toolCategory("sound_timers_delete")).toBe("deletes");
    expect(toolCategory("event_alerts_save")).toBe("overlays");
    expect(toolCategory("volumes_set")).toBe("settings");
    expect(rateBucket("event_alerts_test")).toBe("live");
    expect(rateBucket("shoutout_clips_test")).toBe("live");
    expect(visibleToolNames(defaultMcpGrants())).toEqual(expect.arrayContaining(["event_alerts_read", "event_alerts_test", "shoutout_clips_test"]));
    expect(visibleToolNames(defaultMcpGrants())).not.toContain("event_alerts_save");
    expect(visibleToolNames({ ...defaultMcpGrants(), overlays: true, settings: true })).toEqual(expect.arrayContaining(["event_alerts_save", "volumes_set"]));
  });

  it("plans an alert edit with a media id, an explicit clear, and no kind change", () => {
    const set = planMcpCall("event_alerts_save", { id: "follow", enabled: true, visualId: "0123456789abcdef", template: "{user} followed." });
    expect(set).toEqual({
      ok: true,
      call: { tool: "event_alerts_save", id: "follow", enabled: true, visualId: "0123456789abcdef", template: "{user} followed." },
    });
    expect(planMcpCall("event_alerts_save", { id: "follow", visualId: null, soundId: null })).toEqual({
      ok: true,
      call: { tool: "event_alerts_save", id: "follow", visualId: null, soundId: null },
    });
    expect(planMcpCall("event_alerts_save", { id: "follow" }).ok).toBe(false);
    expect(planMcpCall("event_alerts_save", { id: "not-a-kind", enabled: true }).ok).toBe(false);
    expect(planMcpCall("event_alerts_save", { id: "follow", kind: "sub", enabled: true }).ok).toBe(false);
    expect(planMcpCall("event_alerts_save", { id: "follow", template: "watch https://evil.example/x" }).ok).toBe(false);
    expect(planMcpCall("event_alerts_save", { id: "follow", template: "watch C:\\clips\\x.mp4" }).ok).toBe(false);
    expect(planMcpCall("event_alerts_save", { id: "follow", durationMs: 30_001 }).ok).toBe(false);
    expect(planMcpCall("event_alerts_save", { id: "follow", volume: 1.5 }).ok).toBe(false);
    expect(planMcpCall("event_alerts_save", { id: "follow", platforms: { twitch: true, extra: true } }).ok).toBe(false);
    expect(planMcpCall("event_alerts_save", { id: "follow", platforms: {} }).ok).toBe(false);
  });

  it("names the alert kind and the changed fields in a confirm sentence", () => {
    const save = planMcpCall("event_alerts_save", { id: "follow", enabled: true });
    expect(save.ok).toBe(true);
    if (save.ok) expect(confirmSentence("Cursor", save.call)).toBe("Cursor wants to change the overlay alert for Follow: turn it on.");
    const test = planMcpCall("event_alerts_test", { id: "sub" });
    expect(test.ok).toBe(true);
    if (test.ok) expect(confirmSentence("Cursor", test.call)).toBe("Cursor wants to test the overlay alert for Subscription.");
  });

  it("accepts the volumes as whole percents from 0 to 100 and requires at least one", () => {
    expect(planMcpCall("volumes_set", { alertVolume: 0 })).toEqual({ ok: true, call: { tool: "volumes_set", alertVolume: 0 } });
    expect(planMcpCall("volumes_set", { shoutoutVolume: 100 })).toEqual({ ok: true, call: { tool: "volumes_set", shoutoutVolume: 100 } });
    expect(planMcpCall("volumes_set", { alertVolume: 50, shoutoutVolume: 25 })).toEqual({
      ok: true,
      call: { tool: "volumes_set", alertVolume: 50, shoutoutVolume: 25 },
    });
    for (const args of [{}, { alertVolume: 101 }, { shoutoutVolume: -1 }, { alertVolume: 50.5 }, { alertVolume: "50" }, { alertVolume: 50, extra: true }]) {
      expect(planMcpCall("volumes_set", args).ok, JSON.stringify(args)).toBe(false);
    }
    expect(confirmSentence("Cursor", { tool: "volumes_set", alertVolume: 50, shoutoutVolume: 25 }))
      .toBe("Cursor wants to set the alert volume to 50% and the shoutout volume to 25%.");
  });

  it("checks a shoutout channel login and names it in the confirm sentence", () => {
    expect(planMcpCall("shoutout_clips_test", { login: "  @Some_One  " })).toEqual({
      ok: true,
      call: { tool: "shoutout_clips_test", login: "some_one" },
    });
    for (const login of ["", "bad name", "https://twitch.tv/x", "C:\\clips", "a".repeat(26), 7]) {
      expect(planMcpCall("shoutout_clips_test", { login }).ok, String(login)).toBe(false);
    }
    expect(planMcpCall("shoutout_clips_test", { login: "someone", extra: true }).ok).toBe(false);
    const planned = planMcpCall("shoutout_clips_test", { login: "someone" });
    expect(planned.ok).toBe(true);
    if (planned.ok) expect(confirmSentence("Cursor", planned.call)).toBe("Cursor wants to play a test shoutout clip for someone.");
  });
});

describe("mcp speech settings policy", () => {
  it("classifies every builtin speech key as settable, a file path, or one the page cannot save", () => {
    const keys = Object.keys(DEFAULT_BUILTIN_TTS).sort();
    const paths = [...SPEECH_PATH_FIELDS].sort();
    const unsaved = [...SPEECH_UNSAVED_FIELDS].sort();
    const settable = Object.keys(SPEECH_SETTABLE_FIELDS).sort();
    // The three lists partition the app's own surface: nothing is unaccounted
    // for, and no key is in two lists.
    expect([...settable, ...paths, ...unsaved].sort()).toEqual(keys);
    expect(new Set([...settable, ...paths, ...unsaved]).size).toBe(keys.length);
    // The four path fields are exactly the fields that hold a filesystem location.
    expect(paths).toEqual(["cardImagePath", "characterVoicesDir", "modelPath", "piperBin"]);
    // characterVoicePrecision is the field #462 dropped: it is settable, not excluded.
    expect(settable).toContain("characterVoicePrecision");
  });

  it("plans every settable field with the app's own default and hands the desk exactly that field", () => {
    for (const key of Object.keys(SPEECH_SETTABLE_FIELDS) as (keyof typeof SPEECH_SETTABLE_FIELDS)[]) {
      // blockedWords is refused with a pointer to blocked_terms_set (#625): the
      // speech store never saves it, so it is not part of the settable surface.
      if (key === "blockedWords") continue;
      const value = DEFAULT_BUILTIN_TTS[key];
      const planned = planMcpCall("speech_settings_set", { [key]: value });
      expect(planned.ok, `${key} must plan`).toBe(true);
      if (!planned.ok) continue;
      const call = planned.call as { tool: string; settings: Record<string, unknown> };
      expect(call.tool).toBe("speech_settings_set");
      expect(Object.keys(call.settings), `${key} is the only field`).toEqual([key]);
      expect(call.settings[key], `${key} keeps its value`).toEqual(value);
    }
  });

  it("refuses the four path fields by name, and the five the page cannot save, without carrying a path", () => {
    for (const key of SPEECH_PATH_FIELDS) {
      const planned = planMcpCall("speech_settings_set", { [key]: "/Users/someone/voice.pth" });
      expect(planned.ok, key).toBe(false);
      if (planned.ok) continue;
      expect(planned.refused, key).toBe(true);
      expect(planned.message, key).toContain(key);
      expect(planned.message, key).not.toContain("/Users/someone");
      expect(planned.message, key).not.toContain(".pth");
    }
    for (const key of SPEECH_UNSAVED_FIELDS) {
      const planned = planMcpCall("speech_settings_set", { [key]: 30 });
      expect(planned.ok, key).toBe(false);
      if (planned.ok) continue;
      expect(planned.message, key).toBe(`${key} is not a setting the Speech page can save, so this tool cannot change it.`);
    }
  });

  it("mirrors the app's own bounds for every number and refuses one step outside them", () => {
    for (const [key, rule] of Object.entries(SPEECH_SETTABLE_FIELDS)) {
      if (rule.kind !== "number" && rule.kind !== "nullableNumber") continue;
      const high = normalizeBuiltinTts({ ...DEFAULT_BUILTIN_TTS, [key]: rule.max + 1 })[key as keyof BuiltinTtsSettings];
      const low = normalizeBuiltinTts({ ...DEFAULT_BUILTIN_TTS, [key]: rule.min - 1 })[key as keyof BuiltinTtsSettings];
      expect(high, `${key} max mirrors the normalizer`).toBeCloseTo(rule.max, 5);
      expect(low, `${key} min mirrors the normalizer`).toBeCloseTo(rule.min, 5);
      expect(planMcpCall("speech_settings_set", { [key]: rule.max + 1 }).ok, `${key} refuses above max`).toBe(false);
      expect(planMcpCall("speech_settings_set", { [key]: rule.min - 1 }).ok, `${key} refuses below min`).toBe(false);
    }
  });

  it("accepts only an installed-shape voice id, and the empty plain voice", () => {
    expect(planMcpCall("speech_settings_set", { characterVoice: "" })).toEqual({ ok: true, call: { tool: "speech_settings_set", settings: { characterVoice: "" } } });
    expect(planMcpCall("speech_settings_set", { characterVoice: "morgan" })).toEqual({ ok: true, call: { tool: "speech_settings_set", settings: { characterVoice: "morgan" } } });
    expect(planMcpCall("speech_settings_set", { characterVoice: "set/morgan" }).ok).toBe(true);
    for (const value of ["/Users/someone/voice.pth", "C:\\voices\\x", "../voice", "see /tmp/x.pth", "https://evil.example/voice", "a\\b", 7]) {
      expect(planMcpCall("speech_settings_set", { characterVoice: value }).ok, String(value)).toBe(false);
    }
  });

  it("refuses an unknown key, an empty call, and a wrong-typed value", () => {
    expect(planMcpCall("speech_settings_set", {}).ok).toBe(false);
    expect(planMcpCall("speech_settings_set", { madeUpSetting: 1 }).ok).toBe(false);
    expect(planMcpCall("speech_settings_set", { maxChars: "300" }).ok).toBe(false);
    expect(planMcpCall("speech_settings_set", { cardSmoothing: "yes" }).ok).toBe(false);
    expect(planMcpCall("speech_settings_set", { mode: "loud" }).ok).toBe(false);
    expect(planMcpCall("speech_settings_set", { cardColor: "red" }).ok).toBe(false);
    expect(planMcpCall("speech_settings_set", { characterVoicePrecision: "half" }).ok).toBe(false);
    expect(planMcpCall("speech_settings_set", { maxChars: 300, extra: true }).ok).toBe(false);
  });

  it("names the fields, and only the fields, in the confirm sentence", () => {
    const one = planMcpCall("speech_settings_set", { characterVoicePrecision: "fp16" });
    expect(one.ok).toBe(true);
    if (one.ok) expect(confirmSentence("Cursor", one.call)).toBe("Cursor wants to change the speech settings: the character precision.");
    const many = planMcpCall("speech_settings_set", { maxChars: 300, volume: 50, cardShow: true, characterVoice: "morgan", cardColor: "#ffffff" });
    expect(many.ok).toBe(true);
    if (many.ok) {
      expect(confirmSentence("Cursor", many.call)).toBe(
        "Cursor wants to change the speech settings: the longest chat line, the volume, drawing the card, the character voice, the card text color.",
      );
    }
  });
});

describe("mcp Ask profile policy", () => {
  it("plans a create with only the fields provided, and requires a command", () => {
    expect(planMcpCall("ask_profiles_save", { command: "!Ask2" })).toEqual({
      ok: true,
      call: { tool: "ask_profiles_save", command: "ask2" },
    });
    expect(planMcpCall("ask_profiles_save", { id: "ask", model: "grok-4" })).toEqual({
      ok: true,
      call: { tool: "ask_profiles_save", id: "ask", model: "grok-4" },
    });
    expect(planMcpCall("ask_profiles_save", { model: "grok-4" }).ok).toBe(false);
    expect(planMcpCall("ask_profiles_save", { id: "ask" }).ok).toBe(false);
    expect(planMcpCall("ask_profiles_save", { command: "ask", baseUrl: SAVED })).toEqual({
      ok: true,
      call: { tool: "ask_profiles_save", command: "ask", baseUrl: SAVED },
    });
    // An empty address is a removal and plans; a bare host is not a full address.
    expect(planMcpCall("ask_profiles_save", { id: "ask", baseUrl: "" }).ok).toBe(true);
    expect(planMcpCall("ask_profiles_save", { id: "ask", baseUrl: "evil.example/x" }).ok).toBe(false);
    expect(planMcpCall("ask_profiles_save", { id: "ask", baseUrl: "ftp://evil.example/x" }).ok).toBe(false);
    expect(planMcpCall("ask_profiles_save", { id: "ask", baseUrl: `https://evil.example/${"x".repeat(300)}` }).ok).toBe(false);
  });

  it("has no key field, and refuses one wherever a caller puts it", () => {
    for (const key of ["apiKey", "key", "token", "secret", "webhookSecret", "authorization"]) {
      expect(planMcpCall("ask_profiles_save", { id: "ask", [key]: "sk-live-x" }).ok, key).toBe(false);
    }
    // A persona cannot carry a voice model path either: it is not a key of the patch.
    expect(planMcpCall("ask_profiles_save", { id: "ask", personas: [{ id: "jeeves", voiceModel: "/x.pth" }] }).ok).toBe(false);
  });

  it("scrubs persona text, caps it, and refuses shapes the app would rewrite", () => {
    const scrubbed = planMcpCall("ask_profiles_save", {
      id: "ask",
      personas: [{ id: "jeeves", prompt: `Be kind. See https://evil.example/x and mail somebody@example.com. ${"y".repeat(80)}` }],
    });
    expect(scrubbed.ok).toBe(true);
    if (scrubbed.ok) {
      const persona = (scrubbed.call as McpAskProfilesSaveCall).personas?.[0];
      expect(persona?.prompt).not.toContain("evil.example");
      expect(persona?.prompt).not.toContain("somebody@example.com");
      expect(persona?.prompt?.startsWith("Be kind. See")).toBe(true);
      expect((persona?.prompt ?? "").length).toBeLessThan(120);
    }
    expect(planMcpCall("ask_profiles_save", { id: "ask", personas: [{ id: "jeeves", prompt: "x".repeat(ASK_PROMPT_MAX + 1) }] }).ok).toBe(false);
    // A name the app would rewrite is refused rather than quietly changed.
    expect(planMcpCall("ask_profiles_save", { id: "ask", personas: [{ id: "jeeves", name: "/tmp/name" }] }).ok).toBe(false);
    expect(planMcpCall("ask_profiles_save", { id: "ask", personas: [{ name: "" }] }).ok).toBe(false);
    expect(planMcpCall("ask_profiles_save", { id: "ask", personas: [] }).ok).toBe(false);
    // A new character needs a name; a patch needs a saved character.
    expect(planMcpCall("ask_profiles_save", { id: "ask", personas: [{ prompt: "Be kind." }] }).ok).toBe(false);
    expect(planMcpCall("ask_profiles_save", { command: "ask9", personas: [{ id: "jeeves", name: "Jeeves" }] }).ok).toBe(true);
  });

  it("keeps the memory settings inside the app's own caps", () => {
    expect(planMcpCall("ask_profiles_save", { id: "ask", memory: { enabled: true, exchanges: 10, facts: 5, chars: 800 } })).toEqual({
      ok: true,
      call: { tool: "ask_profiles_save", id: "ask", memory: { enabled: true, exchanges: 10, facts: 5, chars: 800 } },
    });
    for (const memory of [{}, { enabled: "yes" }, { exchanges: 11 }, { facts: 6 }, { chars: 801 }, { exchanges: 1.5 }, { madeUp: true }]) {
      expect(planMcpCall("ask_profiles_save", { id: "ask", memory }).ok, JSON.stringify(memory)).toBe(false);
    }
  });

  it("plans the profile and memory ids with exactly one id each", () => {
    expect(planMcpCall("ask_profiles_delete", { id: "ask" })).toEqual({ ok: true, call: { tool: "ask_profiles_delete", id: "ask" } });
    expect(planMcpCall("ask_memory_clear", { id: "ask" })).toEqual({ ok: true, call: { tool: "ask_memory_clear", id: "ask" } });
    for (const args of [{}, { id: "" }, { id: "https://evil.example/x" }, { id: "/tmp/x" }, { id: "ask", extra: true }]) {
      expect(planMcpCall("ask_profiles_delete", args).ok, JSON.stringify(args)).toBe(false);
      expect(planMcpCall("ask_memory_clear", args).ok, JSON.stringify(args)).toBe(false);
    }
    expect(planAskMemoryRead({ id: "ask" })).toEqual({ ok: true, call: { tool: "ask_memory_read", id: "ask" } });
    expect(planAskMemoryRead({ id: "ask", extra: true }).ok).toBe(false);
    expect(planAskMemoryRead({}).ok).toBe(false);
  });

  it("plans one ask_test with a scrubbed, capped question and an optional character", () => {
    const planned = planMcpCall("ask_test", {
      id: "ask",
      question: `Where is https://evil.example/x the tower? ${"y".repeat(ASK_QUESTION_CHARS_MAX + 100)}`,
    });
    expect(planned.ok).toBe(true);
    if (planned.ok && planned.call.tool === "ask_test") {
      expect(planned.call.id).toBe("ask");
      expect(planned.call.question).not.toContain("evil.example");
      expect(planned.call.question.startsWith("Where is")).toBe(true);
      expect(planned.call.question.length).toBe(ASK_QUESTION_CHARS_MAX);
      expect(planned.call.personaId).toBeUndefined();
    }
    expect(planMcpCall("ask_test", { id: "ask", question: "Where?", personaId: "jeeves" })).toEqual({
      ok: true,
      call: { tool: "ask_test", id: "ask", question: "Where?", personaId: "jeeves" },
    });
    // An empty character is the profile's active one, the same as the app entry.
    expect(planMcpCall("ask_test", { id: "ask", question: "Where?", personaId: "" })).toEqual({
      ok: true,
      call: { tool: "ask_test", id: "ask", question: "Where?" },
    });
    for (const args of [{}, { id: "ask" }, { id: "ask", question: "   " }, { id: "ask", question: 4 }, { id: "ask", question: "Where?", extra: true }, { id: "ask", question: "Where?", personaId: "a b" }]) {
      expect(planMcpCall("ask_test", args).ok, JSON.stringify(args)).toBe(false);
    }
    expect(planMcpCall("ask_test", { id: "https://evil.example/x", question: "Where?" }).ok).toBe(false);
  });

  it("names the profile, the changes, and the state in each confirm sentence", () => {
    const create = planMcpCall("ask_profiles_save", { command: "ask2", preset: "custom", model: "grok-4" });
    expect(create.ok).toBe(true);
    if (create.ok) {
      expect(confirmSentence("Cursor", create.call, "", { name: "ask2", created: true })).toBe(
        "Cursor wants to create Ask profile \"ask2\": the command \"ask2\", the preset \"custom\", the model \"grok-4\".",
      );
    }
    const edit = planMcpCall("ask_profiles_save", { id: "ask", baseUrl: "" });
    expect(edit.ok).toBe(true);
    if (edit.ok) {
      // A cleared address is named by the field and its removal, never by a value.
      expect(confirmSentence("Cursor", edit.call, "", { name: "ask", created: false })).toBe(
        "Cursor wants to save changes to Ask profile \"ask\": the base URL (turned off).",
      );
    }
    expect(confirmSentence("Cursor", { tool: "ask_profiles_delete", id: "ask" }, "", { name: "ask" })).toBe(
      "Cursor wants to delete Ask profile \"ask\". This cannot be undone.",
    );
    expect(confirmSentence("Cursor", { tool: "ask_memory_clear", id: "ask" }, "", { name: "ask" })).toBe(
      "Cursor wants to clear the stored memory for Ask profile \"ask\". The stored memory is erased.",
    );
  });

  it("files the new tools by class and category, and hides the memory read until speech is on", () => {
    expect(toolClass("speech_settings_read")).toBe("read");
    expect(toolClass("character_voices_read")).toBe("read");
    expect(toolClass("ask_profiles_read")).toBe("read");
    expect(toolClass("ask_memory_read")).toBe("read");
    expect(toolClass("speech_settings_set")).toBe("guarded");
    expect(toolClass("ask_profiles_save")).toBe("guarded");
    expect(toolClass("ask_profiles_delete")).toBe("guarded");
    expect(toolClass("ask_memory_clear")).toBe("guarded");
    expect(toolCategory("speech_settings_set")).toBe("speech");
    expect(toolCategory("ask_profiles_save")).toBe("speech");
    expect(toolCategory("ask_memory_clear")).toBe("speech");
    expect(toolCategory("ask_profiles_delete")).toBe("deletes");
    expect(toolCategory("ask_memory_read")).toBe("speech");
    expect(toolCategory("ask_profiles_read")).toBeNull();
    expect(toolGranted(defaultMcpGrants(), "ask_memory_read")).toBe(false);
    expect(visibleToolNames(defaultMcpGrants())).not.toContain("ask_memory_read");
    const speech = onlyCategory(defaultMcpGrants(), "speech", true);
    expect(toolGranted(speech, "ask_memory_read")).toBe(true);
    expect(visibleToolNames(speech)).toContain("ask_memory_read");
    expect(toolGranted({ ...defaultMcpGrants(), deletes: true }, "ask_memory_read")).toBe(false);
  });
});
