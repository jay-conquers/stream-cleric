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
    const json = (await response.json().catch(() => ({}))) as { error?: string };
    if (response.status === 401) throw new Error("The bot server rejected the admin token.");
    if (response.status === 429 && pathname === "/api/action-say") throw new Error("rate");
    if (!response.ok) throw new Error(typeof json.error === "string" ? json.error : `The bot server returned HTTP ${response.status}.`);
    return json;
  }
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
    Array.isArray(row.timers) &&
    record(row.filters) &&
    Array.isArray(row.quotes) &&
    record(row.thanks) &&
    record(row.shoutout) &&
    Array.isArray(row.hooks) &&
    Array.isArray(row.log) &&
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
