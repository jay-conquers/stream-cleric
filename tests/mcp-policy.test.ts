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
