import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpAuditView, McpAllow, McpGrants, McpOptOut, McpPublicState } from "../shared/mcp";
import type { AskBoard } from "./ask-board";
import type { Logger } from "./logger";
import { McpAudit } from "./mcp-audit";
import { McpRateLimit } from "./mcp-limit";
import { bearer, createMcpRouteHandler, syncMcpRoute, type McpConfirmer, type McpReadDesk } from "./mcp-server";
import { matchingToken, McpStore, tokenExpired } from "./mcp-store";
import type { OverlayServer } from "./server";

/**
 * The desk's MCP door. The route is registered only while the switch is on.
 * This object does not open a port.
 */
export class McpService {
  private readonly store: McpStore;
  private readonly audit: McpAudit;
  /** Per-token counters for the recent-chat route. The MCP route handler keeps its own. */
  private readonly limit = new McpRateLimit();
  private readonly handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>;

  constructor(private readonly options: {
    dir: string;
    log: Logger;
    server: OverlayServer;
    version: string;
    desk: () => McpReadDesk;
    confirm?: McpConfirmer;
    board?: AskBoard;
  }) {
    this.store = new McpStore(options.dir);
    this.audit = new McpAudit(options.dir, options.log);
    this.handle = createMcpRouteHandler({
      desk: boundDesk(() => options.desk()),
      tokens: () => this.store.records(),
      log: options.log,
      version: options.version,
      confirm: options.confirm,
      audit: this.audit,
      board: options.board,
      markUsed: (id, now) => {
        // The request does not wait on the file.
        void this.store.markUsed(id, now);
      },
    });
    // /api/chat/recent authenticates the same secret against the same records, so it is a use too.
    options.server.setChatRecentGuard((req) => {
      const matched = matchingToken(bearer(req.headers.authorization ?? ""), this.store.records());
      // An expired token is refused like a missing, wrong, or revoked one, and it is not a use.
      if (!matched || tokenExpired(matched, Date.now())) return false;
      // The read bucket, the one the chat_recent read tool draws on for these same lines. A request over the
      // limit is refused the way one with no right to the data is, so only a request that goes through is a use.
      if (!this.limit.take(matched.id, "read").ok) return false;
      void this.store.markUsed(matched.id, Date.now());
      return true;
    });
  }

  /** Put the route on the overlay server that is already listening, or take it off. */
  attach(): void {
    syncMcpRoute(this.options.server, this.store.enabled(), this.handle);
  }

  state(): McpPublicState {
    return this.store.state();
  }

  async setEnabled(enabled: boolean): Promise<McpPublicState> {
    const state = await this.store.setEnabled(enabled);
    this.attach();
    return state;
  }

  async generate(label: string): Promise<{ secret: string; state: McpPublicState }> {
    return this.store.create(label);
  }

  async revoke(id: string): Promise<McpPublicState> {
    return this.store.revoke(id);
  }

  setGrants(id: string, patch: Partial<McpGrants>): Promise<McpPublicState> {
    return this.store.setGrants(id, patch);
  }

  setOptOut(id: string, patch: Partial<McpOptOut>): Promise<McpPublicState> {
    return this.store.setOptOut(id, patch);
  }

  setExpiry(id: string, expiresAt: number | null): Promise<McpPublicState> {
    return this.store.setExpiry(id, expiresAt);
  }

  setAllow(id: string, patch: Partial<McpAllow>): Promise<McpPublicState> {
    return this.store.setAllow(id, patch);
  }

  auditRecent(): McpAuditView[] {
    return this.audit.recent();
  }

  async auditClear(): Promise<McpAuditView[]> {
    await this.audit.clear();
    return this.audit.recent();
  }

  /** Every entry with every field, for a file the user chose to save. The private file itself is not read by the window. */
  auditExport(): { name: string; text: string } {
    return this.audit.exportJson();
  }
}

/** Read the desk at call time so a write uses the methods that exist now. */
function boundDesk(read: () => McpReadDesk): McpReadDesk {
  return {
    status: () => read().status(),
    liveValues: () => read().liveValues(),
    streamInfo: () => forward(read().streamInfo),
    searchCategories: (query, platform) => forward(read().searchCategories, query, platform),
    events: () => read().events(),
    chat: () => read().chat(),
    layouts: () => read().layouts(),
    actions: () => read().actions(),
    redeems: () => read().redeems(),
    soundTimers: () => read().soundTimers(),
    saveSoundTimer: (input) => forward(read().saveSoundTimer, input),
    deleteSoundTimer: (id) => forward(read().deleteSoundTimer, id),
    eventAlerts: () => forward(read().eventAlerts),
    saveEventAlerts: (file) => forward(read().saveEventAlerts, file),
    testEventAlert: (draft) => forward(read().testEventAlert, draft),
    alertVolume: () => read().alertVolume?.() ?? 1,
    shoutoutVolume: () => read().shoutoutVolume?.() ?? 1,
    saveAlertVolume: (volume) => forward(read().saveAlertVolume, volume),
    saveShoutoutVolume: (volume) => forward(read().saveShoutoutVolume, volume),
    testShoutoutClip: (login) => forward(read().testShoutoutClip, login),
    tts: () => read().tts(),
    bot: () => read().bot(),
    botLink: () => forward(read().botLink),
    polls: () => read().polls(),
    audit: () => read().audit(),
    soundTimerTest: (id) => forward(read().soundTimerTest, id),
    ttsSkip: () => forward(read().ttsSkip),
    ttsPause: () => forward(read().ttsPause),
    ttsResume: () => forward(read().ttsResume),
    ttsSpeak: (text, name) => forward(read().ttsSpeak, text, name),
    alertSkip: () => forward(read().alertSkip),
    alertClear: () => forward(read().alertClear),
    highlightsMarker: () => forward(read().highlightsMarker),
    chatSend: (text, platforms) => forward(read().chatSend, text, platforms),
    layoutShow: (layoutId) => forward(read().layoutShow, layoutId),
    redeemTest: (rewardId) => forward(read().redeemTest, rewardId),
    actionTrigger: (ruleId) => forward(read().actionTrigger, ruleId),
    actionsSave: (rules) => forward(read().actionsSave, rules),
    actionsSetEnabled: (enabled) => forward(read().actionsSetEnabled, enabled),
    actionsPanic: () => forward(read().actionsPanic),
    moderate: (command) => forward(read().moderate, command),
    shieldMode: () => forward(read().shieldMode),
    shieldSet: (active) => forward(read().shieldSet, active),
    streamUpdate: (request) => forward(read().streamUpdate, request),
    redeemCapability: () => forward(read().redeemCapability),
    redeemCreate: (title, cost) => forward(read().redeemCreate, title, cost),
    redeemUpdate: (rewardId, patch) => forward(read().redeemUpdate, rewardId, patch),
    redeemDelete: (rewardId) => forward(read().redeemDelete, rewardId),
    commandDelete: (id) => forward(read().commandDelete, id),
    timerDelete: (id) => forward(read().timerDelete, id),
    saveCommand: (input) => forward(read().saveCommand, input),
    saveTimer: (input) => forward(read().saveTimer, input),
    deleteHook: (id) => forward(read().deleteHook, id),
    testHook: (id) => forward(read().testHook, id),
    pollsStart: (draft) => forward(read().pollsStart, draft),
    pollsEnd: () => forward(read().pollsEnd),
    pollsCancel: () => forward(read().pollsCancel),
    pollsRerun: (id) => forward(read().pollsRerun, id),
    pollsAnnounce: (on) => forward(read().pollsAnnounce, on),
    pollsShowGraph: (on) => forward(read().pollsShowGraph, on),
    pollsGraphStyle: (style) => forward(read().pollsGraphStyle, style),
    messageTarget: (messageId) => forward(read().messageTarget, messageId),
  };
}

function forward(fn: unknown, ...args: unknown[]): Promise<unknown> {
  if (typeof fn !== "function") return Promise.reject(new Error("That call failed."));
  return Promise.resolve((fn as (...args: unknown[]) => unknown)(...args));
}
