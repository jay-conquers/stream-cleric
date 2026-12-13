import type { ActionSayPlatform, ActionSayResult } from "../shared/action-say.ts";
import type { BotSnapshot } from "../shared/bot-snapshot.ts";

/** Talks to a bot process on Fly (or any HTTPS host) with the admin token. */
export class RemoteBot {
  constructor(
    private readonly origin: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  state(): Promise<BotSnapshot> {
    return this.send("GET", "/api/state");
  }

  login(): Promise<BotSnapshot> {
    return this.send("POST", "/api/login");
  }

  logout(): Promise<BotSnapshot> {
    return this.send("POST", "/api/logout");
  }

  saveCommand(body: unknown): Promise<BotSnapshot> {
    return this.send("POST", "/api/commands", body);
  }

  deleteCommand(id: string): Promise<BotSnapshot> {
    return this.send("POST", "/api/commands/delete", { id });
  }

  saveTimer(body: unknown): Promise<BotSnapshot> {
    return this.send("POST", "/api/timers", body);
  }

  deleteTimer(id: string): Promise<BotSnapshot> {
    return this.send("POST", "/api/timers/delete", { id });
  }

  saveFilters(body: unknown): Promise<BotSnapshot> {
    return this.send("POST", "/api/filters", body);
  }

  saveExtras(body: unknown): Promise<BotSnapshot> {
    return this.send("POST", "/api/extras", body);
  }

  saveHook(body: unknown): Promise<BotSnapshot> {
    return this.send("POST", "/api/hooks", body);
  }

  deleteHook(id: string): Promise<BotSnapshot> {
    return this.send("POST", "/api/hooks/delete", { id });
  }

  async testHook(id: string): Promise<{ ok: boolean; status: number; ms: number; detail: string }> {
    const json: unknown = await this.request("POST", "/api/hooks/test", { id });
    const row = json && typeof json === "object" ? (json as { ok?: unknown; status?: unknown; ms?: unknown; detail?: unknown }) : {};
    return {
      ok: row.ok === true,
      status: typeof row.status === "number" ? row.status : 0,
      ms: typeof row.ms === "number" ? row.ms : 0,
      detail: typeof row.detail === "string" ? row.detail : "",
    };
  }

  importSe(jwt = ""): Promise<BotSnapshot> {
    return this.send("POST", "/api/import/streamelements", { jwt });
  }

  importJson(body: unknown): Promise<BotSnapshot> {
    return this.send("POST", "/api/import/json", body);
  }

  async addImported(body: unknown): Promise<{ commandsAdded: number; timersAdded: number; skipped: string[] }> {
    const json: unknown = await this.request("POST", "/api/import/add", body);
    const row = json && typeof json === "object" ? (json as { commandsAdded?: unknown; timersAdded?: unknown; skipped?: unknown }) : {};
    return {
      commandsAdded: typeof row.commandsAdded === "number" ? row.commandsAdded : 0,
      timersAdded: typeof row.timersAdded === "number" ? row.timersAdded : 0,
      skipped: Array.isArray(row.skipped) ? row.skipped.filter((item): item is string => typeof item === "string") : [],
    };
  }

  exportConfig(): Promise<unknown> {
    return this.request("GET", "/api/export");
  }

  youtubeLogin(): Promise<BotSnapshot> {
    return this.send("POST", "/api/youtube/login");
  }

  youtubeLogout(): Promise<BotSnapshot> {
    return this.send("POST", "/api/youtube/logout");
  }

  youtubeCancel(): Promise<BotSnapshot> {
    return this.send("POST", "/api/youtube/cancel");
  }

  saveAccounts(body: unknown): Promise<BotSnapshot> {
    return this.send("POST", "/api/accounts", body);
  }

  saveGoogleClient(body: unknown): Promise<BotSnapshot> {
    return this.send("POST", "/api/google-client", body);
  }

  importYoutubeTokens(body: unknown): Promise<BotSnapshot> {
    return this.send("POST", "/api/import/youtube-tokens", body);
  }

  setEnabledPlatforms(enabled: readonly string[]): Promise<BotSnapshot> {
    return this.send("POST", "/api/platforms", { enabled: [...enabled] });
  }

  async postActionChat(text: string, platforms: readonly ActionSayPlatform[]): Promise<ActionSayResult> {
    const json: unknown = await this.request("POST", "/api/action-say", { text, platforms: [...platforms] });
    if (!isActionSayResult(json)) throw new Error("The bot did not say whether the line posted.");
    return json;
  }

  /** A snapshot call. The answer is shape-checked before the renderer sees it. */
  private async send(method: string, pathname: string, body?: unknown): Promise<BotSnapshot> {
    const json: unknown = await this.request(method, pathname, body);
    if (!isBotSnapshot(json)) throw new Error("The bot sent back something this desk could not read.");
    return json;
  }

  private async request(method: string, pathname: string, body?: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.origin}${pathname}`, {
        method,
        headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new Error(`Can't reach the bot server at ${this.origin}.`);
    }
    const text = await readCapped(response);
    let json: unknown = {};
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      json = {};
    }
    const errorField = json && typeof json === "object" ? (json as { error?: unknown }).error : undefined;
    if (response.status === 401) throw new Error("The bot server rejected the admin token.");
    if (response.status === 429 && pathname === "/api/action-say") throw new Error("rate");
    if (!response.ok) throw new Error(typeof errorField === "string" ? errorField : `The bot server returned HTTP ${response.status}.`);
    return json;
  }
}

/** A snapshot is small. Anything past this is a broken or hostile server, not a bot. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/**
 * Reads a response body with a hard cap, so a server cannot make the desk
 * buffer and parse an unbounded body. The declared length is refused up
 * front; a streamed body is cut off the moment it passes the cap.
 */
async function readCapped(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new Error("The bot sent back more than this desk will read.");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error("The bot sent back more than this desk will read.");
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * The fields the bot page reads, with their types. A version-skewed bot or a
 * proxy error page answering 200 fails here instead of reaching the renderer
 * as a cast. Fields a newer bot adds are ignored, not rejected.
 */
export function isBotSnapshot(value: unknown): value is BotSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  const record = (item: unknown): boolean => Boolean(item) && typeof item === "object" && !Array.isArray(item);
  const prompt = (item: unknown): boolean => item === null || record(item);
  const fields = (item: unknown): Record<string, unknown> => item as Record<string, unknown>;
  // The elements are checked too: the renderer dereferences these fields,
  // so a type-confused element must fail here rather than arrive as a cast.
  const command = (item: unknown): boolean =>
    record(item) &&
    typeof fields(item).id === "string" &&
    typeof fields(item).name === "string" &&
    typeof fields(item).response === "string" &&
    typeof fields(item).enabled === "boolean" &&
    typeof fields(item).count === "number";
  const timer = (item: unknown): boolean =>
    record(item) &&
    typeof fields(item).id === "string" &&
    typeof fields(item).name === "string" &&
    typeof fields(item).message === "string" &&
    typeof fields(item).enabled === "boolean" &&
    Array.isArray(fields(item).messages) &&
    (fields(item).messages as unknown[]).every((line) => typeof line === "string");
  const hook = (item: unknown): boolean =>
    record(item) &&
    typeof fields(item).id === "string" &&
    typeof fields(item).name === "string" &&
    typeof fields(item).trigger === "string" &&
    typeof fields(item).url === "string" &&
    typeof fields(item).enabled === "boolean";
  const logEntry = (item: unknown): boolean =>
    record(item) &&
    typeof fields(item).t === "number" &&
    typeof fields(item).action === "string" &&
    typeof fields(item).user === "string" &&
    typeof fields(item).text === "string" &&
    typeof fields(item).by === "string";
  return (
    typeof row.connected === "boolean" &&
    typeof row.status === "string" &&
    (typeof row.botLogin === "string" || row.botLogin === null) &&
    typeof row.channelLogin === "string" &&
    typeof row.broadcasterId === "string" &&
    typeof row.portalUrl === "string" &&
    typeof row.redirectUri === "string" &&
    prompt(row.login) &&
    Array.isArray(row.commands) &&
    row.commands.every(command) &&
    Array.isArray(row.timers) &&
    row.timers.every(timer) &&
    record(row.filters) &&
    Array.isArray(row.quotes) &&
    record(row.thanks) &&
    record(row.shoutout) &&
    Array.isArray(row.hooks) &&
    row.hooks.every(hook) &&
    Array.isArray(row.log) &&
    row.log.every(logEntry) &&
    typeof row.seJwtSet === "boolean" &&
    Array.isArray(row.platforms) &&
    prompt(row.youtubeLogin) &&
    typeof row.youtubeRedirectUri === "string" &&
    typeof row.googleClientId === "string" &&
    typeof row.googleClientSecretSet === "boolean" &&
    typeof row.googleClientFromEnv === "boolean" &&
    typeof row.youtubeApiPoll === "boolean"
  );
}

function isActionSayResult(value: unknown): value is ActionSayResult {
  if (!value || typeof value !== "object" || !("results" in value)) return false;
  const results = (value as { results?: unknown }).results;
  return Array.isArray(results) && results.every((row) => {
    if (!row || typeof row !== "object") return false;
    const item = row as { platform?: unknown; posted?: unknown };
    return (item.platform === "twitch" || item.platform === "youtube" || item.platform === "kick") && typeof item.posted === "boolean";
  });
}
