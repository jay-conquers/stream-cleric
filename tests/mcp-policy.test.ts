import { describe, expect, it } from "vitest";
import { ruleForTrigger } from "../src/main/actions/trigger";
import { McpRateLimit } from "../src/main/mcp-limit";
import {
  confirmSentence,
  confirmationSkipped,
  planMcpCall,
  toolGranted,
  visibleToolNames,
} from "../src/shared/mcp-policy";
import { defaultMcpGrants, defaultMcpOptOut } from "../src/shared/mcp";

describe("mcp call policy", () => {
  it("names the assistant, the person, and the timeout", () => {
    const planned = planMcpCall("moderate_timeout", { messageId: "msg-1", seconds: 600 });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(confirmSentence("Cursor", planned.call, "@someone")).toBe("Cursor wants to time out @someone for 10 minutes.");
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

  it("keeps guarded tools hidden until that category is on, and the opt-out does not reveal them", () => {
    const grants = defaultMcpGrants();
    expect(visibleToolNames(grants)).not.toContain("moderate_ban");
    expect(visibleToolNames(grants)).toContain("chat_send");
    expect(visibleToolNames({ ...grants, moderation: true })).toEqual(expect.arrayContaining([
      "moderate_delete",
      "moderate_timeout",
      "moderate_ban",
      "moderate_unban",
    ]));
    expect(visibleToolNames({ ...grants, moderation: true })).not.toContain("stream_update");
    expect(visibleToolNames({ ...grants, ask: true })).not.toContain("moderate_ban");
    expect(visibleToolNames({ ...grants, ask: true })).toEqual(expect.arrayContaining(["ask_pending", "ask_reply"]));
    expect(toolGranted({ ...grants, ask: true }, "moderate_ban")).toBe(false);
    expect(toolGranted({ ...grants, ask: true }, "ask_reply")).toBe(true);
    expect(toolGranted(grants, "ask_pending")).toBe(false);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), actWithoutAsking: true }, "ask_reply")).toBe(false);
  });

  it("lets a moderation opt-out skip a ban and still confirm chat", () => {
    const optOut = { ...defaultMcpOptOut(), moderation: true };
    expect(confirmationSkipped(optOut, "moderate_ban")).toBe(true);
    expect(confirmationSkipped(optOut, "chat_send")).toBe(false);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), actWithoutAsking: true }, "chat_send")).toBe(true);
    expect(confirmationSkipped({ ...defaultMcpOptOut(), actWithoutAsking: true }, "stream_update")).toBe(true);
    expect(confirmationSkipped(defaultMcpOptOut(), "tts_skip")).toBe(false);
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
