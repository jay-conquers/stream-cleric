import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { ActionDeskService, type ActionDeskDeps } from "../src/main/action-desk-service";
import type { AlertMedia } from "../src/main/alert-media";
import { ConfigGuard } from "../src/shared/config-guard";
import { emptyRule, emptyStep, type EditorRule } from "../src/shared/actions-form";
import { tempDir } from "./helpers/tmp";

/**
 * #610: the emergency stop (actions_panic) turns the global switch off. The
 * event runner honors it, but trigger() checked only the rule's own flag, so
 * the one MCP tool that fires actions on demand (action_trigger) ignored it.
 *
 * The two paths are separate at the service seam. The editor's Test button
 * reaches test() through app:actions-test and keeps its deliberate bypass: a
 * test is run by hand. action_trigger reaches trigger() through
 * Runtime.triggerAction, and that is the path that now refuses.
 */

/** What trigger() answers while the global switch is off. It names the emergency stop. */
const OFF_REFUSAL =
  "Actions are off, so that action did not run. The emergency stop (panic) turns them off, and they stay off until they are turned back on in the app.";

function harness(patch: Partial<ActionDeskDeps> = {}) {
  const dir = tempDir("cleric-action-trigger-");
  const alerts: unknown[] = [];
  const spoken: { platform: string; user: string; text: string }[] = [];
  const posted: { text: string; platforms: string[] }[] = [];
  const media: AlertMedia = {
    exists: () => true,
    stat: () => ({ size: 12, isFile: true }),
    stream: () => Readable.from([]),
    read: async () => Buffer.from("RIFF____WAVE"),
  };
  const deps: ActionDeskDeps = {
    dir: () => dir,
    files: new ConfigGuard(),
    media,
    log: { info: vi.fn(), error: vi.fn() },
    cheerEvents: () => false,
    channel: () => "examplechannel",
    layoutActive: () => true,
    postLocal: vi.fn(async (text, platforms) => {
      posted.push({ text, platforms });
      return { results: [] };
    }),
    posters: () => null,
    holdClip: () => "clip-1",
    registerClips: vi.fn(),
    broadcast: (event) => alerts.push(event),
    publishFrame: () => undefined,
    injectChat: (row) => spoken.push(row),
    emitActions: () => undefined,
    resyncLive: vi.fn(),
    kickRelayUrl: () => "",
    ...patch,
  };
  const service = new ActionDeskService(deps);
  return { service, dir, alerts, spoken, posted };
}

/** An enabled rule with a chat step and a speech step, so a run leaves two kinds of trace. */
function enabledRule(): EditorRule {
  const rule = emptyRule();
  rule.id = "thanks";
  rule.name = "Thanks";
  rule.enabled = true;
  rule.kinds = ["follow"];
  rule.allowTest = false;
  rule.steps = [emptyStep("chat"), emptyStep("tts")];
  return rule;
}

/** Nothing a step leaves behind: no chat post, no spoken line, no overlay frame. */
function expectNothingRan(box: ReturnType<typeof harness>): void {
  expect(box.posted).toEqual([]);
  expect(box.spoken).toEqual([]);
  expect(box.alerts).toEqual([]);
}

describe("action_trigger honors the emergency stop (#610)", () => {
  it("refuses to trigger an enabled rule while the emergency stop is on, and no step executes", async () => {
    const box = harness();
    await box.service.save([enabledRule()]);
    await box.service.setEnabled(true);
    expect((await box.service.panic()).enabled).toBe(false);

    await expect(box.service.trigger("thanks")).rejects.toThrow(OFF_REFUSAL);
    await expect(box.service.trigger("thanks")).rejects.toThrow(/panic/);
    expectNothingRan(box);
  });

  it("fires again once actions are turned back on", async () => {
    const box = harness();
    await box.service.save([enabledRule()]);
    await box.service.setEnabled(true);
    await box.service.panic();

    await expect(box.service.trigger("thanks")).rejects.toThrow(OFF_REFUSAL);
    expectNothingRan(box);

    // The emergency stop is cleared: the same rule, unchanged, runs through the same call.
    await box.service.setEnabled(true);
    await expect(box.service.trigger("thanks")).resolves.toBe("");
    expect(box.posted.map((row) => row.text)).toEqual(["Thanks Test"]);
    expect(box.spoken.map((row) => row.text)).toEqual(["hello"]);
  });

  it("reads the global switch off as off, whether the stop was pressed or actions were never turned on", async () => {
    const box = harness();
    await box.service.save([enabledRule()]);
    // The file has no enabled flag yet, which reads as off, the same state the stop leaves.
    expect(box.service.state().enabled).toBe(false);

    await expect(box.service.trigger("thanks")).rejects.toThrow(OFF_REFUSAL);
    expectNothingRan(box);
  });

  it("keeps the editor's Test path while the switch is off: test() still runs the steps", async () => {
    const box = harness();
    const rule = enabledRule();
    await box.service.save([rule]);
    await box.service.setEnabled(true);
    const stopped = await box.service.panic();
    expect(stopped.enabled).toBe(false);

    // The editor's Test button sends the rule to test() directly, and that is
    // the deliberate bypass: it fires while the switch is off.
    await expect(box.service.test({ ...rule, allowTest: true })).resolves.toBe("");
    expect(box.posted.map((row) => row.text)).toEqual(["Thanks Test"]);
    expect(box.spoken.map((row) => row.text)).toEqual(["hello"]);
  });

  it("still answers an unknown id as not saved while the stop is on, and a saved rule with the stop", async () => {
    const box = harness();
    const quiet = enabledRule();
    quiet.id = "quiet";
    quiet.name = "Quiet";
    quiet.enabled = false;
    await box.service.save([enabledRule(), quiet]);
    await box.service.setEnabled(true);
    await box.service.panic();

    await expect(box.service.trigger("missing")).rejects.toThrow("That action is not saved.");
    await expect(box.service.trigger("thanks")).rejects.toThrow(OFF_REFUSAL);
    // The stop outranks the rule's own flag: while actions are off, the refusal
    // names the stop even for a rule that is turned off by itself.
    await expect(box.service.trigger("quiet")).rejects.toThrow(OFF_REFUSAL);
    expectNothingRan(box);
  });

  it("keeps the rule's own flag once actions are on", async () => {
    const box = harness();
    const rule = enabledRule();
    rule.enabled = false;
    await box.service.save([rule]);
    await box.service.setEnabled(true);

    await expect(box.service.trigger("thanks")).rejects.toThrow("That action is turned off.");
    await expect(box.service.trigger("missing")).rejects.toThrow("That action is not saved.");
    expectNothingRan(box);
  });
});
