import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ActionsView } from "../src/renderer/components/ActionsView";
import { emptyRule, emptyStep, planEditorTest, actionNotices, plainIpcError, type EditorRule } from "../src/shared/actions-form";
import { DEFAULT_VIDEO_PLACEMENT } from "../src/shared/redeems";
import type { ActionsScreen } from "../src/shared/api";

function rule(): EditorRule {
  const next = emptyRule();
  next.kinds = ["follow"];
  next.steps = [emptyStep("chat")];
  return next;
}

describe("action editor plan", () => {
  it("does not post chat from a test unless allow test is on", () => {
    const chat = rule();
    expect(planEditorTest(chat).error).toMatch(/Allow test/);
    expect(planEditorTest(chat).ops).toEqual([]);
    chat.allowTest = true;
    const planned = planEditorTest(chat);
    expect(planned.error).toBe("");
    expect(planned.ops.map((step) => step.text)).toEqual(["Thanks Test"]);
    expect(planned.ops[0]?.platforms).toEqual(["twitch"]);
    chat.platforms = ["youtube"];
    chat.steps[0]!.platforms = [];
    expect(planEditorTest(chat).ops[0]?.platforms).toEqual(["youtube"]);
    expect(planEditorTest(chat).ops[0]?.text).toContain("Test");
  });

  it("keeps a sound test silent in chat and fills the alert title", () => {
    const next = rule();
    next.steps = [
      { ...emptyStep("sound"), path: "/tmp/clip.mp3", volume: 40 },
      { ...emptyStep("alert"), path: "", title: "Hello {user}", seconds: "" },
    ];
    const planned = planEditorTest(next);
    expect(planned.error).toBe("");
    expect(planned.ops.map((step) => step.type)).toEqual(["sound", "alert"]);
    expect(planned.ops[0]?.volume).toBeCloseTo(0.4);
    expect(planned.ops[1]?.title).toBe("Hello Test");
    expect(planned.ops[1]?.durationMs).toBe(5000);
  });

  it("warns when a thank-you or a missing bot account would surprise someone", () => {
    const next = rule();
    expect(actionNotices(next, {
      linked: true,
      platforms: [{ id: "twitch", account: null, accountMode: "bot" }],
      thanks: { follow: { enabled: true } },
      commands: [],
    })).toEqual([
      "The bot has no Twitch account, so this step will not post.",
      "Kick posts as the signed-in Kick account. There is no second Kick account.",
      "YouTube posts only while that broadcast is live, and each post spends 20 Data API units.",
      "The bot thank-you for follows is on, so that event can post twice.",
    ]);
  });
});

describe("action errors", () => {
  it("drops the Electron wrapper and keeps the sentence", () => {
    expect(plainIpcError(new Error("Error invoking remote method 'app:actions-test': Error: That alert file could not be read."), "Could not test.")).toBe("That alert file could not be read.");
    expect(plainIpcError(new Error("Every action needs a name."), "Could not save actions.")).toBe("Every action needs a name.");
  });
});

describe("actions screen", () => {
  it("uses the redeem editor controls for a video alert", () => {
    const next = rule();
    next.steps = [{
      ...emptyStep("alert"),
      path: "/tmp/clip.mp4",
      placement: { ...DEFAULT_VIDEO_PLACEMENT, preset: "custom" },
    }];
    const state: ActionsScreen = { enabled: true, refused: false, message: "", paused: false, rules: [next], log: [] };
    const html = renderToStaticMarkup(createElement(ActionsView, { state, overlayCount: 0, overlayUrl: "http://127.0.0.1:4777/overlay/alerts", onChange: () => undefined }));
    expect(html).toContain("Skip current");
    expect(html).toContain("Clear queue");
    expect(html).toContain("Turn actions off");
    expect(html).toContain(">Enabled<");
    expect(html).toContain(">Browse<");
    expect(html).toContain("Volume");
    expect(html).toContain("Max seconds");
    expect(html).toContain(">Save<");
    expect(html).toContain(">Test<");
    expect(html).toContain("Position");
    expect(html).toContain("Size");
    expect(html).toContain(">X<");
    expect(html).toContain(">Y<");
    expect(html).toContain("placement-preview");
    expect(html).toContain("16:9");
    expect(html).toContain("Not on stream yet");
    expect(html).toContain(ACTION_NOTE);
    expect(html.toLowerCase()).not.toContain("jeeves");
  });

  it("does not put Turn actions off next to Actions are off", () => {
    const view = (patch: Partial<ActionsScreen>) => renderToStaticMarkup(createElement(ActionsView, {
      state: { enabled: false, refused: false, message: "", paused: false, rules: [], log: [], ...patch },
      overlayCount: 1,
      overlayUrl: "http://127.0.0.1:4777/overlay/alerts",
      onChange: () => undefined,
    }));
    const off = view({});
    expect(off).toContain("Actions are off.");
    expect(off).not.toContain("Turn actions off");
    const paused = view({ paused: true });
    expect(paused).toContain("Actions paused because too many ran in one minute.");
    expect(paused).not.toContain("Turn actions off");
    const refused = view({ refused: true, message: "Could not read actions." });
    expect(refused).toContain("Could not read actions.");
    expect(refused).not.toContain("Turn actions off");
    expect(view({ enabled: true, paused: true })).toContain("Turn actions off");
  });
});

const ACTION_NOTE = "Kick follows, new subscriptions, renewals, and gifted subs arrive while actions are on";
