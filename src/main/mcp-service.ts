import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpAuditView, McpAllow, McpGrants, McpOptOut, McpPublicState } from "../shared/mcp";
import type { AskBoard } from "./ask-board";
import type { Logger } from "./logger";
import { McpAudit } from "./mcp-audit";
import { McpRateLimit } from "./mcp-limit";
import { bearer, createMcpRouteHandler, syncMcpRoute, type McpConfirmer, type McpReadDesk } from "./mcp-server";
import { matchingToken, McpStore, tokenExpired, tokenProof } from "./mcp-store";
import { redactChat } from "../shared/mcp-tools";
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
    // The stdio shim proves the desk before it presents a bearer. The desk
    // holds digests, not secrets, so it answers each fresh challenge with one
    // proof per stored token; the shim checks the one its own token derives.
    options.server.setHealthProof((challenge) => this.store.records().map((token) => tokenProof(token.digest, challenge)));
    this.handle = createMcpRouteHandler({
      desk: boundDesk(() => options.desk()),
      tokens: () => this.store.records(),
      // A held Ask session does not outlive the switch.
      enabled: () => this.store.enabled(),
      log: options.log,
      version: options.version,
      confirm: options.confirm,
      audit: this.audit,
      board: options.board,
      // The handler and the chat-recent route draw on the same read bucket, so
      // the same lines cannot be read at double the intended rate (#617).
      limit: this.limit,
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
      // Record the route read in the same shape the MCP chat_recent read produces.
      void this.recordChatRecentRoute(matched.label ?? "Assistant");
      return true;
    });
  }

  /** Record a chat-recent route read: the same entry the MCP chat_recent tool produces. Fire-and-forget. */
  private async recordChatRecentRoute(label: string): Promise<void> {
    try {
      const value = await this.options.desk().chat();
      const lines = redactChat(value);
      void this.audit.record({ label, tool: "chat_recent", summary: `Read recent chat (${lines.length} lines).`, result: "ok", confirm: "none" });
    } catch {
      // The route already served its own data; a failed count leaves no read record.
    }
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

/**
 * Read the desk at call time so a write uses the methods that exist now.
 *
 * The whole interface is forwarded, including the optional entries. Earlier
 * batches added desk methods without adding them here, so those tools were
 * registered but could not reach the desk through McpService. This list now
 * tracks the interface; the highlights suite exercises a read and a write
 * through this seam.
 */
export function boundDesk(read: () => McpReadDesk): McpReadDesk {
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
    startEmbeddedBot: () => forward(read().startEmbeddedBot),
    stopEmbeddedBot: () => forward(read().stopEmbeddedBot),
    polls: () => read().polls(),
    audit: () => read().audit(),
    askProfiles: () => forward(read().askProfiles),
    saveAskProfile: (profile) => forward(read().saveAskProfile, profile),
    deleteAskProfile: (id) => forward(read().deleteAskProfile, id),
    clearAskMemory: (id) => forward(read().clearAskMemory, id),
    testAskText: (id, question, personaId) => forward(read().testAskText, id, question, personaId),
    saveSpeechSettings: (patch) => forward(read().saveSpeechSettings, patch),
    settings: () => forward(read().settings),
    saveSettings: (patch) => forward(read().saveSettings, patch),
    setUpdateAutoCheck: (on) => forward(read().setUpdateAutoCheck, on),
    connections: () => forward(read().connections),
    updateStatus: () => forward(read().updateStatus),
    highlightsSettings: () => forward(read().highlightsSettings),
    highlightsRuns: () => forward(read().highlightsRuns),
    highlightsRun: (runId) => forward(read().highlightsRun, runId),
    highlightsSources: () => forward(read().highlightsSources),
    highlightsSessions: () => forward(read().highlightsSessions),
    highlightsPool: () => forward(read().highlightsPool),
    highlightsCompilationAvailability: () => forward(read().highlightsCompilationAvailability),
    highlightsSourceDurations: (paths) => forward(read().highlightsSourceDurations, paths),
    highlightsCandidateList: (runId) => forward(read().highlightsCandidateList, runId),
    highlightsCandidates: (runId) => forward(read().highlightsCandidates, runId),
    highlightsTranscript: (runId, page) => forward(read().highlightsTranscript, runId, page),
    highlightsSelection: (runId) => forward(read().highlightsSelection, runId),
    highlightsProposal: (runId) => forward(read().highlightsProposal, runId),
    highlightsReview: (runId) => forward(read().highlightsReview, runId),
    highlightsModelTarget: (feature) => forward(read().highlightsModelTarget, feature),
    highlightsBrains: () => forward(read().highlightsBrains),
    highlightsAwaiting: (runId) => forward(read().highlightsAwaiting, runId),
    highlightsPending: () => forward(read().highlightsPending),
    submitHighlightsProposal: (runId, step, content, label) => forward(read().submitHighlightsProposal, runId, step, content, label),
    reviseHighlightsProposal: (runId, step, content, label) => forward(read().reviseHighlightsProposal, runId, step, content, label),
    startHighlightRun: (sourcePath) => forward(read().startHighlightRun, sourcePath),
    startHighlightSession: (sessionId) => forward(read().startHighlightSession, sessionId),
    startHighlightCompilation: (input) => forward(read().startHighlightCompilation, input),
    startHighlightCompilationFromPool: (entryIds) => forward(read().startHighlightCompilationFromPool, entryIds),
    cancelHighlightRun: (runId) => forward(read().cancelHighlightRun, runId),
    retryHighlightRun: (runId) => forward(read().retryHighlightRun, runId),
    discardHighlightRun: (runId) => forward(read().discardHighlightRun, runId),
    saveHighlightsSelection: (runId, picks) => forward(read().saveHighlightsSelection, runId, picks),
    proposeHighlightsSelection: (runId) => forward(read().proposeHighlightsSelection, runId),
    draftHighlightsTitles: (runId) => forward(read().draftHighlightsTitles, runId),
    startHighlightsReview: (runId, lines) => forward(read().startHighlightsReview, runId, lines),
    approveHighlightsReview: (runId) => forward(read().approveHighlightsReview, runId),
    rejectHighlightsReview: (runId) => forward(read().rejectHighlightsReview, runId),
    renderHighlightsReview: (runId) => forward(read().renderHighlightsReview, runId),
    generateHighlightsThumbnails: (runId, input) => forward(read().generateHighlightsThumbnails, runId, input),
    chooseHighlightsThumbnail: (runId, option) => forward(read().chooseHighlightsThumbnail, runId, option),
    chooseHighlightsVodThumbnail: (runId, option, sourceKey) => forward(read().chooseHighlightsVodThumbnail, runId, option, sourceKey),
    saveHighlightsPool: (runId, collectionIds) => forward(read().saveHighlightsPool, runId, collectionIds),
    removeHighlightPoolEntry: (poolId) => forward(read().removeHighlightPoolEntry, poolId),
    deleteHighlightPoolCollection: (collectionId) => forward(read().deleteHighlightPoolCollection, collectionId),
    exportHighlightRun: (runId) => forward(read().exportHighlightRun, runId),
    publishHighlightRun: (runId) => forward(read().publishHighlightRun, runId),
    blockedWords: () => forward(read().blockedWords),
    saveBlockedWords: (input) => forward(read().saveBlockedWords, input),
    soundTimerTest: (id) => forward(read().soundTimerTest, id),
    ttsSkip: () => forward(read().ttsSkip),
    ttsPause: () => forward(read().ttsPause),
    ttsResume: () => forward(read().ttsResume),
    ttsSpeak: (text, name) => forward(read().ttsSpeak, text, name),
    alertSkip: () => forward(read().alertSkip),
    alertClear: () => forward(read().alertClear),
    highlightsMarker: () => forward(read().highlightsMarker),
    chatSend: (text, platforms) => forward(read().chatSend, text, platforms),
    chatSendSelf: (text, platforms) => forward(read().chatSendSelf, text, platforms),
    chatPin: (messageId, durationSeconds) => forward(read().chatPin, messageId, durationSeconds),
    chatUnpin: (messageId) => forward(read().chatUnpin, messageId),
    unbanRequests: () => forward(read().unbanRequests),
    resolveUnbanRequest: (requestId, decision, resolutionText) => forward(read().resolveUnbanRequest, requestId, decision, resolutionText),
    layoutShow: (layoutId) => forward(read().layoutShow, layoutId),
    saveOverlayScenes: (patch) => forward(read().saveOverlayScenes, patch),
    duplicateOverlayLayout: (layoutId) => forward(read().duplicateOverlayLayout, layoutId),
    createOverlayLayout: (sourceLayoutId, name) => forward(read().createOverlayLayout, sourceLayoutId, name),
    renameOverlayLayout: (layoutId, name) => forward(read().renameOverlayLayout, layoutId, name),
    deleteOverlayLayout: (layoutId) => forward(read().deleteOverlayLayout, layoutId),
    pressOverlayWidgetButton: (widgetId, fieldId) => forward(read().pressOverlayWidgetButton, widgetId, fieldId),
    resetOverlayGoal: (widgetId) => forward(read().resetOverlayGoal, widgetId),
    commandOverlayTimer: (widgetId, command) => forward(read().commandOverlayTimer, widgetId, command),
    widgetPackages: () => forward(read().widgetPackages),
    widgetRegistryUpdates: () => forward(read().widgetRegistryUpdates),
    obsScenes: () => forward(read().obsScenes),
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
    redeemCreate: (title, cost, extras) => forward(read().redeemCreate, title, cost, extras),
    redeemUpdate: (rewardId, patch) => forward(read().redeemUpdate, rewardId, patch),
    redeemDelete: (rewardId) => forward(read().redeemDelete, rewardId),
    commandDelete: (id) => forward(read().commandDelete, id),
    timerDelete: (id) => forward(read().timerDelete, id),
    saveCommand: (input) => forward(read().saveCommand, input),
    saveTimer: (input) => forward(read().saveTimer, input),
    saveHook: (input) => forward(read().saveHook, input),
    deleteHook: (id) => forward(read().deleteHook, id),
    testHook: (id) => forward(read().testHook, id),
    invokeBotCommand: (input) => forward(read().invokeBotCommand, input),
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
