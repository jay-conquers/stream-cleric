import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatBus } from "../src/main/chat-bus";
import { buildChatOverlayPage } from "../src/main/chat/page";
import { DeskHost } from "../src/main/desk-host";
import { Logger } from "../src/shared/logger";
import { OverlayLayouts, readOverlayLayout } from "../src/main/overlay-layout";
import { ObsClient, type ObsWire, type ObsWireEvent } from "../src/main/obs/client";
import { loadObsConnection, saveObsConnection } from "../src/main/obs/file";
import { obsAuthentication, OBS_OPCODE } from "../src/main/obs/protocol";
import { buildCombinedOverlay } from "../src/main/redeems/combined-overlay";
import { applyPageTickets } from "../src/main/overlay-documents";
import { buildAlertsPage } from "../src/main/redeems/overlay-page";
import { OverlayServer } from "../src/main/server";
import { SettingsStore } from "../src/main/settings";
import { ChatOverlayEngine } from "../src/main/stages/chat";
import type { AppContext } from "../src/main/stages/types";
import { normalizeChatOverlayFile } from "../src/shared/chat-overlay";
import { ConfigGuard } from "../src/shared/config-guard";
import {
  OBS_EVENT_SUBSCRIPTIONS,
  audioOwnerIds,
  defaultObsConnection,
  obsBackoffMs,
  obsHostAllowed,
  obsWebSocketUrl,
  parseObsPort,
  publicObsConnection,
  type ObsStreamSample,
} from "../src/shared/obs-connection";
import {
  MAX_LAYOUTS,
  buildAdoptedLayout,
  crossingWidgets,
  duplicateLayout,
  resolveLayout,
  type LayoutWidget,
} from "../src/shared/overlay-layout";
import { ObsConnectionForm } from "../src/renderer/components/ObsConnectionForm";
import { OverlayScenePanel } from "../src/renderer/components/OverlayScenePanel";
import { normalizeBuiltinTts } from "../src/shared/tts-builtin";
import { expectPrivateMode } from "./expect-mode";
import { tempDir } from "./helpers/tmp";
import { testAuth, testSigner, TEST_ROOT_SECRET, stripPageTickets } from "./helpers/overlay-auth";

const authSigner = testSigner();

const VERSION = "0.18.0";
const LIVE = "11111111-1111-4111-8111-111111111111";
const BRB = "22222222-2222-4222-8222-222222222222";
const AUTH = "trlAhw9MKtsGnmHe6azyRJc41cvO2qpeOVpVI49ldqA=";

describe("obs-websocket protocol", () => {
  it("builds the v5 authentication secret and subscribes to general, scene, and output events", () => {
    expect(obsAuthentication("secret", "PZJ5dVqT", "abc123")).toBe(AUTH);
    expect(OBS_EVENT_SUBSCRIPTIONS).toBe(69);
    expect(obsBackoffMs(0)).toBe(1000);
    expect(obsBackoffMs(1)).toBe(2000);
    expect(obsBackoffMs(2)).toBe(4000);
    expect(obsBackoffMs(3)).toBe(8000);
    expect(obsBackoffMs(4)).toBe(16000);
    expect(obsBackoffMs(5)).toBe(30000);
    expect(obsBackoffMs(99)).toBe(30000);
    expect(obsHostAllowed("127.0.0.1", false)).toBe(true);
    expect(obsHostAllowed("LOCALHOST", false)).toBe(true);
    expect(obsHostAllowed("[::1]", false)).toBe(true);
    expect(obsHostAllowed("10.1.2.3", false)).toBe(false);
    expect(obsHostAllowed("10.1.2.3", true)).toBe(true);
    expect(obsWebSocketUrl("127.0.0.1", 4455)).toBe("ws://127.0.0.1:4455");
    expect(obsWebSocketUrl("::1", 4455)).toBe("ws://[::1]:4455");
    expect(defaultObsConnection()).toEqual({
      host: "127.0.0.1",
      port: 4455,
      password: "",
      connect: false,
      allowRemote: false,
    });
  });

  it("accepts only an integer OBS port from 1 to 65535, matching the file parser and save path", () => {
    expect(parseObsPort("4455")).toBe(4455);
    expect(parseObsPort(" 4455 ")).toBe(4455);
    expect(parseObsPort("1")).toBe(1);
    expect(parseObsPort("65535")).toBe(65535);
    expect(parseObsPort(4455)).toBe(4455);
    // The form used to send any integer through, and the save path threw for
    // out-of-range values; both paths now share the same 1..65535 rule.
    expect(parseObsPort("0")).toBeUndefined();
    expect(parseObsPort("65536")).toBeUndefined();
    expect(parseObsPort("99999")).toBeUndefined();
    expect(parseObsPort("abc")).toBeUndefined();
    expect(parseObsPort("")).toBeUndefined();
    expect(parseObsPort("4455.5")).toBeUndefined();
  });

  it("pins the v5 opcode map OBS documents, so an edit cannot silently renumber it", () => {
    // A wrong opcode is not a subtle bug: OBS closes with 4006 "Unknown
    // OpCode: N" the first time it sees one (#547).
    expect(OBS_OPCODE).toEqual({
      hello: 0,
      identify: 1,
      identified: 2,
      event: 5,
      request: 6,
      requestResponse: 7,
    });
    expect(OBS_OPCODE.identify).toBe(1);
    expect(OBS_OPCODE.event).toBe(5);
    expect(OBS_OPCODE.request).toBe(6);
    expect(OBS_OPCODE.requestResponse).toBe(7);
  });

  it("follows the program scene, ignores the preview, and leaves the layout file alone when the socket closes", async () => {
    const dir = tempDir("cleric-obs-");
    const guard = new ConfigGuard();
    const { layouts } = harness(dir, guard);
    await layouts.adopt("default");
    const copied = await layouts.copyLayout();
    const copyId = copied.layouts.find((layout) => layout.id !== "main")?.id ?? "";
    await layouts.saveScenes({
      map: [{ sceneUuid: LIVE, sceneName: "Live", layoutId: copyId }, { sceneUuid: BRB, sceneName: "BRB", layoutId: "main" }],
    });
    const before = fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8");
    const programs: string[] = [];
    const writes: Promise<unknown>[] = [];
    const notices: string[] = [];
    const studios: boolean[] = [];
    const sceneLists: number[] = [];
    const renames: string[] = [];
    const connections: boolean[] = [];
    const delays: number[] = [];
    const pending: { fn: (() => void) | null } = { fn: null };
    const sockets: FakeSocket[] = [];
    const client = new ObsClient({
      load: () => ({ host: "127.0.0.1", port: 4455, password: "secret", connect: true, allowRemote: false }),
      open: (url) => {
        expect(url).toBe("ws://127.0.0.1:4455");
        const socket = new FakeSocket((fake, message) => {
          const auth = message.d?.authentication;
          if (auth !== AUTH) {
            fake.close();
            return;
          }
          fake.receive({ op: 2, d: { negotiatedRpcVersion: 1 } });
        });
        sockets.push(socket);
        return socket;
      },
      log: logSink(),
      onProgram: (scene) => {
        programs.push(scene.sceneUuid);
        writes.push(layouts.applyProgramScene(scene));
      },
      onScenes: (scenes) => sceneLists.push(scenes.length),
      onStudio: (enabled) => studios.push(enabled),
      onConnection: (connected) => connections.push(connected),
      onNotice: (notice) => notices.push(notice),
      onRename: (sceneUuid, sceneName) => {
        renames.push(`${sceneUuid}:${sceneName}`);
        writes.push(layouts.renameScene(sceneUuid, sceneName));
      },
      schedule: (fn, ms) => {
        delays.push(ms);
        pending.fn = fn;
        return { cancel: () => { pending.fn = null; } };
      },
    });
    client.start();
    const socket = sockets[0];
    if (!socket) throw new Error("missing socket");
    socket.receive({
      op: 0,
      d: { rpcVersion: 1, authentication: { challenge: "abc123", salt: "PZJ5dVqT" } },
    });
    const sent = JSON.stringify(socket.sent);
    expect(sent).not.toContain("secret");
    expect(sent).not.toContain("SetCurrentProgramScene");
    expect(sent).toContain("GetStreamStatus");
    expect(sent).toContain("GetRecordStatus");
    const identify = socket.sent.find((message) => message.op === 1);
    expect(identify?.d).toMatchObject({ rpcVersion: 1, authentication: AUTH, eventSubscriptions: 69 });
    expect(socket.sent.filter((message) => message.op === 6).map((message) => message.d?.requestType)).toEqual([
      "GetStudioModeEnabled",
      "GetSceneList",
      "GetCurrentProgramScene",
      "GetStreamStatus",
      "GetRecordStatus",
    ]);
    await Promise.all(writes);
    expect(programs).toEqual([LIVE]);
    expect(studios).toEqual([true]);
    expect(sceneLists).toEqual([2]);
    expect(connections).toEqual([true]);
    expect(notices).toEqual([""]);
    expect(readActive(dir, guard)).toBe(copyId);

    socket.receive({ op: 5, d: { eventType: "CurrentPreviewSceneChanged", eventData: { sceneName: "BRB", sceneUuid: BRB } } });
    socket.receive({ op: 5, d: { eventType: "StudioModeStateChanged", eventData: { studioModeEnabled: false } } });
    await Promise.all(writes);
    expect(programs).toEqual([LIVE]);
    expect(client.studioMode).toBe(false);
    expect(readActive(dir, guard)).toBe(copyId);

    socket.receive({ op: 5, d: { eventType: "CurrentProgramSceneChanged", eventData: { sceneName: "BRB", sceneUuid: BRB } } });
    await Promise.all(writes);
    expect(programs).toEqual([LIVE, BRB]);
    expect(readActive(dir, guard)).toBe("main");
    socket.receive({ op: 5, d: { eventType: "SceneNameChanged", eventData: { sceneUuid: BRB, sceneName: "Be right back" } } });
    await Promise.all(writes);
    expect(renames).toEqual([`${BRB}:Be right back`]);
    const renamed = readOverlayLayout(dir, guard);
    expect(renamed.status).toBe("ready");
    if (renamed.status === "ready") {
      expect(renamed.file.scenes.map.find((row) => row.sceneUuid === BRB)?.sceneName).toBe("Be right back");
    }

    socket.receive({ op: 5, d: { eventType: "SceneListChanged", eventData: { scenes: [{ sceneName: "Live", sceneUuid: LIVE }] } } });
    expect(programs).toEqual([LIVE, BRB]);
    expect(client.scenes).toEqual([{ sceneName: "Live", sceneUuid: LIVE }]);

    socket.close();
    socket.receive({ op: 5, d: { eventType: "CurrentProgramSceneChanged", eventData: { sceneName: "Live", sceneUuid: LIVE } } });
    expect(programs).toEqual([LIVE, BRB]);
    expect(readActive(dir, guard)).toBe("main");
    expect(delays).toEqual([1000]);
    expect(connections.at(-1)).toBe(false);
    pending.fn?.();
    expect(sockets).toHaveLength(2);
    sockets[1]?.close();
    expect(delays).toEqual([1000, 2000]);
    expect(programs).toEqual([LIVE, BRB]);
    const scheduled = pending.fn;
    client.stop();
    scheduled?.();
    expect(sockets).toHaveLength(2);
    expect(fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8")).not.toBe(before);
    expect(fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8")).not.toContain("secret");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("reports a stream or recording from GetStreamStatus and GetRecordStatus, then clears it when the socket closes", () => {
    const outputs: Array<{ streaming: boolean; recording: boolean } | null> = [];
    const sockets: FakeSocket[] = [];
    const client = new ObsClient({
      load: () => ({ host: "127.0.0.1", port: 4455, password: "", connect: true, allowRemote: false }),
      open: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      log: logSink(),
      onProgram: () => undefined,
      onScenes: () => undefined,
      onStudio: () => undefined,
      onConnection: () => undefined,
      onNotice: () => undefined,
      onRename: () => undefined,
      onOutput: (output) => outputs.push(output),
    });
    client.start();
    const socket = sockets[0];
    if (!socket) throw new Error("missing socket");
    socket.receive({ op: 0, d: { rpcVersion: 1 } });
    socket.receive({ op: 2, d: { negotiatedRpcVersion: 1 } });
    expect(JSON.stringify(socket.sent)).not.toContain("SetCurrentProgramScene");
    const stream = socket.sent.find((message) => message.op === 6 && message.d?.requestType === "GetStreamStatus");
    const record = socket.sent.find((message) => message.op === 6 && message.d?.requestType === "GetRecordStatus");
    socket.receive({
      op: 7,
      d: {
        requestType: "GetStreamStatus",
        requestId: stream?.d?.requestId,
        requestStatus: { result: true, code: 100 },
        responseData: { outputActive: true },
      },
    });
    expect(outputs.at(-1)).toEqual({ streaming: true, recording: false });
    socket.receive({
      op: 7,
      d: {
        requestType: "GetRecordStatus",
        requestId: record?.d?.requestId,
        requestStatus: { result: true, code: 100 },
        responseData: { outputActive: false, outputPaused: true },
      },
    });
    expect(outputs.at(-1)).toEqual({ streaming: true, recording: true });
    socket.receive({
      op: 5,
      d: { eventType: "StreamStateChanged", eventData: { outputActive: false, outputState: "OBS_WEBSOCKET_OUTPUT_STOPPED" } },
    });
    expect(outputs.at(-1)).toEqual({ streaming: false, recording: true });
    socket.receive({
      op: 5,
      d: { eventType: "RecordStateChanged", eventData: { outputActive: false, outputState: "OBS_WEBSOCKET_OUTPUT_STOPPED" } },
    });
    expect(outputs.at(-1)).toEqual({ streaming: false, recording: false });
    socket.receive({
      op: 7,
      d: {
        requestType: "GetStreamStatus",
        requestId: stream?.d?.requestId,
        requestStatus: { result: true, code: 100 },
        responseData: { outputActive: false, outputReconnecting: true },
      },
    });
    expect(outputs.at(-1)).toEqual({ streaming: true, recording: false });
    socket.receive({ op: 5, d: { eventType: "StreamStateChanged", eventData: {} } });
    expect(outputs.at(-1)).toEqual({ streaming: true, recording: false });
    socket.receive({
      op: 5,
      d: { eventType: "StreamStateChanged", eventData: { outputState: "OBS_WEBSOCKET_OUTPUT_RECONNECTED" } },
    });
    expect(outputs.at(-1)).toEqual({ streaming: true, recording: false });
    socket.receive({ op: 5, d: { eventType: "RecordStateChanged", eventData: {} } });
    expect(outputs.at(-1)).toEqual({ streaming: true, recording: false });
    socket.receive({
      op: 7,
      d: {
        requestType: "GetStreamStatus",
        requestId: stream?.d?.requestId,
        requestStatus: { result: true, code: 100 },
        responseData: {},
      },
    });
    expect(outputs.at(-1)).toEqual({ streaming: true, recording: false });
    socket.close();
    expect(outputs.at(-1)).toBeNull();
    client.stop();
  });

  it("surfaces a stopped recording's outputPath, and null when OBS names none", () => {
    const starts: number[] = [];
    const stopped: Array<string | null> = [];
    const sockets: FakeSocket[] = [];
    const client = new ObsClient({
      load: () => ({ host: "127.0.0.1", port: 4455, password: "", connect: true, allowRemote: false }),
      open: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      log: logSink(),
      onProgram: () => undefined,
      onScenes: () => undefined,
      onStudio: () => undefined,
      onConnection: () => undefined,
      onNotice: () => undefined,
      onRename: () => undefined,
      onRecordStarted: () => starts.push(1),
      onRecordStopped: (outputPath) => stopped.push(outputPath),
    });
    client.start();
    const socket = sockets[0];
    if (!socket) throw new Error("missing socket");
    socket.receive({ op: 0, d: { rpcVersion: 1 } });
    socket.receive({ op: 2, d: { negotiatedRpcVersion: 1 } });
    socket.receive({
      op: 5,
      d: { eventType: "RecordStateChanged", eventData: { outputActive: true, outputState: "OBS_WEBSOCKET_OUTPUT_STARTED" } },
    });
    expect(starts).toHaveLength(1);
    socket.receive({
      op: 5,
      d: { eventType: "RecordStateChanged", eventData: { outputActive: false, outputState: "OBS_WEBSOCKET_OUTPUT_STOPPING" } },
    });
    expect(stopped).toEqual([]);
    socket.receive({
      op: 5,
      d: {
        eventType: "RecordStateChanged",
        eventData: { outputActive: false, outputState: "OBS_WEBSOCKET_OUTPUT_STOPPED", outputPath: "/tmp/capture.mkv" },
      },
    });
    expect(stopped).toEqual(["/tmp/capture.mkv"]);
    socket.receive({
      op: 5,
      d: { eventType: "RecordStateChanged", eventData: { outputActive: true, outputState: "OBS_WEBSOCKET_OUTPUT_STARTED" } },
    });
    expect(starts).toHaveLength(2);
    socket.receive({
      op: 5,
      d: { eventType: "RecordStateChanged", eventData: { outputActive: false, outputState: "OBS_WEBSOCKET_OUTPUT_STOPPED" } },
    });
    expect(stopped).toEqual(["/tmp/capture.mkv", null]);
    client.stop();
  });

  it("does not open a socket until Connect is on, and a rejected password does not rewrite the layout", () => {
    const dir = tempDir("cleric-obs-reject-");
    fs.writeFileSync(path.join(dir, "overlay-layout.json"), "{\"version\":1,\"keep\":true}\n");
    const before = fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8");
    const opened: string[] = [];
    const programs: string[] = [];
    const notices: string[] = [];
    const client = new ObsClient({
      load: () => ({ host: "10.1.2.3", port: 4455, password: "nope", connect: true, allowRemote: false }),
      open: (url) => {
        opened.push(url);
        return new FakeSocket();
      },
      log: logSink(),
      onProgram: (scene) => programs.push(scene.sceneName),
      onScenes: () => undefined,
      onStudio: () => undefined,
      onConnection: () => undefined,
      onNotice: (notice) => notices.push(notice),
      onRename: () => undefined,
      schedule: () => ({ cancel: () => undefined }),
    });
    client.start();
    expect(opened).toEqual([]);
    expect(notices.at(-1)).toMatch(/Allow a host/);
    expect(programs).toEqual([]);
    client.stop();

    const delays: number[] = [];
    const rejectedLogs: LogLine[] = [];
    const held: { socket: FakeSocket | null } = { socket: null };
    const rejected = new ObsClient({
      load: () => ({ host: "127.0.0.1", port: 4455, password: "nope", connect: true, allowRemote: false }),
      open: () => {
        const socket = new FakeSocket((fake) => fake.close());
        held.socket = socket;
        return socket;
      },
      log: logSink(rejectedLogs),
      onProgram: (scene) => programs.push(scene.sceneName),
      onScenes: () => undefined,
      onStudio: () => undefined,
      onConnection: () => undefined,
      onNotice: () => undefined,
      onRename: () => undefined,
      schedule: (_fn, ms) => {
        delays.push(ms);
        return { cancel: () => undefined };
      },
    });
    rejected.start();
    held.socket?.receive({ op: 0, d: { authentication: { challenge: "abc123", salt: "PZJ5dVqT" } } });
    expect(programs).toEqual([]);
    expect(delays).toEqual([1000]);
    expect(rejectedLogs.map((line) => line.message)).toEqual([
      "obs connection attempt",
      "obs connection closed before identifying",
    ]);
    expect(rejectedLogs[1]?.extra).toMatchObject({ attempt: 1, retryMs: 1000 });
    expect(JSON.stringify(rejectedLogs)).not.toContain("nope");
    expect(JSON.stringify(held.socket?.sent ?? [])).not.toContain("nope");
    expect(JSON.stringify(held.socket?.sent ?? [])).not.toContain("SetCurrentProgramScene");
    rejected.stop();
    expect(fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8")).toBe(before);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("stays connected to a server that enforces OBS's own opcode rules (#547)", () => {
    const server = new ObsServerSocket();
    const programs: string[] = [];
    const connections: boolean[] = [];
    const logs: LogLine[] = [];
    const delays: number[] = [];
    const client = new ObsClient({
      load: () => ({ host: "127.0.0.1", port: 4455, password: "", connect: true, allowRemote: false }),
      open: () => server,
      log: logSink(logs),
      onProgram: (scene) => programs.push(scene.sceneUuid),
      onScenes: () => undefined,
      onStudio: () => undefined,
      onConnection: (connected) => connections.push(connected),
      onNotice: () => undefined,
      onRename: () => undefined,
      schedule: (_fn, ms) => {
        delays.push(ms);
        return { cancel: () => undefined };
      },
    });
    client.start();
    server.receive({ op: 0, d: { rpcVersion: 1 } });

    // The handshake completed and the server never refused a message: every
    // request after Identify left as op 6 (Request), not op 5.
    expect(server.closes).toEqual([]);
    expect(client.connected).toBe(true);
    expect(connections).toEqual([true]);
    expect(server.sent.filter((message) => message.op === 6)).toHaveLength(5);
    expect(server.sent.filter((message) => message.op !== 1).every((message) => message.op === 6)).toBe(true);
    expect(JSON.stringify(server.sent)).not.toContain("SetCurrentProgramScene");

    // A RequestResponse (op 7) reached the response handler.
    expect(client.studioMode).toBe(true);
    expect(client.scenes).toEqual([
      { sceneName: "Live", sceneUuid: LIVE },
      { sceneName: "BRB", sceneUuid: BRB },
    ]);
    expect(programs).toEqual([LIVE]);

    // An Event (op 5) reached the event handler.
    server.receive({
      op: 5,
      d: { eventType: "CurrentProgramSceneChanged", eventData: { sceneName: "BRB", sceneUuid: BRB } },
    });
    expect(programs).toEqual([LIVE, BRB]);

    // Still connected: the server closed nothing and no retry was scheduled.
    expect(server.closes).toEqual([]);
    expect(client.connected).toBe(true);
    expect(connections).toEqual([true]);
    expect(delays).toEqual([]);
    expect(logs.map((line) => line.message)).toEqual([
      "obs connection attempt",
      "obs connection identified",
    ]);
    client.stop();
  });

  it("logs a dial the socket factory could not open, without the password", () => {
    const logs: LogLine[] = [];
    const client = new ObsClient({
      load: () => ({ host: "127.0.0.1", port: 4455, password: "hunter2-obs", connect: true, allowRemote: false }),
      open: () => {
        throw new Error("connect ECONNREFUSED 127.0.0.1:4455");
      },
      log: logSink(logs),
      onProgram: () => undefined,
      onScenes: () => undefined,
      onStudio: () => undefined,
      onConnection: () => undefined,
      onNotice: () => undefined,
      onRename: () => undefined,
      schedule: () => ({ cancel: () => undefined }),
    });
    client.start();
    expect(logs.map((line) => line.message)).toEqual([
      "obs connection attempt",
      "obs socket could not be opened",
    ]);
    expect(logs[0]?.extra).toEqual({ host: "127.0.0.1", port: 4455 });
    expect(logs[1]?.extra).toMatchObject({
      error: "Error",
      message: "connect ECONNREFUSED 127.0.0.1:4455",
      attempt: 1,
      retryMs: 1000,
    });
    expect(JSON.stringify(logs)).not.toContain("hunter2-obs");
    client.stop();
  });

  it("logs an identified connection closing, with the code OBS sent and the retry it scheduled, without the password", () => {
    const logs: LogLine[] = [];
    const sockets: FakeSocket[] = [];
    const delays: number[] = [];
    const client = new ObsClient({
      load: () => ({ host: "127.0.0.1", port: 4455, password: "hunter2-obs", connect: true, allowRemote: false }),
      open: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      log: logSink(logs),
      onProgram: () => undefined,
      onScenes: () => undefined,
      onStudio: () => undefined,
      onConnection: () => undefined,
      onNotice: () => undefined,
      onRename: () => undefined,
      schedule: (_fn, ms) => {
        delays.push(ms);
        return { cancel: () => undefined };
      },
    });
    client.start();
    const socket = sockets[0];
    if (!socket) throw new Error("missing socket");
    socket.receive({ op: 0, d: { rpcVersion: 1 } });
    socket.receive({ op: 2, d: { negotiatedRpcVersion: 1 } });
    expect(logs.map((line) => line.message)).toEqual([
      "obs connection attempt",
      "obs connection identified",
    ]);
    socket.closeWith({ code: 4006, reason: "Unknown OpCode: 5" });
    expect(logs.at(-1)?.message).toBe("obs connection closed after identifying");
    expect(logs.at(-1)?.extra).toMatchObject({
      code: 4006,
      reason: "Unknown OpCode: 5",
      attempt: 1,
      retryMs: 1000,
    });
    expect(delays).toEqual([1000]);
    expect(JSON.stringify(logs)).not.toContain("hunter2-obs");
    client.stop();
  });
});

describe("obs password file", () => {
  it("keeps the password in obs-websocket.json and out of the public view", async () => {
    const dir = tempDir("cleric-obs-file-");
    const guard = new ConfigGuard();
    expect(loadObsConnection(dir, guard).connect).toBe(false);
    const saved = await saveObsConnection(dir, { password: "secret-obs", port: 4455 }, guard);
    expect(saved.password).toBe("secret-obs");
    expect(saved.connect).toBe(false);
    const file = path.join(dir, "obs-websocket.json");
    expectPrivateMode(file, 0o600);
    expect(fs.readFileSync(file, "utf8")).toContain("secret-obs");
    const again = await saveObsConnection(dir, { password: "" }, guard);
    expect(again.password).toBe("secret-obs");
    const view = publicObsConnection(again, { connected: false, studioMode: false, scenes: [], notice: "" });
    expect(view.hasPassword).toBe(true);
    expect(Object.hasOwn(view, "password")).toBe(false);
    expect(JSON.stringify(view)).not.toContain("secret-obs");
    await expect(saveObsConnection(dir, { host: "10.1.2.3" }, guard)).rejects.toThrow(/Allow a host/);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).host).toBe("127.0.0.1");
    await expect(saveObsConnection(dir, { port: 0 }, guard)).rejects.toThrow(/1 to 65535/);
    const remote = await saveObsConnection(dir, { host: "10.1.2.3", allowRemote: true, connect: false }, guard);
    expect(remote).toMatchObject({ host: "10.1.2.3", allowRemote: true, connect: false, password: "secret-obs" });
    expect(fs.existsSync(path.join(dir, "overlay-layout.json"))).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("layout copies and shared positions", () => {
  it("duplicates a layout without changing the active one, and a widget in both layouts does not fade", () => {
    const file = buildAdoptedLayout({
      presetId: "default",
      chatRect: { left: 1632, top: 0, width: 288, height: 1080 },
      cardX: 50,
      cardY: 8,
      cardWidth: 70,
    });
    const localId = "33333333-3333-4333-8333-333333333333";
    file.layouts[0]?.widgets.push(label(localId));
    const copy = duplicateLayout(file, "main", "brb");
    expect(copy.activeId).toBe("main");
    expect(copy.layouts.map((layout) => layout.id)).toEqual(["main", "brb"]);
    const duplicated = copy.layouts[1];
    expect(duplicated?.name).toBe("Main copy");
    expect(duplicated?.sharedIds).toEqual(file.layouts[0]?.sharedIds);
    expect(duplicated?.widgets).toHaveLength(1);
    expect(duplicated?.widgets[0]?.id).not.toBe(localId);
    expect(duplicated?.widgets[0]?.type).toBe("builtin.label");
    const full = structuredClone(file);
    while (full.layouts.length < MAX_LAYOUTS) {
      full.layouts.push({ ...full.layouts[0], id: `l${full.layouts.length}`, widgets: [], sharedIds: [], overrides: [] });
    }
    expect(() => duplicateLayout(full, "main")).toThrow(/32/);

    const chat = { id: "chat", hidden: false, transform: { x: 1, y: 2, width: 3, height: 4, rotation: 0 } };
    const speech = { id: "speech", hidden: false, transform: { x: 5, y: 6, width: 7, height: 8, rotation: 0 } };
    const moved = crossingWidgets(
      [chat, speech],
      [{ ...chat, transform: { ...chat.transform, x: 90 } }, { ...speech, hidden: true }],
    );
    expect(moved).toEqual({ entering: [], leaving: ["speech"] });
    expect(crossingWidgets([speech], [chat, speech])).toEqual({ entering: ["chat"], leaving: [] });
  });

  it("writes one shared position, switches on the program scene, and stays put for the same scene", async () => {
    const dir = tempDir("cleric-obs-layout-");
    const guard = new ConfigGuard();
    const broadcasts: { transition?: string; fadeMs?: number; layout?: { id?: string } }[] = [];
    const { layouts, chat: chatFile } = harness(dir, guard, broadcasts);
    await layouts.adopt("default");
    broadcasts.length = 0;
    const active = layouts.screen().layout?.id;
    const copied = await layouts.copyLayout();
    expect(copied.layout?.id).toBe(active);
    expect(broadcasts).toEqual([]);
    const copyId = copied.layouts.find((layout) => layout.id !== "main")?.id ?? "";
    const chat = layouts.screen().layout?.widgets.find((widget) => widget.type === "builtin.chat");
    const alerts = layouts.screen().layout?.widgets.find((widget) => widget.type === "builtin.alerts");
    if (!chat || !alerts) throw new Error("missing widgets");
    const moved = { x: 40, y: 20, width: 500, height: 700, rotation: 0 };
    await layouts.commitWidget(chat.id, moved);
    await layouts.useEverywhere(chat.id);
    const saved = readOverlayLayout(dir, guard);
    expect(saved.status).toBe("ready");
    if (saved.status === "ready") {
      expect(saved.file.layouts.every((layout) => layout.overrides.length === 0)).toBe(true);
      expect(saved.file.sharedWidgets.find((widget) => widget.id === chat.id)?.transform).toMatchObject(moved);
      expect(resolveLayout(saved.file, copyId)?.widgets.find((widget) => widget.id === chat.id)?.transform).toMatchObject(moved);
    }
    expect(chatFile().presets[0]?.box).toMatchObject({ preset: "custom", unit: "px", x: 40, y: 20, width: 500, height: 700 });
    await expect(layouts.useEverywhere(alerts.id)).rejects.toThrow(/Alerts stays full canvas/);

    broadcasts.length = 0;
    await layouts.saveScenes({
      transition: "cut",
      map: [{ sceneUuid: LIVE, sceneName: "Live", layoutId: copyId }],
    });
    expect(broadcasts).toEqual([]);
    await layouts.applyProgramScene({ sceneUuid: LIVE, sceneName: "Live" });
    expect(readActive(dir, guard)).toBe(copyId);
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({ transition: "cut", layout: { id: copyId } });
    expect(broadcasts[0]?.fadeMs).toBeUndefined();
    const settled = fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8");
    await layouts.applyProgramScene({ sceneUuid: LIVE, sceneName: "Live" });
    expect(fs.readFileSync(path.join(dir, "overlay-layout.json"), "utf8")).toBe(settled);
    expect(broadcasts).toHaveLength(1);

    await layouts.saveScenes({ transition: "fade", fadeMs: 900 });
    broadcasts.length = 0;
    await layouts.applyProgramScene({ sceneName: "Missing" });
    expect(readActive(dir, guard)).toBe("main");
    expect(broadcasts[0]).toMatchObject({ transition: "fade", fadeMs: 500, layout: { id: "main" } });
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("scene panel", () => {
  it("offers the connection, the scene map, and an empty password field", () => {
    const html = renderToStaticMarkup(createElement(OverlayScenePanel, {
      url: "http://127.0.0.1:4777/overlay",
      layouts: [{ id: "main", name: "Main" }, { id: "brb", name: "Main copy" }],
      activeId: "main",
      primaryPlatform: "twitch",
      scenes: {
        defaultLayoutId: "main",
        transition: "cut",
        fadeMs: 200,
        map: [{ sceneUuid: LIVE, sceneName: "Live", layoutId: "main" }],
      },
      obs: {
        host: "127.0.0.1",
        port: 4455,
        connect: false,
        allowRemote: false,
        hasPassword: true,
        connected: false,
        studioMode: true,
        scenes: [
          { sceneUuid: LIVE, sceneName: "Live" },
          { sceneUuid: BRB, sceneName: "BRB" },
        ],
        notice: "",
      },
      onShowLayout: async () => undefined,
      onPrimary: async () => undefined,
      onCopyLayout: async () => undefined,
      onScenes: async () => undefined,
    }));
    expect(html).toContain("Duplicate layout");
    expect(html).toContain("Primary platform");
    expect(html).toContain('data-testid="open-obs-connection"');
    expect(html).toContain("Open OBS connection");
    expect(html).not.toContain("Allow a host that is not this computer");
    expect(html).not.toContain("Password saved");
    expect(html).not.toContain("Save OBS connection");
    expect(html).toContain("Add one source at");
    expect(html).toContain("Studio mode is on. The layout follows the program scene.");
    expect(html).toContain("OBS is not connected. The overlay stays on the last layout.");
    expect(html).toContain("Add scene");
    expect(html).toContain(">BRB<");
    expect(html).not.toContain("secret");
    expect(html).not.toContain('value="secret"');
    expect(html).not.toContain("Fade milliseconds");
    const offline = renderToStaticMarkup(createElement(OverlayScenePanel, {
      url: "http://127.0.0.1:4777/overlay",
      layouts: [{ id: "main", name: "Main" }],
      activeId: "main",
      primaryPlatform: "youtube",
      scenes: { defaultLayoutId: "main", transition: "fade", fadeMs: 200, map: [] },
      obs: null,
      onShowLayout: async () => undefined,
      onPrimary: async () => undefined,
      onCopyLayout: async () => undefined,
      onScenes: async () => undefined,
    }));
    expect(offline).toContain("No scenes fetched");
    expect(offline).toContain("Fade milliseconds");
    expect(offline).toContain('disabled=""');
  });

  it("keeps the OBS password field empty when a password is already saved", () => {
    const html = renderToStaticMarkup(createElement(ObsConnectionForm, {
      obs: {
        host: "127.0.0.1",
        port: 4455,
        connect: false,
        allowRemote: false,
        hasPassword: true,
        connected: false,
        studioMode: false,
        scenes: [],
        notice: "",
      },
      onSave: async () => undefined,
    }));
    expect(html).toContain("Save OBS connection");
    expect(html).toContain("Password saved");
    expect(html).toContain("Allow a host that is not this computer");
    expect(html).toContain('data-testid="obs-allow-remote"');
    expect(html).not.toContain("secret");
    expect(html).not.toContain('value="secret"');
  });
});

describe("pinned layout sources", () => {
  const dirs: string[] = [];
  const servers: OverlayServer[] = [];
  const engines: ChatOverlayEngine[] = [];

  afterEach(async () => {
    for (const engine of engines) await engine.stop();
    engines.length = 0;
    for (const server of servers) await server.stop();
    servers.length = 0;
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("pins ?layout=, hands audio to the unpinned source, and keeps a pinned source on its layout", async () => {
    expect(audioOwnerIds([
      { id: "editor", editor: true, pinned: false, openedAt: 1 },
      { id: "pin", editor: false, pinned: true, openedAt: 2 },
      { id: "free", editor: false, pinned: false, openedAt: 3 },
    ])).toEqual(["free"]);
    expect(audioOwnerIds([
      { id: "b", editor: false, pinned: false, openedAt: 2 },
      { id: "a", editor: false, pinned: false, openedAt: 1 },
    ])).toEqual(["b", "a"]);
    expect(audioOwnerIds([
      { id: "editor", editor: true, pinned: true, openedAt: 1 },
    ])).toEqual([]);
    expect(audioOwnerIds([
      { id: "newer", editor: false, pinned: true, openedAt: 5 },
      { id: "older", editor: false, pinned: true, openedAt: 4 },
    ])).toEqual(["older"]);

    const started = await start(dirs, servers, engines);
    const absent = await fetch(`http://127.0.0.1:${started.port}/overlay?key=${TEST_ROOT_SECRET}`).then((res) => res.text());
    expect(stripPageTickets(absent)).toBe(applyPageTickets(buildCombinedOverlay({
      alertsHtml: buildAlertsPage(VERSION).html,
      chatHtml: buildChatOverlayPage(VERSION).html,
      layer: "both",
      preset: "default",
    }), {}));
    expect(absent).not.toContain("/ws/layout");

    await started.engine.adoptOverlayLayout("default");
    const view = await started.engine.saveObsConnection({ password: "secret-obs", connect: false });
    expect(view.hasPassword).toBe(true);
    expect(view.connect).toBe(false);
    expect(Object.hasOwn(view, "password")).toBe(false);
    expect(JSON.stringify(view)).not.toContain("secret-obs");
    expect(fs.readFileSync(path.join(started.dir, "obs-websocket.json"), "utf8")).toContain("secret-obs");
    expectPrivateMode(path.join(started.dir, "obs-websocket.json"), 0o600);
    await started.engine.saveObsConnection({ password: "" });
    expect(fs.readFileSync(path.join(started.dir, "obs-websocket.json"), "utf8")).toContain("secret-obs");
    await expect(started.engine.saveObsConnection({ host: "10.1.2.3" })).rejects.toThrow(/Allow a host/);
    expect(JSON.parse(fs.readFileSync(path.join(started.dir, "obs-websocket.json"), "utf8")).host).toBe("127.0.0.1");

    const copied = await started.engine.copyOverlayLayout();
    const copyId = copied.layouts.find((layout) => layout.id !== "main")?.id ?? "";
    expect(copied.layout?.id).toBe("main");
    const copyPage = await fetch(`http://127.0.0.1:${started.port}/overlay?layout=${copyId}&key=${TEST_ROOT_SECRET}`).then((res) => res.text());
    const mainPage = await fetch(`http://127.0.0.1:${started.port}/overlay?key=${TEST_ROOT_SECRET}`).then((res) => res.text());
    const unknownPage = await fetch(`http://127.0.0.1:${started.port}/overlay?layout=missing&key=${TEST_ROOT_SECRET}`).then((res) => res.text());
    expect(copyPage).toContain(`"id":"${copyId}"`);
    expect(copyPage).not.toContain('"id":"main"');
    expect(mainPage).toContain('"id":"main"');
    expect(mainPage).not.toContain(`"id":"${copyId}"`);
    expect(unknownPage).toContain('"id":"main"');
    expect(copyPage).not.toContain("secret-obs");
    expect(mainPage).not.toContain("secret-obs");
    expect(fs.readFileSync(path.join(started.dir, "overlay-layout.json"), "utf8")).not.toContain("secret-obs");

    const pinned = new WebSocket(`ws://127.0.0.1:${started.port}/ws/layout?layout=${copyId}&ticket=${authSigner.mintSocketTicket("layout", { layout: copyId })}`);
    const pinnedFrames = collect(pinned);
    await opened(pinned);
    await waitFor(() => pinnedFrames.some((frame) => frame.type === "audio-owner" && frame.owner === true));
    expect(pinnedFrames.find((frame) => frame.type === "layout")).toMatchObject({ transition: "cut", layout: { id: copyId } });
    expect(pinnedFrames.find((frame) => frame.type === "layout")?.fadeMs).toBeUndefined();

    const free = new WebSocket(`ws://127.0.0.1:${started.port}/ws/layout?ticket=${authSigner.mintSocketTicket("layout")}`);
    const freeFrames = collect(free);
    await opened(free);
    await waitFor(() => freeFrames.some((frame) => frame.type === "audio-owner" && frame.owner === true));
    await waitFor(() => pinnedFrames.some((frame) => frame.type === "audio-owner" && frame.owner === false));
    expect(freeFrames.find((frame) => frame.type === "layout")?.layout?.id).toBe("main");

    free.close();
    await waitFor(() => pinnedFrames.filter((frame) => frame.type === "audio-owner" && frame.owner === true).length >= 2);

    const editor = new WebSocket(`ws://127.0.0.1:${started.port}/ws/layout?editor=1&ticket=${authSigner.mintSocketTicket("layout", { ed: 1 })}`);
    const editorFrames = collect(editor);
    await opened(editor);
    await waitFor(() => editorFrames.some((frame) => frame.type === "layout"));
    expect(editorFrames.some((frame) => frame.owner === true)).toBe(false);

    const missing = new WebSocket(`ws://127.0.0.1:${started.port}/ws/layout?layout=missing&ticket=${authSigner.mintSocketTicket("layout", { layout: "missing" })}`);
    const missingFrames = collect(missing);
    await opened(missing);
    await waitFor(() => missingFrames.some((frame) => frame.type === "layout" && frame.layout?.id === "main"));
    const missingLayouts = missingFrames.filter((frame) => frame.type === "layout").length;
    const editorLayouts = editorFrames.filter((frame) => frame.type === "layout").length;
    await started.engine.showOverlayLayout(copyId);
    await waitFor(() => editorFrames.filter((frame) => frame.type === "layout").length > editorLayouts);
    expect(editorFrames.filter((frame) => frame.type === "layout").at(-1)?.layout?.id).toBe(copyId);
    expect(missingFrames.filter((frame) => frame.type === "layout")).toHaveLength(missingLayouts);
    expect(missingFrames.filter((frame) => frame.type === "layout").every((frame) => frame.layout?.id === "main")).toBe(true);

    await started.engine.saveOverlayScenes({ transition: "fade", fadeMs: 900 });
    const beforeFade = pinnedFrames.filter((frame) => frame.type === "layout").length;
    await started.engine.showOverlayLayout("main");
    await started.engine.showOverlayLayout(copyId);
    await waitFor(() => pinnedFrames.filter((frame) => frame.type === "layout").length > beforeFade);
    const faded = pinnedFrames.filter((frame) => frame.type === "layout").at(-1);
    expect(faded).toMatchObject({ transition: "fade", fadeMs: 500, layout: { id: copyId } });
    const everything = JSON.stringify([...pinnedFrames, ...freeFrames, ...editorFrames, ...missingFrames]);
    expect(everything).not.toContain("alert-play");
    expect(everything).not.toContain("tts-show");
    expect(everything).not.toContain("secret-obs");
    pinned.close();
    editor.close();
    missing.close();
  });
});

function harness(
  dir: string,
  guard: ConfigGuard,
  broadcasts: { transition?: string; fadeMs?: number; layout?: { id?: string } }[] = [],
): { layouts: OverlayLayouts; chat: () => ReturnType<typeof normalizeChatOverlayFile> } {
  let chat = normalizeChatOverlayFile(undefined);
  let speech = normalizeBuiltinTts(null);
  const layouts = new OverlayLayouts({
    dir,
    guard,
    broadcast: (frame) => {
      broadcasts.push(frame as { transition?: string; fadeMs?: number; layout?: { id?: string } });
    },
    preview: () => undefined,
    sendTo: () => undefined,
    chatFile: () => chat,
    writeChat: async (file) => {
      chat = file;
      return file;
    },
    speech: () => speech,
    writeSpeech: async (patch) => {
      speech = { ...speech, ...patch };
    },
    pushSpeechStyle: () => undefined,
  });
  return { layouts, chat: () => chat };
}

function readActive(dir: string, guard: ConfigGuard): string {
  const loaded = readOverlayLayout(dir, guard);
  if (loaded.status !== "ready") throw new Error(loaded.status);
  return loaded.file.activeId;
}

function label(id: string): LayoutWidget {
  return {
    id,
    type: "builtin.label",
    name: "Note",
    z: 4,
    locked: false,
    hidden: false,
    opacity: 1,
    transform: { x: 1, y: 2, width: 100, height: 40, rotation: 0 },
    settings: {},
    packageId: null,
  };
}

class FakeSocket implements ObsWire {
  sent: { op?: number; d?: Record<string, unknown> }[] = [];
  private closed = false;
  private listeners: Record<"message" | "close" | "error", ((event: ObsWireEvent) => void)[]> = {
    message: [],
    close: [],
    error: [],
  };

  constructor(private readonly onIdentify: (socket: FakeSocket, message: { d?: Record<string, unknown> }) => void = () => undefined) {}

  addEventListener(type: "message" | "close" | "error", listener: (event: ObsWireEvent) => void): void {
    this.listeners[type].push(listener);
  }

  send(data: string): void {
    const message = JSON.parse(data) as { op?: number; d?: Record<string, unknown> };
    this.sent.push(message);
    if (message.op === 1) this.onIdentify(this, message);
    if (message.op === 6) this.respond(String(message.d?.requestType ?? ""), String(message.d?.requestId ?? ""));
  }

  receive(message: unknown): void {
    const data = JSON.stringify(message);
    for (const listener of [...this.listeners.message]) listener({ data });
  }

  close(): void {
    this.closeWith({});
  }

  /** Close the way a real server does, carrying the code and reason OBS sends. */
  closeWith(event: { code?: number; reason?: string }): void {
    if (this.closed) return;
    this.closed = true;
    for (const listener of [...this.listeners.close]) listener(event);
  }

  private respond(requestType: string, requestId: string): void {
    const responseData = requestType === "GetStudioModeEnabled"
      ? { studioModeEnabled: true }
      : requestType === "GetSceneList"
        ? {
            currentProgramSceneName: "Live",
            currentProgramSceneUuid: LIVE,
            scenes: [
              { sceneName: "Live", sceneUuid: LIVE },
              { sceneName: "BRB", sceneUuid: BRB },
            ],
          }
        : requestType === "GetCurrentProgramScene"
          ? { currentProgramSceneName: "Live", currentProgramSceneUuid: LIVE }
          : {};
    this.receive({
      op: 7,
      d: { requestType, requestId, requestStatus: { result: true, code: 100 }, responseData },
    });
  }
}

type LogLine = { message: string; extra?: Record<string, unknown> };

function logSink(lines: LogLine[] = []): { info: (message: string, extra?: Record<string, unknown>) => void } {
  return {
    info: (message, extra) => {
      lines.push({ message, extra });
    },
  };
}

/**
 * The server half of obs-websocket v5, enforcing the rules a real OBS
 * enforces: before identification only Identify (op 1) is a legal client
 * message, and after it only ops 1, 3, 6, and 8 are. Anything else closes
 * the connection with 4006 "Unknown OpCode: N" — the close a real server
 * sent 11,653 times in #547. Replies leave as op 7 and events as op 5.
 */
class ObsServerSocket implements ObsWire {
  sent: { op?: number; d?: Record<string, unknown> }[] = [];
  closes: { code: number; reason: string }[] = [];
  private identified = false;
  private closed = false;
  private listeners: Record<"message" | "close" | "error", ((event: ObsWireEvent) => void)[]> = {
    message: [],
    close: [],
    error: [],
  };

  addEventListener(type: "message" | "close" | "error", listener: (event: ObsWireEvent) => void): void {
    this.listeners[type].push(listener);
  }

  receive(message: unknown): void {
    if (this.closed) return;
    const data = JSON.stringify(message);
    for (const listener of this.listeners.message) listener({ data });
  }

  send(data: string): void {
    const message = JSON.parse(data) as { op?: number; d?: Record<string, unknown> };
    this.sent.push(message);
    const op = message.op;
    if (!this.identified) {
      if (op !== 1) {
        this.refuse(op);
        return;
      }
      this.identified = true;
      this.receive({ op: 2, d: { negotiatedRpcVersion: 1 } });
      return;
    }
    if (op !== 1 && op !== 3 && op !== 6 && op !== 8) {
      this.refuse(op);
      return;
    }
    if (op === 6) this.answer(message.d ?? {});
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const listener of this.listeners.close) listener({});
  }

  private refuse(op: number | undefined): void {
    const reason = `Unknown OpCode: ${String(op)}`;
    this.closes.push({ code: 4006, reason });
    if (this.closed) return;
    this.closed = true;
    for (const listener of this.listeners.close) listener({ code: 4006, reason });
  }

  private answer(d: Record<string, unknown>): void {
    const requestType = String(d.requestType ?? "");
    const requestId = String(d.requestId ?? "");
    const responseData = requestType === "GetStudioModeEnabled"
      ? { studioModeEnabled: true }
      : requestType === "GetSceneList"
        ? {
            currentProgramSceneName: "Live",
            currentProgramSceneUuid: LIVE,
            scenes: [
              { sceneName: "Live", sceneUuid: LIVE },
              { sceneName: "BRB", sceneUuid: BRB },
            ],
          }
        : requestType === "GetCurrentProgramScene"
          ? { currentProgramSceneName: "Live", currentProgramSceneUuid: LIVE }
          : {};
    this.receive({
      op: 7,
      d: { requestType, requestId, requestStatus: { result: true, code: 100 }, responseData },
    });
  }
}

function collect(socket: WebSocket): { type?: string; owner?: boolean; transition?: string; fadeMs?: number; layout?: { id?: string } }[] {
  const frames: { type?: string; owner?: boolean; transition?: string; fadeMs?: number; layout?: { id?: string } }[] = [];
  socket.addEventListener("message", (event) => {
    frames.push(JSON.parse(String(event.data)) as { type?: string });
  });
  return frames;
}

function opened(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("websocket failed")));
  });
}

function waitFor(ready: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (ready()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > 4000) {
        clearInterval(timer);
        reject(new Error("timed out waiting for a layout frame"));
      }
    }, 15);
  });
}

async function start(
  dirs: string[],
  servers: OverlayServer[],
  engines: ChatOverlayEngine[],
): Promise<{ dir: string; port: number; engine: ChatOverlayEngine }> {
  const dir = tempDir("cleric-obs-pin-");
  dirs.push(dir);
  const bus = new ChatBus();
  const server = new OverlayServer(() => bus.messages, new Logger(null), { auth: testAuth() });
  servers.push(server);
  const port = await server.start(0);
  const ctx: AppContext = {
    host: new DeskHost(),
    log: new Logger(null),
    settings: new SettingsStore(dir),
    tokens: {} as AppContext["tokens"],
    chat: bus,
    server,
    helix: {} as AppContext["helix"],
    auth: {} as AppContext["auth"],
    emit: () => {},
    version: VERSION,
    badgeImage: () => null,
  };
  ctx.host.redeems = { alertsPage: () => buildAlertsPage(VERSION).html } as AppContext["host"]["redeems"];
  const engine = new ChatOverlayEngine(ctx);
  engines.push(engine);
  await engine.start();
  return { dir, port, engine };
}

describe("obs stream health", () => {
  it("keeps the full stream status, polls for more while connected, and clears it on close", () => {
    vi.useFakeTimers();
    try {
      const samples: Array<ObsStreamSample | null> = [];
      const sockets: FakeSocket[] = [];
      const client = new ObsClient({
        load: () => ({ host: "127.0.0.1", port: 4455, password: "", connect: true, allowRemote: false }),
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
        log: logSink(),
        onProgram: () => undefined,
        onScenes: () => undefined,
        onStudio: () => undefined,
        onConnection: () => undefined,
        onNotice: () => undefined,
        onRename: () => undefined,
        onStreamHealth: (sample) => samples.push(sample),
      });
      client.start();
      const socket = sockets[0];
      if (!socket) throw new Error("missing socket");
      socket.receive({ op: 0, d: { rpcVersion: 1 } });
      socket.receive({ op: 2, d: { negotiatedRpcVersion: 1 } });
      const statusRequests = () => socket.sent.filter((message) => message.op === 6 && message.d?.requestType === "GetStreamStatus");
      expect(statusRequests()).toHaveLength(1);
      const first = statusRequests()[0];
      socket.receive({
        op: 7,
        d: {
          requestType: "GetStreamStatus",
          requestId: first?.d?.requestId,
          requestStatus: { result: true, code: 100 },
          responseData: {
            outputActive: true,
            outputDuration: 3_661_000,
            outputBytes: 2_700_000_000,
            outputSkippedFrames: 120,
            outputTotalFrames: 108_000,
            outputReconnecting: false,
          },
        },
      });
      expect(samples.at(-1)).toMatchObject({
        active: true,
        durationMs: 3_661_000,
        bytes: 2_700_000_000,
        skippedFrames: 120,
        totalFrames: 108_000,
        reconnecting: false,
      });
      vi.advanceTimersByTime(5000);
      expect(statusRequests()).toHaveLength(2);
      expect(JSON.stringify(socket.sent)).not.toContain("SetCurrentProgramScene");
      socket.close();
      expect(samples.at(-1)).toBeNull();
      client.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("feeds a StreamStateChanged stop into the health read at once", () => {
    vi.useFakeTimers();
    try {
      const samples: Array<ObsStreamSample | null> = [];
      const sockets: FakeSocket[] = [];
      const client = new ObsClient({
        load: () => ({ host: "127.0.0.1", port: 4455, password: "", connect: true, allowRemote: false }),
        open: () => {
          const socket = new FakeSocket();
          sockets.push(socket);
          return socket;
        },
        log: logSink(),
        onProgram: () => undefined,
        onScenes: () => undefined,
        onStudio: () => undefined,
        onConnection: () => undefined,
        onNotice: () => undefined,
        onRename: () => undefined,
        onStreamHealth: (sample) => samples.push(sample),
      });
      client.start();
      const socket = sockets[0];
      if (!socket) throw new Error("missing socket");
      socket.receive({ op: 0, d: { rpcVersion: 1 } });
      socket.receive({ op: 2, d: { negotiatedRpcVersion: 1 } });
      const first = socket.sent.find((message) => message.op === 6 && message.d?.requestType === "GetStreamStatus");
      socket.receive({
        op: 7,
        d: {
          requestType: "GetStreamStatus",
          requestId: first?.d?.requestId,
          requestStatus: { result: true, code: 100 },
          responseData: { outputActive: true, outputDuration: 60_000, outputBytes: 1_000_000 },
        },
      });
      expect(samples.at(-1)).toMatchObject({ active: true, durationMs: 60_000 });
      socket.receive({
        op: 5,
        d: { eventType: "StreamStateChanged", eventData: { outputActive: false, outputState: "OBS_WEBSOCKET_OUTPUT_STOPPED" } },
      });
      expect(samples.at(-1)).toMatchObject({ active: false, durationMs: null, bytes: null });
      client.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds the pending request map while the socket stays open but replies stop", () => {
    vi.useFakeTimers();
    try {
      const listeners: Record<"message" | "close" | "error", ((event: { data?: unknown }) => void)[]> = {
        message: [],
        close: [],
        error: [],
      };
      const wire: ObsWire = {
        send: () => undefined,
        close: () => undefined,
        addEventListener: (type, listener) => {
          listeners[type].push(listener);
        },
      };
      const receive = (message: unknown) => {
        const data = JSON.stringify(message);
        for (const listener of listeners.message) listener({ data });
      };
      const client = new ObsClient({
        load: () => ({ host: "127.0.0.1", port: 4455, password: "", connect: true, allowRemote: false }),
        open: () => wire,
        log: logSink(),
        onProgram: () => undefined,
        onScenes: () => undefined,
        onStudio: () => undefined,
        onConnection: () => undefined,
        onNotice: () => undefined,
        onRename: () => undefined,
      });
      client.start();
      receive({ op: 0, d: { rpcVersion: 1 } });
      receive({ op: 2, d: { negotiatedRpcVersion: 1 } });
      const pending = (client as unknown as { pending: Map<string, unknown> }).pending;
      expect(pending.size).toBe(5);
      // Two minutes of 5 s polls with no replies at all: without a sweep the
      // map would hold every request ever sent (5 + 24 here).
      vi.advanceTimersByTime(120_000);
      expect(pending.size).toBeLessThanOrEqual(7);
      client.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
