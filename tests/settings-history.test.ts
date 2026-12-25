import fs from "node:fs";
import path from "node:path";
import type { IpcMain, WebContents } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectPrivateMode } from "./expect-mode";
import { tempDir, writeJson } from "./helpers/tmp";
import { registerDeskIpc } from "../src/main/ipc/desk";
import { asSettingsPatch } from "../src/main/ipc-args";
import type { WindowIpc } from "../src/main/ipc/types";
import { Runtime } from "../src/main/runtime";
import { SettingsStore, type SettingsUpdate } from "../src/main/settings";
import {
  isChurnChange,
  SETTINGS_HISTORY_CAP,
  SETTINGS_HISTORY_TEXT_MAX,
  SettingsHistory,
  type SettingsHistoryEntry,
} from "../src/main/settings-history";
import { flushDurableWrites, setDurablePerformer, writeAtomically } from "../src/shared/durable-write";
import { defaultChatAlert } from "../src/shared/chat-alert";
import { redactDeep } from "../src/shared/redact";

/**
 * #482 — settings change history.
 *
 * A save used to overwrite settings.json with no trace of what it changed, so
 * a save that silently dropped a key (#455, #462) looked the same as one that
 * worked. The ring here is the trace, read back from the file the next launch
 * loads, which is what makes it evidence.
 */

/** Obviously fake secrets for the secret-shaped paths. None of these looks like a real credential. */
const FAKE = {
  token: `fake-token-${"x".repeat(40)}`,
  short: "fake-1",
  apiKey: "fake-api-key-value-0000",
  query: "fake-query-token-0000",
  bearer: "FAKE-BEARER-VALUE-0000",
};

const HISTORY_FILE = "settings-history.json";

function historyFile(dir: string): string {
  return path.join(dir, HISTORY_FILE);
}

/** The ring as the next launch loads it: a fresh read of the file. */
function reloaded(dir: string): SettingsHistoryEntry[] {
  return new SettingsHistory(dir).recent();
}

/** The paths one entry says changed. */
function paths(entry: SettingsHistoryEntry): string[] {
  return entry.changes.map((change) => change.path);
}

/** A settings file that already carries `platforms`, so loading it rewrites nothing. */
function settledDir(): string {
  const dir = tempDir("cleric-settings-history-");
  writeJson(dir, "settings.json", {
    twitchChannel: "examplechannel",
    platforms: { confirmed: true, enabled: ["twitch"], kickAcknowledged: false },
  });
  return dir;
}

describe("settings change history, the #455 and #462 shape (#482)", () => {
  it("records exactly the paths a save changed with before and after, nothing for a key the sanitizer dropped, and the same after a reload", async () => {
    const dir = settledDir();
    const store = new SettingsStore(dir);
    store.load();

    // A setting changes.
    await store.update({ chatAlert: { ...defaultChatAlert(), enabled: true } });
    // An unrelated section is saved.
    await store.update({ appearance: "light" });

    // #455: a slice the argument sanitizer does not know never reaches the
    // store, so that patch is empty and nothing changes.
    const unknownSlice = asSettingsPatch({ someLaterSlice: { enabled: true } });
    expect(unknownSlice).toEqual({});
    await store.update(unknownSlice, { commit: true });

    // #462: a key inside a slice that the slice's own sanitizer drops.
    const droppedKey = asSettingsPatch({ highlights: { whisperModel: "base", notAField: "fake" } });
    await store.update(droppedKey);
    // A value the sanitizer replaces with the saved one changes nothing.
    await store.update(asSettingsPatch({ highlights: { whisperModel: "huge" } }));

    await store.history.settled();

    // The ring is what the next launch reads from the file, not what this
    // process still holds.
    const entries = reloaded(dir);
    expect(entries.map(paths)).toEqual([["highlights.whisperModel"], ["appearance"], ["chatAlert.enabled"]]);
    expect(entries[0]?.changes).toEqual([{ path: "highlights.whisperModel", before: "small", after: "base" }]);
    expect(entries[1]?.changes).toEqual([{ path: "appearance", before: "dark", after: "light" }]);
    expect(entries[2]?.changes).toEqual([{ path: "chatAlert.enabled", before: false, after: true }]);
    // The dropped key is nowhere: not on disk, so not in the record of the save that asked for it.
    expect(fs.readFileSync(historyFile(dir), "utf8")).not.toContain("notAField");
    expect(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).not.toContain("notAField");

    // The settings themselves saved exactly as they would have without the record.
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")) as Record<string, unknown>;
    expect(saved.appearance).toBe("light");
    expect(saved.platforms).toEqual({ confirmed: true, enabled: ["twitch"], kickAcknowledged: false });
    expect(saved.highlights).toMatchObject({ whisperModel: "base" });
  });

  it("records one leaf key at a time, so a change inside a section is that key's path and never the section's", async () => {
    const dir = settledDir();
    const store = new SettingsStore(dir);

    await store.update({ chatAlert: { ...defaultChatAlert(), volume: 0.5, enabled: true } });
    await store.update({ dashboardLayout: { order: ["quick-poll", "tonight"], hidden: [], sizes: {}, chatSide: "right" } });
    await store.history.settled();

    const [layout, chime] = reloaded(dir);
    expect(paths(layout ?? ({} as SettingsHistoryEntry))).toEqual(["dashboardLayout.order"]);
    expect(layout?.changes[0]).toEqual({
      path: "dashboardLayout.order",
      before: ["tonight", "stream-health", "readiness", "ask-activity", "mod-log", "stream-info", "events", "quick-poll"],
      after: ["quick-poll", "tonight"],
    });
    expect(paths(chime ?? ({} as SettingsHistoryEntry))).toEqual(["chatAlert.enabled", "chatAlert.volume"]);
    expect(chime?.changes).toEqual([
      { path: "chatAlert.enabled", before: false, after: true },
      { path: "chatAlert.volume", before: 0.7, after: 0.5 },
    ]);
  });

  it("adds no entry when a save changes nothing, though the settings file is still written", async () => {
    const dir = settledDir();
    const store = new SettingsStore(dir);
    await store.update({ appearance: "light" });
    await store.update({ appearance: "dark" });
    await store.history.settled();
    const before = fs.readFileSync(historyFile(dir), "utf8");

    const alreadyDark = await store.update({ appearance: "dark" });
    expect(alreadyDark.appearance).toBe("dark");
    await store.update({});
    await store.history.settled();

    expect(reloaded(dir)).toHaveLength(2);
    // An unchanged save still writes settings.json, as it always did.
    const written = fs.statSync(path.join(dir, "settings.json"));
    expect(written.isFile()).toBe(true);
    expect(fs.readFileSync(historyFile(dir), "utf8")).toBe(before);
  });

  it("treats the order of an object's keys inside a value as no change, and the order of an array's items as one", () => {
    const dir = tempDir("cleric-settings-history-order-");
    const history = new SettingsHistory(dir);

    history.record(
      { panels: [{ id: "a", on: true }, { id: "b", on: false }] },
      // The same two rows with their keys written in the other order.
      { panels: [{ on: true, id: "a" }, { on: false, id: "b" }] },
    );
    expect(history.recent()).toEqual([]);

    history.record({ panels: ["a", "b"] }, { panels: ["b", "a"] });
    expect(history.recent()[0]?.changes).toEqual([{ path: "panels", before: ["a", "b"], after: ["b", "a"] }]);
  });

  it("keeps a key that was added, and one that was dropped, as missing on that side, a section leaf by leaf", async () => {
    const dir = settledDir();
    const store = new SettingsStore(dir);

    await store.update({ windowBounds: { x: 10, y: 20, width: 1280, height: 720 } });
    await store.update({ nav: { onStream: "events" } });
    // A page name that is not one is dropped, and the remembered page with it.
    await store.update({ nav: { onStream: "not-a-page" } } as unknown as SettingsUpdate);
    await store.history.settled();

    const [dropped, remembered, bounds] = reloaded(dir);
    // The section that was dropped is recorded at the leaf that was in it, not as one whole object.
    expect(dropped?.changes).toEqual([{ path: "nav.onStream", before: "events", afterMissing: true }]);
    expect(remembered?.changes).toEqual([{ path: "nav.onStream", beforeMissing: true, after: "events" }]);
    expect(bounds?.changes).toEqual([
      { path: "windowBounds.height", beforeMissing: true, after: 720 },
      { path: "windowBounds.width", beforeMissing: true, after: 1280 },
      { path: "windowBounds.x", beforeMissing: true, after: 10 },
      { path: "windowBounds.y", beforeMissing: true, after: 20 },
    ]);
  });

  it("records a section that appeared or was dropped, when it held nothing, as the section itself", () => {
    const dir = tempDir("cleric-settings-history-empty-");
    const history = new SettingsHistory(dir);
    history.record({ later: {} }, { later: { note: "fake" } });
    expect(history.recent()[0]?.changes).toEqual([{ path: "later.note", beforeMissing: true, after: "fake" }]);

    history.record({ empty: {} }, {});
    expect(history.recent()[0]?.changes).toEqual([{ path: "empty", before: {}, afterMissing: true }]);

    // A value that changes kind is one leaf at its own path, whatever it held.
    history.record({ page: "events" }, { page: { onStream: "events" } });
    expect(history.recent()[0]?.changes).toEqual([{ path: "page", before: "events", after: { onStream: "events" } }]);
  });
});

describe("where a settings change came from (#482)", () => {
  type InvokeHandler = (event: { sender: WebContents }, ...args: unknown[]) => Promise<unknown>;
  type SyncListener = (event: { sender: WebContents; returnValue: unknown }, ...args: unknown[]) => void;

  /** The desk's IPC with Electron's transport taken out: every channel is a function in a map. */
  function desk(dir: string) {
    const handlers = new Map<string, InvokeHandler>();
    const listeners = new Map<string, SyncListener>();
    const ipc = {
      handle: (channel: string, fn: InvokeHandler) => handlers.set(channel, fn),
      on: (channel: string, fn: SyncListener) => listeners.set(channel, fn),
    } as unknown as IpcMain;
    const runtime = new Runtime({ dir, version: "0.0.0" });
    registerDeskIpc({ ipc, dialog: {}, shell: {}, runtime, requireUpdates: () => undefined } as unknown as WindowIpc);
    const sender = { id: 1 } as unknown as WebContents;
    return {
      runtime,
      handlers,
      save: (patch: unknown) => handlers.get("app:update-settings")?.({ sender }, patch),
      flush: (patch: unknown) => {
        const event = { sender, returnValue: undefined as unknown };
        listeners.get("app:flush-settings")?.(event, patch);
        return event.returnValue;
      },
    };
  }

  it("records a save the window asked for as ui, from either settings channel", async () => {
    const dir = settledDir();
    const { save, flush } = desk(dir);

    await save({ appearance: "light" });
    expect(flush({ appearance: "system" })).toBeNull();
    await flushDurableWrites();

    const entries = reloaded(dir);
    expect(entries.map(paths)).toEqual([["appearance"], ["appearance"]]);
    expect(entries.map((entry) => entry.source)).toEqual(["ui", "ui"]);
  });

  it("records the app's own writes as app, which is the default, and a write that names mcp as mcp", async () => {
    const dir = settledDir();
    const { runtime, save } = desk(dir);

    // The way the window file remembers the window's position.
    await runtime.settings.update({ alwaysOnTop: true });
    // The runtime entry an assistant's write would use, which carries its source.
    await runtime.updateSettings(asSettingsPatch({ overlayPort: 4800 }), "mcp");
    // The same entry with no source, and the window's channel with its source stripped off.
    await runtime.updateSettings(asSettingsPatch({ twitchChannel: "otherchannel" }));
    // The window always-on-top toggle, which reaches the store through the runtime.
    await runtime.setAlwaysOnTop(false);
    await runtime.settings.history.settled();

    const entries = reloaded(dir);
    expect(entries.map((entry) => [paths(entry)[0], entry.source])).toEqual([
      ["alwaysOnTop", "ui"],
      ["twitchChannel", "app"],
      ["overlayPort", "mcp"],
      ["alwaysOnTop", "app"],
    ]);
    expect(save).toBeTypeOf("function");
  });

  it("records the rewrite of an older settings file, when it loads, as the app's own change against what the file held", async () => {
    const dir = tempDir("cleric-settings-history-migration-");
    writeJson(dir, "settings.json", { twitchChannel: "examplechannel" });

    const store = new SettingsStore(dir);
    const loaded = store.load();
    await store.history.settled();

    const entries = reloaded(dir);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.source).toBe("app");
    // The file held one key. Everything the rewrite added is a change against what it held, each at its own leaf.
    expect(entries[0]?.changes).toEqual(
      expect.arrayContaining([
        { path: "platforms.confirmed", beforeMissing: true, after: true },
        { path: "platforms.enabled", beforeMissing: true, after: ["twitch"] },
        { path: "platforms.kickAcknowledged", beforeMissing: true, after: false },
        { path: "appearance", beforeMissing: true, after: "dark" },
        { path: "highlights.whisperModel", beforeMissing: true, after: "small" },
      ]),
    );
    expect(entries[0]?.changes.every((change) => change.path !== "twitchChannel")).toBe(true);
    expect(entries[0]?.changes.every((change) => change.beforeMissing === true)).toBe(true);
    // The channel the file already loaded is kept, and is not a change.
    expect(loaded.twitchChannel).toBe("examplechannel");
    expect(loaded.platforms).toEqual({ confirmed: true, enabled: ["twitch"], kickAcknowledged: false });
  });

  it("records nothing, and writes no history file, for a first launch or a file that needs no rewrite", async () => {
    const fresh = tempDir("cleric-settings-history-fresh-");
    expect(new SettingsStore(fresh).load()).toBeTruthy();
    await flushDurableWrites();
    expect(fs.existsSync(historyFile(fresh))).toBe(false);

    const settled = settledDir();
    expect(new SettingsStore(settled).load()).toBeTruthy();
    await flushDurableWrites();
    expect(fs.existsSync(historyFile(settled))).toBe(false);
  });
});

describe("what a secret-shaped path keeps (#482)", () => {
  it("keeps only the shape of the value, for before and after, and never the value", async () => {
    const dir = tempDir("cleric-settings-history-secret-");
    const store = new SettingsStore(dir);
    const before = { relay: { host: "relay.example", token: "", apiKey: FAKE.apiKey }, password: null };
    const after = { relay: { host: "relay.example", token: FAKE.token, apiKey: FAKE.apiKey }, password: FAKE.short };

    // A slice that names a secret is not one the store knows today, so the
    // record is asked for directly. The file it lands in is the store's own.
    store.history.record(before, after, "ui");
    await store.history.settled();

    const [entry] = reloaded(dir);
    expect(entry?.changes).toEqual([
      {
        path: "password",
        before: { present: true, type: "null" },
        after: { present: true, type: "string", lengthBucket: "1-8" },
        secret: true,
      },
      {
        path: "relay.token",
        before: { present: true, type: "string", lengthBucket: "0" },
        after: { present: true, type: "string", lengthBucket: "33+" },
        secret: true,
      },
    ]);
    expect(Object.keys(entry?.changes[1] ?? {})).toEqual(["path", "before", "after", "secret"]);

    // The value is nowhere in the file, in any form.
    const text = fs.readFileSync(historyFile(dir), "utf8");
    for (const value of Object.values(FAKE)) expect(text).not.toContain(value);
    expect(text).not.toContain("relay.example");
    expect(JSON.parse(text)).toMatchObject({ version: 1 });
  });

  it("tells a key that had no value from one that did, and describes each kind of value without saying what it is", () => {
    const dir = tempDir("cleric-settings-history-shapes-");
    const history = new SettingsHistory(dir);
    history.record(
      {
        holder: { session: 300, cookie: true, apiKey: ["fake"], credentials: { a: 1 }, oauth: null, refreshToken: undefined },
      },
      {
        // A key whose value is undefined holds nothing, the way the saved file sees it.
        holder: { session: 300.5, cookie: false, apiKey: ["fake", "fake"], credentials: 2, oauth: { note: "fake" }, refreshToken: FAKE.token },
      },
    );

    const byPath = Object.fromEntries(history.recent()[0]?.changes.map((change) => [change.path, change]) ?? []);
    expect(Object.keys(byPath).sort()).toEqual([
      "holder.apiKey",
      "holder.cookie",
      "holder.credentials",
      "holder.oauth",
      "holder.refreshToken",
      "holder.session",
    ]);
    expect(byPath["holder.apiKey"]).toMatchObject({
      before: { present: true, type: "array", lengthBucket: "1-8" },
      after: { present: true, type: "array", lengthBucket: "1-8" },
    });
    expect(byPath["holder.cookie"]).toMatchObject({ before: { type: "boolean" }, after: { type: "boolean" } });
    // A number keeps no length: a number's size is the number.
    expect(byPath["holder.session"]).toMatchObject({ before: { type: "number" }, after: { type: "number" } });
    expect(byPath["holder.session"]).not.toHaveProperty("before.lengthBucket");
    expect(byPath["holder.credentials"]).toMatchObject({
      before: { type: "object", lengthBucket: "1-8" },
      after: { type: "number" },
    });
    expect(byPath["holder.oauth"]).toMatchObject({
      before: { present: true, type: "null" },
      after: { present: true, type: "object", lengthBucket: "1-8" },
    });
    expect(byPath["holder.refreshToken"]).toMatchObject({
      before: { present: false, type: "absent" },
      after: { present: true, type: "string", lengthBucket: "33+" },
    });
    // None of this says what any value was. The assertion runs over the
    // change records only: the entries around them carry epoch timestamps,
    // whose digits can spell a short sentinel like the 300 below by chance.
    const recorded = JSON.stringify((history.recent() ?? []).map((entry) => entry.changes));
    expect(recorded).not.toContain("300");
    expect(recorded).not.toContain("fake");
    expect(recorded).not.toContain(FAKE.token);
    expect(Object.values(byPath).every((change) => change?.secret === true)).toBe(true);
  });

  it("sorts a length into one of four buckets", () => {
    const dir = tempDir("cleric-settings-history-buckets-");
    const history = new SettingsHistory(dir);
    for (const [length, expected] of [[0, "0"], [1, "1-8"], [8, "1-8"], [9, "9-32"], [32, "9-32"], [33, "33+"]] as const) {
      // A value one character long on both sides would be the same value on the first round.
      history.record({ token: "x".repeat(length + 1) }, { token: "y".repeat(length) });
      const change = history.recent()[0]?.changes[0];
      expect(change?.after, String(length)).toEqual({ present: true, type: "string", lengthBucket: expected });
    }
  });

  it("asks redactDeep which keys are secret-shaped, at any depth of the path, so the two cannot drift apart", () => {
    const keys = [
      "token",
      "accessToken",
      "refresh_token",
      "clientSecret",
      "device_code",
      "api_key",
      "API-KEY",
      "private-key",
      "authorization",
      "cookie",
      "credential",
      "session",
      "sessionId",
      "password",
      "passwd",
      "pwd",
      "secret",
      "twitchOAuth",
      "bearerToken",
      "tokenHolder",
      "twitchChannel",
      "twitchClientId",
      "clientId",
      "channelId",
      "connectionId",
      "model",
      "host",
      "port",
      "soundPath",
      "outputDeviceId",
      "name",
      "key",
    ];
    const dir = tempDir("cleric-settings-history-drift-");
    for (const key of keys) {
      const history = new SettingsHistory(dir);
      // The key is not the leaf here: it names a section, so this asks about a segment of the path.
      history.record({ desk: { [key]: { note: "fake-b" } } }, { desk: { [key]: { note: "fake-a" } } });
      const change = history.recent()[0]?.changes[0];
      const redacted = (redactDeep({ [key]: 0 }) as Record<string, unknown>)[key] === "[redacted]";
      expect(change?.secret === true, key).toBe(redacted);
      if (redacted) {
        expect(change, key).toMatchObject({ path: `desk.${key}.note`, before: { type: "string", lengthBucket: "1-8" } });
      } else {
        expect(change, key).toEqual({ path: `desk.${key}.note`, before: "fake-b", after: "fake-a" });
      }
    }
  });

  it("passes every other value through redactDeep, so a URL keeps only its host and path and free text loses its token", () => {
    const dir = tempDir("cleric-settings-history-redact-");
    const history = new SettingsHistory(dir);
    history.record(
      { relay: `wss://fakeuser:fakepass@relay.example.com:8443/v1/events?token=${FAKE.query}`, note: `Authorization: Bearer ${FAKE.bearer}`, hooks: [] },
      { relay: `https://hooks.example/in?token=${FAKE.query}#fake-fragment`, note: "no secret here", hooks: [{ url: `https://hooks.example/in?token=${FAKE.query}`, secret: FAKE.apiKey }] },
    );

    const changes = history.recent()[0]?.changes ?? [];
    expect(changes.find((change) => change.path === "relay")).toMatchObject({
      before: "relay.example.com:8443/v1/events",
      after: "hooks.example/in",
    });
    expect(changes.find((change) => change.path === "note")).toMatchObject({
      before: "Authorization: Bearer [redacted]",
      after: "no secret here",
    });
    // An array is one leaf, so a secret-shaped key inside it is redactDeep's to redact.
    expect(changes.find((change) => change.path === "hooks")).toMatchObject({
      after: [{ url: "hooks.example/in", secret: "[redacted]" }],
    });
    expect(JSON.stringify(changes)).not.toContain(FAKE.query);
    expect(JSON.stringify(changes)).not.toContain(FAKE.bearer);
    expect(JSON.stringify(changes)).not.toContain(FAKE.apiKey);
    expect(JSON.stringify(changes)).not.toContain("fakepass");
  });

  it("keeps only the fields of a shape when it reads one back, so a value edited into the file is never handed back", () => {
    const dir = tempDir("cleric-settings-history-edited-");
    writeJson(dir, HISTORY_FILE, {
      version: 1,
      entries: [
        {
          at: 5,
          source: "ui",
          // Neither the stored flag nor a stray field decides anything: the path does.
          changes: [
            { path: "relay.token", secret: false, before: { present: true, type: "string", lengthBucket: "1-8", value: FAKE.short }, after: FAKE.token },
            { path: "relay.host", secret: true, before: "relay.example", after: "relay.example" },
          ],
        },
      ],
    });

    const [entry] = reloaded(dir);
    expect(entry?.changes).toEqual([
      // The stray value is described, not dropped and not returned.
      {
        path: "relay.token",
        before: { present: true, type: "string", lengthBucket: "1-8" },
        after: { present: true, type: "string", lengthBucket: "33+" },
        secret: true,
      },
      { path: "relay.host", before: "relay.example", after: "relay.example" },
    ]);
    expect(JSON.stringify(entry)).not.toContain(FAKE.token);
    expect(JSON.stringify(entry)).not.toContain(FAKE.short);
  });

  it("cuts a value past the text limit, marks it, and cuts nothing more when it is read back", async () => {
    const dir = tempDir("cleric-settings-history-long-");
    const long = `${"/fake/folder".repeat(400)}/a`;
    const other = `${"/fake/folder".repeat(400)}/b`;
    const history = new SettingsHistory(dir);
    history.record({ soundPath: long }, { soundPath: other }, "ui");
    await history.settled();

    const cut = history.recent()[0]?.changes[0]?.after;
    expect(cut).toBeTypeOf("string");
    expect((cut as string).length).toBe(SETTINGS_HISTORY_TEXT_MAX);
    expect(cut).not.toBe(other);
    expect(reloaded(dir)).toEqual(history.recent());
  });
});

describe("the history ring when the window moves a lot (#482)", () => {
  // The ring is the subject here, not the disk. A real save follows every record.
  beforeEach(() => {
    setDurablePerformer(async () => undefined);
  });

  /** A change a person made, numbered: a bigger number is a newer entry. */
  function real(history: SettingsHistory, n: number): void {
    history.record({ overlayPort: n }, { overlayPort: n + 1 }, "ui");
  }

  /** A window move, numbered the same way. */
  function move(history: SettingsHistory, n: number): void {
    history.record({ windowBounds: { x: n, y: 0, width: 1280, height: 720 } }, { windowBounds: { x: n + 1, y: 0, width: 1280, height: 720 } });
  }

  /** The port one entry's change says, or null for a window move. */
  function port(entry: SettingsHistoryEntry): number | null {
    return entry.changes.some((change) => change.path === "overlayPort") ? (entry.changes[0]?.after as number) : null;
  }

  function ports(entries: SettingsHistoryEntry[]): (number | null)[] {
    return entries.map(port);
  }

  it("keeps every real change through a flood of window moves past the cap, and lets the oldest moves go", () => {
    expect(SETTINGS_HISTORY_CAP).toBe(1000);
    const history = new SettingsHistory(tempDir("cleric-settings-history-flood-"));
    const changes = 400;
    const moves = SETTINGS_HISTORY_CAP + 200;
    for (let n = 0; n < changes; n += 1) real(history, n);
    for (let n = 0; n < moves; n += 1) {
      move(history, n);
      // Never past the cap, and never held below it while there are entries to show.
      expect(history.recent().length).toBe(Math.min(changes + n + 1, SETTINGS_HISTORY_CAP));
    }

    const kept = history.recent();
    expect(kept).toHaveLength(SETTINGS_HISTORY_CAP);
    expect(kept.filter((entry) => port(entry) !== null).map(port)).toEqual(Array.from({ length: changes }, (_, n) => changes - n));
    // The moves fill the room the changes leave: the 600 newest, and the 600 oldest are the ones that went.
    const movesKept = kept.filter((entry) => port(entry) === null);
    expect(movesKept).toHaveLength(SETTINGS_HISTORY_CAP - changes);
    expect(movesKept.at(-1)?.changes[0]).toEqual({ path: "windowBounds.x", before: 600, after: 601 });
  });

  it("counts an entry that holds a real change among its window moves as a real change", () => {
    const history = new SettingsHistory(tempDir("cleric-settings-history-mixed-"));
    for (let n = 0; n < 10; n += 1) real(history, n);
    history.record({ overlayPort: 100, windowBounds: { x: 1 } }, { overlayPort: 101, windowBounds: { x: 2 } }, "ui");
    // More moves than the ring has room for, all of them newer than every real change.
    for (let n = 0; n < SETTINGS_HISTORY_CAP + 100; n += 1) move(history, n);

    const kept = history.recent();
    expect(kept).toHaveLength(SETTINGS_HISTORY_CAP);
    // Every real change is still there, the one with a window move in it too: an entry with a real change in it is never churn.
    expect(kept.filter((entry) => port(entry) !== null).map(port)).toEqual([101, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(kept.at(-11)?.changes.map((change) => change.path)).toEqual(["overlayPort", "windowBounds.x"]);
  });

  it("still trims a ring of window moves alone at the cap, oldest first, on record and on load", () => {
    const history = new SettingsHistory(tempDir("cleric-settings-history-moves-"));
    for (let n = 0; n < SETTINGS_HISTORY_CAP + 150; n += 1) move(history, n);
    expect(history.recent()).toHaveLength(SETTINGS_HISTORY_CAP);
    expect(history.recent().at(-1)?.changes[0]).toEqual({ path: "windowBounds.x", before: 150, after: 151 });
    expect(history.recent()[0]?.changes[0]).toMatchObject({ after: SETTINGS_HISTORY_CAP + 150 });

    const dir = tempDir("cleric-settings-history-moves-file-");
    writeJson(dir, HISTORY_FILE, {
      version: 1,
      entries: Array.from({ length: SETTINGS_HISTORY_CAP + 150 }, (_, n) => ({
        at: n,
        changes: [{ path: "windowBounds.x", before: n, after: n + 1 }],
      })),
    });
    expect(new SettingsHistory(dir).recent().map((entry) => entry.changes)).toEqual(history.recent().map((entry) => entry.changes));
  });

  it("loads a stored ring over the cap with the same rule, the oldest window moves before any real change", () => {
    const dir = tempDir("cleric-settings-history-load-");
    // A real change and a window move in turn, 600 of each, newest last: 200 more than the ring holds.
    const rows = Array.from({ length: 1200 }, (_, n) =>
      n % 2 === 0
        ? { at: n, source: "ui", changes: [{ path: "overlayPort", before: n / 2, after: n / 2 + 1 }] }
        : { at: n, changes: [{ path: "windowBounds.x", before: n, after: n + 1 }] },
    );
    writeJson(dir, HISTORY_FILE, { version: 1, entries: rows });
    // The 200 oldest moves go, which are the moves among the first 400 rows. Every real change stays, and so does every row after them.
    const expected = Array.from({ length: rows.length }, (_, n) => n)
      .reverse()
      .filter((n) => n % 2 === 0 || n >= 400)
      .map((n) => (n % 2 === 0 ? n / 2 + 1 : null));
    expect(ports(reloaded(dir))).toEqual(expected);

    // Recording the same rows one at a time, as the live ring does, leaves the same entries in the same order.
    const live = new SettingsHistory(tempDir("cleric-settings-history-load-live-"));
    for (let n = 0; n < rows.length; n += 1) {
      if (n % 2 === 0) real(live, n / 2);
      else move(live, (n - 1) / 2);
    }
    expect(ports(live.recent())).toEqual(ports(reloaded(dir)));

    // With no move left to give, the oldest real changes go as before: of 50 moves and 1,100 changes, all 50 moves go and then the 100 oldest changes.
    const late = tempDir("cleric-settings-history-load-late-");
    writeJson(late, HISTORY_FILE, {
      version: 1,
      entries: [
        ...Array.from({ length: 50 }, (_, n) => ({ at: n, changes: [{ path: "windowBounds.x", before: n, after: n + 1 }] })),
        ...Array.from({ length: 1100 }, (_, n) => ({ at: 50 + n, source: "ui", changes: [{ path: "overlayPort", before: n, after: n + 1 }] })),
      ],
    });
    expect(ports(reloaded(late))).toEqual(Array.from({ length: 1000 }, (_, n) => 1100 - n));
  });

  it("hands a burst of saves to the save queue as one write, not one each", async () => {
    const dir = tempDir("cleric-settings-history-burst-");
    let historyWrites = 0;
    setDurablePerformer(async (request) => {
      if (request.file.endsWith(HISTORY_FILE)) historyWrites += 1;
    });
    const store = new SettingsStore(dir);
    store.load();
    // Fifty window moves before the event loop turns, the way a drag across the desk arrives.
    for (let n = 0; n < 50; n += 1) void store.update({ windowBounds: { x: n, y: 0, width: 1280, height: 720 } });
    await store.history.settled();
    await flushDurableWrites();
    expect(store.history.recent()).toHaveLength(50);
    // The ring is in memory whole, and the queue wrote its last state once.
    expect(historyWrites).toBe(1);
  });
});

describe("the history file itself (#482)", () => {
  it("is written at mode 0600, as version 1 with the oldest entry first, and reads back the same", async () => {
    const dir = tempDir("cleric-settings-history-file-");
    const store = new SettingsStore(dir);
    await store.update({ appearance: "light" });
    await store.update({ overlayPort: 4800 });
    await store.history.settled();

    const file = historyFile(dir);
    expectPrivateMode(file, 0o600);
    const saved = JSON.parse(fs.readFileSync(file, "utf8")) as { version: number; entries: SettingsHistoryEntry[] };
    expect(saved.version).toBe(1);
    expect(Object.keys(saved).sort()).toEqual(["entries", "version"]);
    expect(paths(saved.entries[0] ?? ({} as SettingsHistoryEntry))).toEqual(["appearance"]);
    expect(paths(saved.entries[1] ?? ({} as SettingsHistoryEntry))).toEqual(["overlayPort"]);
    expect(saved.entries.map((entry) => entry.source)).toEqual(["app", "app"]);
    expect(Number.isFinite(saved.entries[0]?.at)).toBe(true);
    // Newest first from the ring, oldest first in the file, and nothing lost on the way.
    expect(reloaded(dir)).toEqual([...saved.entries].reverse());
    expect(store.history.recent()).toEqual(reloaded(dir));
  });

  it("loads a version 1 file written without the newer fields and loses nothing", async () => {
    const dir = tempDir("cleric-settings-history-old-");
    // An entry as an older build would have written it: no source, and no
    // optional field on a change.
    const entries = [
      { at: 1_700_000_000_000, changes: [{ path: "overlayPort", before: 4777, after: 4800 }] },
      { at: 1_700_000_000_001, changes: [{ path: "nav.onStream", before: "events", after: "chat" }] },
    ];
    writeJson(dir, HISTORY_FILE, { version: 1, entries });

    const history = new SettingsHistory(dir);
    const loaded = history.recent();
    expect(loaded).toEqual([...entries].reverse());
    // Nothing new was invented for an old row.
    expect(Object.keys(loaded[0] ?? {}).sort()).toEqual(["at", "changes"]);
    expect(Object.keys(loaded[1]?.changes[0] ?? {}).sort()).toEqual(["after", "before", "path"]);

    // A new entry is added beside them, and the old rows are written back as they were.
    const store = new SettingsStore(dir);
    await store.update({ appearance: "light" });
    await store.history.settled();
    const saved = JSON.parse(fs.readFileSync(historyFile(dir), "utf8")) as { entries: SettingsHistoryEntry[] };
    expect(saved.entries.slice(0, 2)).toEqual(entries);
    expect(saved.entries[2]?.source).toBe("app");
    expect(saved.entries[2]?.changes).toEqual([{ path: "appearance", before: "dark", after: "light" }]);
  });

  it("drops a row that is not usable and keeps the rest of the file", () => {
    const dir = tempDir("cleric-settings-history-usable-");
    const good = { at: 3, source: "ui", changes: [{ path: "overlayPort", before: 4777, after: 4800 }] };
    writeJson(dir, HISTORY_FILE, {
      version: 1,
      entries: [
        { at: 1, source: "root", changes: [{ path: "appearance", before: "dark", after: "light" }] },
        { at: 2, changes: [{ path: "overlayPort" }] },
        { at: "not a number", changes: [{ path: "overlayPort", before: 1, after: 2 }] },
        { at: 4, changes: "not a list" },
        null,
        { at: 5, changes: [{ path: "", before: 1, after: 2 }, { path: "nav.onStream", before: "events", after: "chat" }] },
        good,
      ],
    });
    const loaded = reloaded(dir);
    // The rows that stay keep the order of the file, newest last, whatever their own times say.
    expect(loaded).toEqual([
      good,
      { at: 5, changes: [{ path: "nav.onStream", before: "events", after: "chat" }] },
      { at: 0, changes: [{ path: "overlayPort", before: 1, after: 2 }] },
      { at: 1, changes: [{ path: "appearance", before: "dark", after: "light" }] },
    ]);
    // A source that is not one of the three reads as none, which is the app's own change.
    expect(loaded.map((entry) => entry.source)).toEqual(["ui", undefined, undefined, undefined]);
  });

  it("starts empty on a file it cannot read as a version 1 ring, and records from there", async () => {
    for (const text of ["{ not json", '{"version":2,"entries":[]}', '{"entries":[]}', "[]", '{"version":1,"entries":{}}']) {
      const dir = tempDir("cleric-settings-history-unreadable-");
      fs.writeFileSync(historyFile(dir), text);
      const history = new SettingsHistory(dir);
      expect(history.recent(), text).toEqual([]);

      history.record({ overlayPort: 4777 }, { overlayPort: 4800 }, "ui");
      await history.settled();
      expect(paths(reloaded(dir)[0] ?? ({} as SettingsHistoryEntry))).toEqual(["overlayPort"]);
    }
  });

  it("knows which paths are window and navigation churn, and nothing else", () => {
    for (const path of ["windowBounds", "windowBounds.x", "windowBounds.height", "nav", "nav.onStream", "nav.voiceTab"]) {
      expect(isChurnChange(path), path).toBe(true);
    }
    for (const path of ["", "window", "windowBoundsExtra", "navy", "navOther.page", "appearance", "overlayPort", "dashboardLayout.order"]) {
      expect(isChurnChange(path), path).toBe(false);
    }
  });
});

describe("a broken history never fails or holds up a settings save (#482)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("saves settings when the history file cannot be written, and keeps saving after", async () => {
    const dir = settledDir();
    // A folder where the file should be: no write can land there.
    fs.mkdirSync(historyFile(dir));
    const store = new SettingsStore(dir);

    const saved = await store.update({ appearance: "light" });
    expect(saved.appearance).toBe("light");
    await expect(store.history.settled()).resolves.toBeUndefined();
    expect(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).appearance).toBe("light");

    const again = await store.update({ overlayPort: 4800 });
    expect(again.overlayPort).toBe(4800);
    await store.history.settled();
    expect(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).overlayPort).toBe(4800);
    // The ring still holds both, for as long as the file cannot take them.
    expect(store.history.recent().map(paths)).toEqual([["overlayPort"], ["appearance"]]);
  });

  it("saves settings when recording itself throws", async () => {
    const dir = settledDir();
    const store = new SettingsStore(dir);
    vi.spyOn(store.history, "record").mockImplementation(() => {
      throw new Error("fake broken history");
    });

    const saved = await store.update({ appearance: "light" });
    expect(saved.appearance).toBe("light");
    await flushDurableWrites();
    expect(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).appearance).toBe("light");
    expect(store.history.recent()).toEqual([]);
  });

  it("does not wait for the history file to be written before it answers the save", async () => {
    const dir = settledDir();
    // The disk lets the history write go when this says so, and not before.
    const disk: { release: (() => void) | null } = { release: null };
    setDurablePerformer(async (request) => {
      if (!request.file.endsWith(HISTORY_FILE)) {
        await writeAtomically(request.file, request.data);
        return;
      }
      await new Promise<void>((resolve) => {
        disk.release = resolve;
      });
      await writeAtomically(request.file, request.data);
    });
    const store = new SettingsStore(dir);
    try {
      const saved = await store.update({ appearance: "light" });
      expect(saved.appearance).toBe("light");
      await new Promise((resolve) => setTimeout(resolve, 0));
      // The history write is still waiting on the disk, and the save did not wait with it.
      expect(disk.release).toBeTypeOf("function");
      expect(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).appearance).toBe("light");
    } finally {
      disk.release?.();
      await flushDurableWrites();
    }
    expect(reloaded(dir)).toHaveLength(1);
  });

  it("goes on recording after a write of the history file fails", async () => {
    const dir = settledDir();
    let historyWrites = 0;
    setDurablePerformer(async (request) => {
      if (!request.file.endsWith(HISTORY_FILE)) {
        await writeAtomically(request.file, request.data);
        return;
      }
      historyWrites += 1;
      if (historyWrites === 1) throw new Error("fake disk full");
      await writeAtomically(request.file, request.data);
    });
    const store = new SettingsStore(dir);

    await store.update({ appearance: "light" });
    await store.history.settled();
    await store.update({ overlayPort: 4800 });
    await store.history.settled();

    expect(historyWrites).toBe(2);
    expect(reloaded(dir).map(paths)).toEqual([["overlayPort"], ["appearance"]]);
  });
});
