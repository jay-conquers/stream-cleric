import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PollService } from "../src/main/polls";
import { buildCombinedOverlay } from "../src/main/redeems/combined-overlay";
import { stoppedActionSay } from "../src/shared/action-say";
import { ConfigGuard } from "../src/shared/config-guard";
import { flushDurableWrites } from "../src/shared/durable-write";
import {
  POLL_ANNOUNCE_LIMIT,
  POLL_RESULT_HOLD_MS,
  PollSession,
  countdownLabel,
  endAnnouncement,
  parseVoteIndex,
  readDraft,
  resultSentence,
  startAnnouncement,
} from "../src/shared/polls";
import type { ChatMessage } from "../src/shared/types";
import { PollsView } from "../src/renderer/components/PollsView";
import { readFileSync } from "node:fs";
import { tempDir } from "./helpers/tmp";

const draft = { question: "Which map?", options: ["Dust", "Mirage"], durationSec: 30 };

function line(patch: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: "m1",
    platform: "twitch",
    channel: "example",
    username: "ace",
    displayName: "Ace",
    authorId: "111",
    color: "#ffffff",
    badges: [],
    segments: [{ type: "text", text: "!a" }],
    plainText: "!a",
    timestamp: 0,
    kind: "chat",
    ...patch,
  };
}

describe("poll votes", () => {
  it("counts one vote per platform and user, and a later option replaces it", () => {
    const poll = new PollSession();
    expect(poll.start(draft, 1_000, "p1").ok).toBe(true);
    expect(poll.cast({ platform: "twitch", userId: "111", text: "!a" })).toBe("counted");
    expect(poll.cast({ platform: "twitch", userId: "111", text: "!A" })).toBe("same");
    expect(poll.cast({ platform: "twitch", userId: "111", text: "  !b  " })).toBe("changed");
    expect(poll.cast({ platform: "youtube", userId: "111", text: "!a" })).toBe("counted");
    expect(poll.cast({ platform: "kick", userId: "222", text: "!b" })).toBe("counted");
    expect(poll.cast({ platform: "twitch", userId: "111", text: "!c" })).toBe("ignored");
    expect(poll.cast({ platform: "twitch", userId: "111", text: "!apple" })).toBe("ignored");
    expect(poll.cast({ platform: "rumble", userId: "111", text: "!a" })).toBe("ignored");
    expect(poll.cast({ platform: "twitch", userId: "", text: "!a" })).toBe("ignored");
    const screen = poll.screen();
    expect(screen.active?.options.map((option) => option.votes)).toEqual([1, 2]);
    expect(screen.active?.total).toBe(3);
    expect(screen.active?.options[0]?.percent).toBe(33);
    expect(screen.active?.options[1]?.percent).toBe(67);
    expect(parseVoteIndex("!b please", 2)).toBe("none");
  });

  it("names every leader when the top count is shared, and no one when nobody voted", () => {
    const tie = new PollSession();
    tie.start(draft, 0, "tie");
    tie.cast({ platform: "twitch", userId: "1", text: "!a" });
    tie.cast({ platform: "youtube", userId: "2", text: "!b" });
    const closed = tie.end(1_000);
    expect(closed.ok).toBe(true);
    const view = tie.screen().active;
    expect(view?.tie).toBe(true);
    expect(view?.winnerLetters).toEqual(["A", "B"]);
    expect(view?.options.every((option) => option.leading)).toBe(true);
    expect(resultSentence(view!)).toBe("Tie between A Dust and B Mirage, 1 each.");
    expect(endAnnouncement(view!)).toBe("Poll closed. Tie between A Dust and B Mirage, 1 each.");

    const empty = new PollSession();
    empty.start(draft, 0, "empty");
    empty.end(1_000);
    expect(empty.screen().active?.winnerLetters).toEqual([]);
    expect(resultSentence(empty.screen().active!)).toBe("No votes.");
  });

  it("ignores votes after the timer and keeps the winner on the overlay only for a short hold", () => {
    const poll = new PollSession();
    poll.start(draft, 5_000, "timed");
    expect(poll.tick(5_000 + 29_000)).toBe("none");
    expect(poll.tick(5_000 + 30_000)).toBe("ended");
    expect(poll.cast({ platform: "twitch", userId: "9", text: "!a" })).toBe("ignored");
    expect(poll.overlay(5_000 + 30_000)?.status).toBe("ended");
    expect(poll.overlay(5_000 + 30_000)?.headline).toBe("No votes.");
    expect(poll.tick(5_000 + 30_000 + POLL_RESULT_HOLD_MS - 1)).toBe("none");
    expect(poll.tick(5_000 + 30_000 + POLL_RESULT_HOLD_MS)).toBe("hidden");
    expect(poll.overlay(5_000 + 30_000 + POLL_RESULT_HOLD_MS)).toBeNull();
    expect(poll.screen().active?.status).toBe("ended");
    expect(countdownLabel(5_000 + 30_000, 5_000 + 15_000)).toBe("0:15");
  });

  it("cancels without a winner and can run a saved poll again", () => {
    const poll = new PollSession();
    poll.start(draft, 0, "once");
    poll.cast({ platform: "twitch", userId: "1", text: "!a" });
    expect(poll.cancel(10).ok).toBe(true);
    expect(poll.overlay(10)).toBeNull();
    expect(poll.screen().active?.status).toBe("cancelled");
    expect(poll.screen().history[0]).toMatchObject({ id: "once", status: "cancelled", winnerLetters: [], total: 1 });
    expect(poll.end(20).ok).toBe(false);
    const again = poll.rerun("once", 30, "twice");
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.text.startsWith("Poll for 30 seconds.")).toBe(true);
    expect(poll.screen().active).toMatchObject({ id: "twice", status: "running", total: 0 });
    expect(poll.rerun("missing", 40, "nope").ok).toBe(false);
    expect(poll.start(draft, 50, "third").ok).toBe(false);
  });

  it("keeps announcements off the command character and inside the YouTube limit", () => {
    const text = startAnnouncement({
      question: "Q".repeat(140),
      options: ["option ".repeat(10), "other ".repeat(10), "third", "fourth", "fifth", "sixth"],
      durationSec: 120,
    });
    expect(text.length).toBeLessThanOrEqual(POLL_ANNOUNCE_LIMIT);
    expect(text.startsWith("!")).toBe(false);
    expect(text.startsWith("Poll for 2 minutes.")).toBe(true);
    expect(startAnnouncement(draft)).toBe("Poll for 30 seconds. Which map? Vote !a Dust, !b Mirage.");
    expect(readDraft({ question: "  Hi  ", options: ["A", ""], durationSec: 30 }).ok).toBe(false);
    expect(readDraft({ question: "Hi", options: ["A"], durationSec: 30 }).ok).toBe(false);
    expect(readDraft({ question: "Hi", options: ["A", "B", "C", "D", "E", "F", "G", "H", "I"], durationSec: 30 }).ok).toBe(false);
    expect(readDraft({ question: "Hi", options: ["A", "B"], durationSec: 4 }).ok).toBe(false);
    expect(readDraft({ question: "Hi", options: ["A", "B"], durationSec: 3601 }).ok).toBe(false);
    const saved = new PollSession();
    saved.load({ announce: false, history: [{ ...draft, id: "h1", startedAt: 1, endedAt: 2, status: "ended", counts: [2, 0], total: 2, winnerLetters: ["A"] }] });
    expect(saved.announce).toBe(false);
    expect(saved.showGraph).toBe(true);
    expect(saved.graphStyle).toBe("horizontal");
    expect(saved.file().history).toHaveLength(1);
    saved.load({ announce: false, showGraph: false, graphStyle: "pie", history: [{ id: "bad" }] });
    expect(saved.history).toEqual([]);
    expect(saved.showGraph).toBe(false);
    expect(saved.graphStyle).toBe("pie");
    saved.load({ announce: true, graphStyle: "columns" });
    expect(saved.graphStyle).toBe("horizontal");
    expect(saved.showGraph).toBe(false);
  });

  it("hides the overlay graph when it is off, and keeps the chosen style on the card", () => {
    const poll = new PollSession();
    expect(poll.screen()).toMatchObject({ showGraph: true, graphStyle: "horizontal" });
    poll.start(draft, 1_000, "graph");
    expect(poll.overlay(1_000)).toMatchObject({ style: "horizontal", question: "Which map?", status: "running" });
    poll.setShowGraph(false);
    expect(poll.overlay(2_000)).toBeNull();
    poll.cast({ platform: "twitch", userId: "1", text: "!a" });
    expect(poll.screen().active?.total).toBe(1);
    poll.setGraphStyle("pie");
    expect(poll.overlay(2_000)).toBeNull();
    poll.setShowGraph(true);
    expect(poll.overlay(2_000)?.style).toBe("pie");
    poll.setGraphStyle("nope");
    expect(poll.graphStyle).toBe("horizontal");
    poll.setGraphStyle("vertical");
    poll.end(3_000);
    expect(poll.overlay(3_000)?.style).toBe("vertical");
    expect(poll.overlay(3_000)?.status).toBe("ended");
    poll.setShowGraph(false);
    expect(poll.overlay(3_000)).toBeNull();
    poll.setShowGraph(true);
    expect(poll.overlay(3_000)?.headline).toMatch(/wins|No votes/);
    expect(poll.overlay(3_000 + POLL_RESULT_HOLD_MS)).toBeNull();
    expect(poll.file()).toMatchObject({ version: 1, showGraph: true, graphStyle: "vertical" });
  });
});

describe("poll service", () => {
  it("posts one start and one end through the bot, and remembers the announce switch", async () => {
    const dir = tempDir("cleric-polls-");
    let now = 10_000;
    const posts: string[] = [];
    const service = new PollService({
      dir: () => dir,
      files: new ConfigGuard(),
      now: () => now,
      sendLayout: () => undefined,
      broadcast: () => undefined,
      sendTo: () => undefined,
      onOpen: () => undefined,
      emit: () => undefined,
      announce: async (text) => {
        posts.push(text);
        return stoppedActionSay(["twitch"], "bot-stopped");
      },
      platforms: () => ["twitch", "youtube"],
      log: { error: () => undefined },
      schedule: () => ({ cancel() {} }),
    });
    const started = await service.start(draft);
    expect(started.active?.status).toBe("running");
    expect(posts).toEqual(["Poll for 30 seconds. Which map? Vote !a Dust, !b Mirage."]);
    expect(started.announceNote).toMatch(/bot account/);
    service.offer(line());
    service.offer(line({ id: "m2", platform: "youtube", authorId: "yt-9", plainText: "!b" }));
    service.offer(line({ id: "m3", deskOnly: true, plainText: "!a", authorId: "nope" }));
    expect(service.screen().active?.options.map((option) => option.votes)).toEqual([1, 1]);
    await expect(service.start(draft)).rejects.toThrow(/already running/);
    service.setAnnounce(false);
    now = 20_000;
    const ended = await service.end();
    expect(ended.active?.tie).toBe(true);
    expect(posts).toHaveLength(1);
    await flushDurableWrites();
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "polls.json"), "utf8")) as {
      announce: boolean;
      showGraph: boolean;
      graphStyle: string;
      history: { id: string }[];
    };
    expect(saved.announce).toBe(false);
    expect(saved.showGraph).toBe(true);
    expect(saved.graphStyle).toBe("horizontal");
    expect(saved.history).toHaveLength(1);
    const again = await service.rerun(saved.history[0]!.id);
    expect(again.active?.question).toBe("Which map?");
    expect(posts).toHaveLength(1);
  });
});

/**
 * The Polls page is the dashboard's Quick poll panel now. The editor is
 * rendered the way that panel mounts it (embedded); what it shows is the
 * same, and every test id the page had is still there.
 */
describe("poll editor in the dashboard panel", () => {
  it("shows the live counts and the vote instructions", () => {
    const poll = new PollSession();
    poll.start(draft, 0, "live");
    poll.cast({ platform: "twitch", userId: "1", text: "!b" });
    const html = renderToStaticMarkup(createElement(PollsView, {
      embedded: true,
      screen: poll.screen(),
      now: 12_000,
      onStart: async () => undefined,
      onEnd: async () => undefined,
      onCancel: async () => undefined,
      onAnnounce: async () => undefined,
      onShowGraph: async () => undefined,
      onRerun: async () => undefined,
    }));
    expect(html).toContain('<section class="polls embedded" data-testid="polls">');
    expect(html).toContain("!a");
    expect(html).toContain("0:18 left");
    expect(html).toContain('data-testid="poll-count-B"');
    expect(html).toContain("1 · 100%");
    expect(html).toContain('data-testid="poll-end"');
    expect(html).toContain('data-testid="poll-cancel"');
    expect(html).toContain("Announce in chat");
    expect(html).toContain('data-testid="poll-graph"');
    expect(html).toContain("Show real-time graph");
    expect(html).toContain('data-testid="poll-graph-link"');
    expect(html).toContain("Customize graph look");
    expect(html).not.toContain('data-testid="poll-style-horizontal"');
    expect(html.indexOf('data-testid="poll-show-graph"')).toBeLessThan(html.indexOf('data-testid="poll-end"'));
  });

  it("puts the card on the single overlay and in the layout widget list", () => {
    const both = buildCombinedOverlay({
      alertsHtml: "<html><body><p>alerts</p></body></html>",
      chatHtml: "<p>chat</p>",
      layer: "both",
      preset: "",
    });
    expect(both).toContain("poll-fallback");
    expect(both).toContain("/ws/polls");
    expect(both).not.toContain("/ws/layout");
    expect(buildCombinedOverlay({
      alertsHtml: "<html><body><p>alerts</p></body></html>",
      chatHtml: "<p>chat</p>",
      layer: "alerts",
      preset: "",
    })).not.toContain("poll-fallback");
    const layout = readFileSync("src/overlay/layout.ts", "utf8");
    expect(layout).toContain('widget.type === "builtin.poll"');
    expect(layout).toContain('payload.type === "poll"');
    expect(layout).toContain("applyPollFallbackBox");
    expect(readFileSync("src/overlay/poll.ts", "utf8")).toContain("applyPollFallbackBox");
  });

  it("sends the graph to the overlay as soon as the switch or the style changes", async () => {
    const dir = tempDir("cleric-polls-graph-");
    fs.writeFileSync(path.join(dir, "polls.json"), JSON.stringify({ version: 1, announce: true, history: [] }));
    const sent: { type?: string; poll?: { style?: string; question?: string } | null }[] = [];
    const service = new PollService({
      dir: () => dir,
      files: new ConfigGuard(),
      now: () => 1_000,
      sendLayout: (event) => sent.push(event as { type?: string; poll?: { style?: string } | null }),
      broadcast: () => undefined,
      sendTo: () => undefined,
      onOpen: () => undefined,
      emit: () => undefined,
      announce: async () => stoppedActionSay(["twitch"], "bot-stopped"),
      platforms: () => [],
      log: { error: () => undefined },
      schedule: () => ({ cancel() {} }),
    });
    expect(service.screen()).toMatchObject({ showGraph: true, graphStyle: "horizontal" });
    await service.start(draft);
    service.setGraphStyle("pie");
    expect(sent.at(-1)?.poll).toMatchObject({ style: "pie", question: "Which map?" });
    service.setShowGraph(false);
    expect(sent.at(-1)?.poll).toBeNull();
    await flushDurableWrites();
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "polls.json"), "utf8")) as { showGraph: boolean; graphStyle: string };
    expect(saved.showGraph).toBe(false);
    expect(saved.graphStyle).toBe("pie");
  });
});
