import { obsBackoffMs, obsHostAllowed, obsWebSocketUrl, type ObsConnectionFile, type ObsSceneInfo, type ObsStreamSample } from "../../shared/obs-connection";
import { OBS_OPCODE, obsIdentify } from "./protocol";

/** How often the stream status is re-read while connected, for the health counters. */
const STREAM_STATUS_POLL_MS = 5000;

/**
 * A request OBS has not answered within this long is never going to be
 * answered; its pending entry is dropped on the next request so a socket
 * that stays open while replies stop cannot grow the map all session.
 */
const PENDING_REQUEST_TTL_MS = 30_000;

/**
 * Outbound obs-websocket v5 client.
 * It subscribes to General, Scenes, and Outputs, follows the program scene, and ignores the studio preview.
 * It reads GetStreamStatus and GetRecordStatus. It never sends SetCurrentProgramScene.
 * Disconnect leaves the overlay on the last layout.
 */

export interface ObsProgramScene {
  sceneName: string;
  sceneUuid: string;
}

export interface ObsWire {
  send(data: string): void;
  close(): void;
  addEventListener(type: "message" | "close" | "error", listener: (event: ObsWireEvent) => void): void;
}

/**
 * The one wire event shape the client reads. Only a message carries data; a
 * real WebSocket's close event also carries the code and reason OBS closed
 * with (4006 is its unknown-opcode refusal), which the fakes may leave off.
 */
export interface ObsWireEvent {
  data?: unknown;
  code?: number;
  reason?: string;
}

export interface ObsClientDeps {
  load: () => ObsConnectionFile;
  open: (url: string) => ObsWire;
  /** Connection lifecycle only: attempts, identification, and failures. Never payloads or the password. */
  log: { info: (message: string, extra?: Record<string, unknown>) => void };
  onProgram: (scene: ObsProgramScene) => void;
  onScenes: (scenes: ObsSceneInfo[]) => void;
  onStudio: (enabled: boolean) => void;
  onConnection: (connected: boolean) => void;
  onOutput?: (output: { streaming: boolean; recording: boolean } | null) => void;
  /** A recording became active. Optional; existing consumers are untouched. */
  onRecordStarted?: () => void;
  /** A recording stopped. The path OBS reported for the finished file, or null when it named none. */
  onRecordStopped?: (outputPath: string | null) => void;
  /** Full stream-status counters from each GetStreamStatus reply. Null when the socket is down. */
  onStreamHealth?: (sample: ObsStreamSample | null) => void;
  onNotice: (notice: string) => void;
  onRename: (sceneUuid: string, sceneName: string) => void;
  schedule?: (fn: () => void, ms: number) => { cancel: () => void };
}

export class ObsClient {
  connected = false;
  studioMode = false;
  scenes: ObsSceneInfo[] = [];
  notice = "";
  private running = false;
  private identified = false;
  private applied = false;
  private attempt = 0;
  private generation = 0;
  private requestSerial = 0;
  private pending = new Map<string, { type: string; at: number }>();
  private socket: ObsWire | null = null;
  private timer: { cancel: () => void } | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private password = "";
  private streaming: boolean | null = null;
  private recording: boolean | null = null;

  constructor(private readonly deps: ObsClientDeps) {}

  start(): void {
    this.running = true;
    this.attempt = 0;
    this.connect();
  }

  stop(): void {
    this.running = false;
    this.generation += 1;
    this.timer?.cancel();
    this.timer = null;
    this.dropSocket();
    this.clearOutput();
    const wasConnected = this.connected;
    this.connected = false;
    this.identified = false;
    if (wasConnected) this.deps.onConnection(false);
  }

  /** Settings changed. Reconnect from the file, or stay disconnected when Connect is off. */
  apply(): void {
    this.stop();
    this.start();
  }

  private connect(): void {
    if (!this.running) return;
    const file = this.deps.load();
    if (!file.connect) {
      this.notice = "";
      this.clearOutput();
      this.deps.onNotice("");
      this.deps.onConnection(false);
      return;
    }
    if (!obsHostAllowed(file.host, file.allowRemote)) {
      this.notice = "Check Allow a host that is not this computer before using that host.";
      this.deps.onNotice(this.notice);
      this.deps.onConnection(false);
      return;
    }
    this.password = file.password;
    this.notice = "";
    this.deps.onNotice("");
    this.deps.log.info("obs connection attempt", { host: file.host, port: file.port });
    const generation = ++this.generation;
    let socket: ObsWire;
    try {
      socket = this.deps.open(obsWebSocketUrl(file.host, file.port));
    } catch (error) {
      this.fail(generation, "obs socket could not be opened", {
        error: errorName(error),
        message: errorMessage(error),
      });
      return;
    }
    this.socket = socket;
    this.identified = false;
    this.applied = false;
    socket.addEventListener("message", (event) => {
      if (generation !== this.generation) return;
      this.onMessage(typeof event.data === "string" ? event.data : "");
    });
    socket.addEventListener("close", (event) => {
      this.fail(
        generation,
        this.identified ? "obs connection closed after identifying" : "obs connection closed before identifying",
        closeFields(event),
      );
    });
    socket.addEventListener("error", () => {
      // close follows. The password is not logged.
    });
  }

  private fail(generation: number, message: string, extra: Record<string, unknown> = {}): void {
    if (generation !== this.generation) return;
    this.dropSocket();
    this.clearOutput();
    this.identified = false;
    this.applied = false;
    if (this.connected) {
      this.connected = false;
      this.deps.onConnection(false);
    }
    if (!this.running) return;
    const delay = obsBackoffMs(this.attempt);
    this.attempt += 1;
    this.deps.log.info(message, { ...extra, attempt: this.attempt, retryMs: delay });
    this.timer?.cancel();
    const schedule = this.deps.schedule ?? defaultSchedule;
    this.timer = schedule(() => {
      this.timer = null;
      this.connect();
    }, delay);
  }

  private dropSocket(): void {
    const socket = this.socket;
    this.socket = null;
    this.stopPoll();
    this.pending.clear();
    this.generation += 1;
    try {
      socket?.close();
    } catch {
      // Already closed.
    }
  }

  private onMessage(raw: string): void {
    let message: { op?: unknown; d?: unknown };
    try {
      message = JSON.parse(raw) as { op?: unknown; d?: unknown };
    } catch {
      return;
    }
    const data = message.d && typeof message.d === "object" ? message.d as Record<string, unknown> : {};
    if (message.op === OBS_OPCODE.hello) this.onHello(data);
    else if (message.op === OBS_OPCODE.identified) this.onIdentified();
    else if (message.op === OBS_OPCODE.requestResponse) this.onResponse(data);
    else if (message.op === OBS_OPCODE.event) this.onEvent(data);
  }

  private onHello(data: Record<string, unknown>): void {
    if (this.identified) return;
    const authentication = data.authentication;
    const hello = authentication && typeof authentication === "object"
      ? { authentication: authentication as { salt?: string; challenge?: string } }
      : {};
    this.send(obsIdentify(this.password, hello));
    this.password = "";
  }

  private onIdentified(): void {
    this.identified = true;
    this.attempt = 0;
    this.connected = true;
    this.deps.log.info("obs connection identified");
    this.deps.onConnection(true);
    this.request("GetStudioModeEnabled");
    this.request("GetSceneList");
    this.request("GetCurrentProgramScene");
    this.request("GetStreamStatus");
    this.request("GetRecordStatus");
    this.startPoll();
  }

  /** Stream state changes arrive as events, but the health counters only come with a reply — so ask again on a timer. */
  private startPoll(): void {
    this.stopPoll();
    this.pollTimer = setInterval(() => {
      if (this.connected && this.identified) this.request("GetStreamStatus");
    }, STREAM_STATUS_POLL_MS);
  }

  private stopPoll(): void {
    if (!this.pollTimer) return;
    clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  private request(requestType: string): void {
    const now = Date.now();
    for (const [id, entry] of this.pending) {
      if (now - entry.at > PENDING_REQUEST_TTL_MS) this.pending.delete(id);
    }
    this.requestSerial += 1;
    const requestId = String(this.requestSerial);
    this.pending.set(requestId, { type: requestType, at: now });
    this.send({ op: OBS_OPCODE.request, d: { requestType, requestId } });
  }

  private onResponse(data: Record<string, unknown>): void {
    const requestId = typeof data.requestId === "string" ? data.requestId : "";
    const requestType = this.pending.get(requestId)?.type ?? (typeof data.requestType === "string" ? data.requestType : "");
    this.pending.delete(requestId);
    const status = data.requestStatus && typeof data.requestStatus === "object" ? data.requestStatus as { result?: unknown } : {};
    if (status.result === false) return;
    const body = data.responseData && typeof data.responseData === "object" ? data.responseData as Record<string, unknown> : {};
    if (requestType === "GetStudioModeEnabled") this.noteStudio(body.studioModeEnabled === true);
    else if (requestType === "GetSceneList") {
      this.noteScenes(readScenes(body.scenes));
      this.noteProgram(programScene(body), false);
    } else if (requestType === "GetCurrentProgramScene") this.noteProgram(programScene(body), false);
    else if (requestType === "GetStreamStatus" && outputAnswered(body)) {
      this.noteStream(outputLive(body));
      this.noteStreamHealth(body);
    }
    else if (requestType === "GetRecordStatus" && outputAnswered(body)) {
      const live = outputLive(body);
      const wasRecording = this.recording === true;
      this.noteRecord(live);
      // The status reply can be the first sight of a recording already in
      // progress (app start or reconnect), so it is a start edge too.
      if (live && !wasRecording) this.deps.onRecordStarted?.();
    }
  }

  private onEvent(data: Record<string, unknown>): void {
    const eventType = typeof data.eventType === "string" ? data.eventType : "";
    const body = data.eventData && typeof data.eventData === "object" ? data.eventData as Record<string, unknown> : {};
    if (eventType === "CurrentPreviewSceneChanged") return;
    if (eventType === "CurrentProgramSceneChanged") {
      this.noteProgram(programScene(body), true);
      return;
    }
    if (eventType === "StudioModeStateChanged") {
      this.noteStudio(body.studioModeEnabled === true);
      return;
    }
    if (eventType === "SceneListChanged") {
      this.noteScenes(readScenes(body.scenes));
      return;
    }
    if (eventType === "StreamStateChanged") {
      if (outputAnswered(body)) {
        const live = outputLive(body);
        this.noteStream(live);
        // A known stop reaches the health read at once instead of waiting
        // for the next successful poll — or forever, if polls stopped too.
        if (!live) this.noteStreamStopped();
      }
      return;
    }
    if (eventType === "RecordStateChanged") {
      if (outputAnswered(body)) {
        const live = outputLive(body);
        const wasRecording = this.recording === true;
        this.noteRecord(live);
        if (live && !wasRecording) this.deps.onRecordStarted?.();
        // Stopping is not stopped: OBS names the finished file on the final
        // STOPPED event, so only that transition reaches the new callback.
        if (!live && recordStopped(body)) this.deps.onRecordStopped?.(recordOutputPath(body));
      }
      return;
    }
    if (eventType === "SceneNameChanged") {
      const sceneUuid = typeof body.sceneUuid === "string" ? body.sceneUuid : "";
      const sceneName = typeof body.sceneName === "string" ? body.sceneName : "";
      if (!sceneUuid || !sceneName) return;
      this.scenes = this.scenes.map((scene) => scene.sceneUuid === sceneUuid ? { ...scene, sceneName } : scene);
      this.deps.onScenes(this.scenes);
      this.deps.onRename(sceneUuid, sceneName);
    }
  }

  private noteStudio(enabled: boolean): void {
    this.studioMode = enabled;
    this.deps.onStudio(enabled);
  }

  private noteScenes(scenes: ObsSceneInfo[]): void {
    this.scenes = scenes;
    this.deps.onScenes(scenes);
  }

  private noteStream(active: boolean): void {
    this.streaming = active;
    this.publishOutput();
  }

  private noteRecord(active: boolean): void {
    this.recording = active;
    this.publishOutput();
  }

  private publishOutput(): void {
    if (!this.connected) {
      this.deps.onOutput?.(null);
      return;
    }
    if (this.streaming === true || this.recording === true || (this.streaming !== null && this.recording !== null)) {
      this.deps.onOutput?.({ streaming: this.streaming === true, recording: this.recording === true });
    }
  }

  private clearOutput(): void {
    this.streaming = null;
    this.recording = null;
    this.deps.onOutput?.(null);
    this.deps.onStreamHealth?.(null);
  }

  /** The stream stopped, per the state-change event: the health read goes idle with no counters. */
  private noteStreamStopped(): void {
    this.deps.onStreamHealth?.({
      at: Date.now(),
      active: false,
      reconnecting: false,
      durationMs: null,
      bytes: null,
      skippedFrames: null,
      totalFrames: null,
    });
  }

  /** Keep the whole stream status this time — duration, bytes, skipped frames — not just the live flag. */
  private noteStreamHealth(body: Record<string, unknown>): void {
    if (!this.deps.onStreamHealth) return;
    const number = (value: unknown): number | null =>
      typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
    this.deps.onStreamHealth({
      at: Date.now(),
      active: outputLive(body),
      reconnecting: body.outputReconnecting === true,
      durationMs: number(body.outputDuration),
      bytes: number(body.outputBytes),
      skippedFrames: number(body.outputSkippedFrames),
      totalFrames: number(body.outputTotalFrames),
    });
  }

  private noteProgram(scene: ObsProgramScene | null, fromEvent: boolean): void {
    if (!scene) return;
    if (!fromEvent && this.applied) return;
    this.applied = true;
    this.deps.onProgram(scene);
  }

  private send(message: unknown): void {
    try {
      this.socket?.send(JSON.stringify(message));
    } catch {
      // The close handler reconnects. The payload is not logged.
    }
  }
}

const ACTIVE_OUTPUT = new Set([
  "OBS_WEBSOCKET_OUTPUT_STARTING",
  "OBS_WEBSOCKET_OUTPUT_STARTED",
  "OBS_WEBSOCKET_OUTPUT_RECONNECTING",
  "OBS_WEBSOCKET_OUTPUT_RECONNECTED",
  "OBS_WEBSOCKET_OUTPUT_PAUSED",
  "OBS_WEBSOCKET_OUTPUT_RESUMED",
]);

/** A reply that actually names the output. An empty body does not mean idle. */
function outputAnswered(body: Record<string, unknown>): boolean {
  return "outputActive" in body || "outputState" in body || "outputPaused" in body || "outputReconnecting" in body;
}

/** Active, paused, reconnecting, or just reconnected. Stopping and stopped are idle unless a flag says otherwise. */
function outputLive(body: Record<string, unknown>): boolean {
  if (body.outputPaused === true || body.outputReconnecting === true) return true;
  const state = typeof body.outputState === "string" ? body.outputState : "";
  if (ACTIVE_OUTPUT.has(state)) return true;
  return body.outputActive === true;
}

/** Only the final stopped state names a finished recording; stopping does not. */
function recordStopped(body: Record<string, unknown>): boolean {
  if (body.outputState === "OBS_WEBSOCKET_OUTPUT_STOPPED") return true;
  return typeof body.outputState !== "string" && body.outputActive === false;
}

function recordOutputPath(body: Record<string, unknown>): string | null {
  return typeof body.outputPath === "string" && body.outputPath ? body.outputPath : null;
}

function programScene(body: Record<string, unknown>): ObsProgramScene | null {
  const sceneName = typeof body.currentProgramSceneName === "string"
    ? body.currentProgramSceneName
    : typeof body.sceneName === "string" ? body.sceneName : "";
  const sceneUuid = typeof body.currentProgramSceneUuid === "string"
    ? body.currentProgramSceneUuid
    : typeof body.sceneUuid === "string" ? body.sceneUuid : "";
  if (!sceneName && !sceneUuid) return null;
  return { sceneName, sceneUuid };
}

function readScenes(value: unknown): ObsSceneInfo[] {
  if (!Array.isArray(value)) return [];
  const scenes: ObsSceneInfo[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as { sceneName?: unknown; sceneUuid?: unknown };
    if (typeof row.sceneName !== "string" || typeof row.sceneUuid !== "string") continue;
    scenes.push({ sceneName: row.sceneName, sceneUuid: row.sceneUuid });
  }
  return scenes;
}

function defaultSchedule(fn: () => void, ms: number): { cancel: () => void } {
  const timer = setTimeout(fn, ms);
  return { cancel: () => clearTimeout(timer) };
}

/** The error's name is safe to log; nothing else off the error object is read. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/** The error's message, safe to log; the password never travels in one. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "not an error";
}

/** The close code and reason OBS named, when the wire carries them (4006 is its unknown-opcode refusal). */
function closeFields(event: ObsWireEvent): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (typeof event.code === "number") fields.code = event.code;
  if (typeof event.reason === "string" && event.reason) fields.reason = event.reason;
  return fields;
}
