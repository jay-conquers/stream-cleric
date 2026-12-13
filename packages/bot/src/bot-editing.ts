import { normalizeCommand, normalizeFilters, normalizeShoutout, normalizeTimer, type BotCommand, type BotTimer } from "./model.ts";
import { importQuoteList, normalizeQuotes } from "./quotes.ts";
import { normalizeHook, normalizeHooks, redactHookUrl, sampleHookPayload } from "./chat-hook.ts";
import { callChatHook } from "./chat-hook-send.ts";
import { channelIdFromJwt, importStreamElements } from "./se.ts";
import { normalizeThanks } from "./thanks.ts";
import { readYoutubeTokens } from "./store.ts";
import { DomainError, hookError } from "./errors.ts";
import { asRecord } from "./values.ts";
import { BotState } from "./bot-state.ts";
import type { ChannelTokenBridge } from "./service.ts";

export class BotEditing extends BotState {
  setChannelTokenBridge(bridge: ChannelTokenBridge | null): void {
    this.bridge = bridge;
  }


  apiKey(): string {
    return this.secrets.apiKey;
  }


  sessionSecret(): string {
    return this.secrets.sessionSecret;
  }


  exportConfig(): Record<string, unknown> {
    return {
      exportedAt: new Date().toISOString(),
      channelLogin: this.file.channelLogin,
      broadcasterId: this.file.broadcasterId,
      youtubeChannelId: this.file.youtubeChannelId,
      accounts: this.file.accounts,
      commands: this.file.commands,
      timers: this.file.timers,
      filters: this.file.filters,
      quotes: this.file.quotes,
      thanks: this.file.thanks,
      shoutout: this.file.shoutout,
      hooks: this.file.hooks,
    };
  }


  importConfig(payload: unknown): Promise<void> {
    const row = asRecord(payload) ?? {};
    const commands = Array.isArray(row.commands) ? row.commands.map(normalizeCommand).filter((item): item is BotCommand => item !== null) : this.file.commands;
    const timers = Array.isArray(row.timers) ? row.timers.map(normalizeTimer).filter((item): item is BotTimer => item !== null) : this.file.timers;
    const filters = row.filters ? normalizeFilters(row.filters) : this.file.filters;
    const channelLogin = typeof row.channelLogin === "string" ? row.channelLogin : this.file.channelLogin;
    const broadcasterId = typeof row.broadcasterId === "string" ? row.broadcasterId : this.file.broadcasterId;
    const quotes = Array.isArray(row.quotes) ? (row.replaceQuotes === true ? normalizeQuotes(row.quotes) : importQuoteList(row.quotes, this.file.quotes)) : this.file.quotes;
    const thanks = row.thanks ? normalizeThanks(row.thanks) : this.file.thanks;
    const shoutout = row.shoutout ? normalizeShoutout(row.shoutout) : this.file.shoutout;
    const hooks = Array.isArray(row.hooks) ? normalizeHooks(row.hooks) : this.file.hooks;
    return this.rememberConfig({ ...this.file, commands, timers, filters, channelLogin, broadcasterId, quotes, thanks, shoutout, hooks });
  }


  importTokens(payload: unknown): Promise<void> {
    const row = asRecord(payload) ?? {};
    if (typeof row.accessToken !== "string" || typeof row.refreshToken !== "string" || typeof row.userId !== "string" || typeof row.login !== "string") {
      throw new DomainError("That token file is missing the bot session.");
    }
    this.tokens = {
      clientId: typeof row.clientId === "string" ? row.clientId : this.deps.clientId(),
      accessToken: row.accessToken,
      refreshToken: row.refreshToken,
      expiresAt: typeof row.expiresAt === "number" ? row.expiresAt : Date.now() + 3600_000,
      scopes: Array.isArray(row.scopes) ? row.scopes.filter((item): item is string => typeof item === "string") : [],
      userId: row.userId,
      login: row.login,
    };
    const pending = this.store.saveTokens(this.tokens);
    return pending.then(() => {
      void this.connect();
    });
  }


  importYoutubeTokens(payload: unknown): Promise<void> {
    const tokens = readYoutubeTokens(payload);
    if (!tokens) throw new DomainError("That token file is missing the YouTube session.");
    this.youtubeTokens = tokens;
    const pending = this.store.saveYoutubeTokens(tokens);
    this.deps.onAccountsChanged?.();
    void this.registry.get("youtube")?.reconnect();
    return pending;
  }


  saveGoogleClient(input: unknown): Promise<void> {
    const row = asRecord(input) ?? {};
    const current = this.store.loadGoogleClient();
    const clientId = typeof row.clientId === "string" ? row.clientId.trim() : current.clientId;
    const clientSecret = typeof row.clientSecret === "string" ? row.clientSecret : "";
    if (!clientId) throw new DomainError("Add a Google client ID.");
    return this.store.saveGoogleClient({ clientId, clientSecret });
  }


  saveCommand(input: unknown): Promise<void> {
    const command = normalizeCommand(input);
    if (!command) throw new DomainError("That command needs a name and a response.");
    const index = this.file.commands.findIndex((item) => item.id === command.id || item.name === command.name);
    const commands = [...this.file.commands];
    const row = asRecord(input);
    if (index >= 0) {
      const previous = commands[index];
      commands[index] = {
        ...command,
        id: previous?.id ?? command.id,
        aliases: command.aliases.length > 0 ? command.aliases : previous?.aliases ?? [],
        keywords: Array.isArray(row?.keywords) ? command.keywords ?? [] : previous?.keywords ?? command.keywords ?? [],
        count: previous?.count ?? command.count,
        platforms: row && "platforms" in row ? command.platforms : previous?.platforms ?? command.platforms,
      };
    } else commands.push(command);
    return this.rememberConfig({ ...this.file, commands });
  }


  deleteCommand(id: string): Promise<void> {
    return this.rememberConfig({ ...this.file, commands: this.file.commands.filter((item) => item.id !== id) });
  }


  saveHook(input: unknown): Promise<void> {
    const hook = normalizeHook(input);
    if (!hook) throw new DomainError("A hook needs a name, a command such as !ask, and an https address. http is only allowed for localhost.");
    const row = asRecord(input);
    const index = this.file.hooks.findIndex((item) => item.id === hook.id || item.name.toLowerCase() === hook.name.toLowerCase());
    const hooks = [...this.file.hooks];
    if (index >= 0) {
      const previous = hooks[index];
      const clearSecret = row?.clearSecret === true;
      hooks[index] = {
        ...hook,
        id: previous?.id ?? hook.id,
        secret: clearSecret ? "" : hook.secret || previous?.secret || "",
        keywords: Array.isArray(row?.keywords) ? hook.keywords : previous?.keywords ?? hook.keywords,
      };
    } else hooks.push(hook);
    return this.rememberConfig({ ...this.file, hooks: hooks.slice(0, 20) });
  }


  deleteHook(id: string): Promise<void> {
    return this.rememberConfig({ ...this.file, hooks: this.file.hooks.filter((item) => item.id !== id) });
  }


  async testHook(id: string): Promise<{ ok: boolean; status: number; ms: number; detail: string }> {
    const hook = this.file.hooks.find((item) => item.id === id);
    if (!hook) throw new DomainError("That hook is not saved.");
    const started = Date.now();
    try {
      const result = await callChatHook(hook, sampleHookPayload(hook), this.fetchImpl());
      const detail = result.reply ? result.reply.slice(0, 120) : "No chat reply.";
      this.pushLog({ t: Date.now(), action: "hook", user: "", text: `${hook.name} test HTTP ${result.status} ${result.ms}ms`, by: "bot" });
      return { ok: true, status: result.status, ms: result.ms, detail };
    } catch (err) {
      const detail = hookError(err);
      this.pushLog({ t: Date.now(), action: "hook", user: "", text: `${hook.name} test failed: ${detail}`, by: "bot" });
      this.deps.log("error", "chat hook test failed", { hook: hook.name, url: redactHookUrl(hook.url), message: detail });
      return { ok: false, status: 0, ms: Date.now() - started, detail };
    }
  }


  saveExtras(input: unknown): Promise<void> {
    const row = asRecord(input) ?? {};
    const thanks = "thanks" in row ? normalizeThanks(row.thanks) : this.file.thanks;
    const shoutout = "shoutout" in row ? normalizeShoutout(row.shoutout) : this.file.shoutout;
    let quotes = this.file.quotes;
    if (Array.isArray(row.quotes)) quotes = row.replaceQuotes === true ? normalizeQuotes(row.quotes) : importQuoteList(row.quotes, this.file.quotes);
    return this.rememberConfig({ ...this.file, thanks, shoutout, quotes });
  }

  /** A notice the desk already kept (toggle on, not a duplicate). The bot may thank them. */

  saveTimer(input: unknown, now = Date.now()): Promise<void> {
    const timer = normalizeTimer(input);
    if (!timer) throw new DomainError("That timer needs a name and at least one message.");
    const row = asRecord(input);
    const explicitId = typeof row?.id === "string" && row.id.trim() ? timer.id : "";
    const timers = [...this.file.timers];
    let index = explicitId ? timers.findIndex((item) => item.id === explicitId) : -1;
    if (index < 0 && !explicitId) index = timers.findIndex((item) => item.name.toLowerCase() === timer.name.toLowerCase());
    if (index >= 0) {
      const previous = timers[index];
      if (!previous) return Promise.resolve();
      const messagesChanged = previous.messages.join("\n") !== timer.messages.join("\n");
      const liveTimingChanged = previous.intervalSec !== timer.intervalSec || previous.minChatLines !== timer.minChatLines || previous.mode !== timer.mode;
      const offlineTimingChanged =
        previous.offlineIntervalSec !== timer.offlineIntervalSec || previous.offlineMinChatLines !== timer.offlineMinChatLines || previous.mode !== timer.mode;
      const messageIndex = messagesChanged ? 0 : Math.min(previous.messageIndex, Math.max(0, timer.messages.length - 1));
      timers[index] = {
        ...timer,
        id: previous.id,
        messageIndex,
        message: timer.messages[messageIndex] ?? timer.message,
        linesSince: liveTimingChanged ? 0 : previous.linesSince,
        lastFiredAt: liveTimingChanged ? now : previous.lastFiredAt,
        offlineLinesSince: offlineTimingChanged ? 0 : previous.offlineLinesSince,
        offlineLastFiredAt: offlineTimingChanged ? now : previous.offlineLastFiredAt,
        platforms: row && "platforms" in row ? timer.platforms : previous.platforms,
      };
    } else timers.push(timer);
    return this.rememberConfig({ ...this.file, timers });
  }


  deleteTimer(id: string): Promise<void> {
    return this.rememberConfig({ ...this.file, timers: this.file.timers.filter((item) => item.id !== id) });
  }


  saveFilters(input: unknown): Promise<void> {
    const row = asRecord(input) ?? {};
    const links = asRecord(row.links);
    const caps = asRecord(row.caps);
    const symbols = asRecord(row.symbols);
    return this.rememberConfig({
      ...this.file,
      filters: normalizeFilters({
        ...this.file.filters,
        ...row,
        links: { ...this.file.filters.links, ...(links ?? {}) },
        caps: { ...this.file.filters.caps, ...(caps ?? {}) },
        symbols: { ...this.file.filters.symbols, ...(symbols ?? {}) },
      }),
    });
  }


  async importSe(jwt?: string): Promise<void> {
    const token = typeof jwt === "string" ? jwt.trim() : "";
    if (!token) throw new DomainError("Paste a StreamElements JWT. It is used for this read and is not saved.");
    if (token.split(".").length < 3) throw new DomainError("That does not look like a StreamElements JWT.");
    const fetchImpl = this.fetchImpl();
    let channel = channelIdFromJwt(token);
    if (!channel) {
      const me = await fetchImpl("https://api.streamelements.com/kappa/v2/channels/me", { headers: { Authorization: `Bearer ${token}` } });
      if (!me.ok) throw new DomainError("StreamElements rejected that JWT.", 502);
      const body = (await me.json()) as { _id?: string };
      channel = typeof body._id === "string" ? body._id : "";
    }
    if (!/^[a-f0-9]{24}$/i.test(channel)) throw new DomainError("StreamElements did not say which channel this JWT belongs to.", 502);
    const headers = { Authorization: `Bearer ${token}` };
    const [commandsRes, timersRes] = await Promise.all([
      fetchImpl(`https://api.streamelements.com/kappa/v2/bot/commands/${channel}`, { headers }),
      fetchImpl(`https://api.streamelements.com/kappa/v2/bot/timers/${channel}`, { headers }),
    ]);
    if (!commandsRes.ok) throw new DomainError("StreamElements did not return commands.", 502);
    const imported = importStreamElements(await commandsRes.json(), timersRes.ok ? await timersRes.json() : []);
    await this.mergeImport(imported.commands, imported.timers);
    this.deps.log("info", "imported streamelements bot data", { commands: String(imported.commands.length), timers: String(imported.timers.length) });
  }


  importJson(payload: unknown): Promise<void> {
    const imported = importStreamElements(payload, payload);
    const row = asRecord(payload) ?? {};
    const commands = imported.commands.length ? imported.commands : (Array.isArray(row.commands) ? row.commands.map(normalizeCommand).filter((item): item is BotCommand => item !== null) : []);
    const timers = imported.timers.length ? imported.timers : (Array.isArray(row.timers) ? row.timers.map(normalizeTimer).filter((item): item is BotTimer => item !== null) : []);
    if (commands.length === 0 && timers.length === 0) throw new DomainError("That JSON did not contain commands or timers.");
    return this.mergeImport(commands, timers);
  }


  /**
   * Add commands and timers whose names are not already saved.
   * An existing command or timer is left as it is, including its response.
   */
  addImported(payload: unknown): Promise<{ commandsAdded: number; timersAdded: number; skipped: string[] }> {
    const row = asRecord(payload) ?? {};
    const commands = Array.isArray(row.commands)
      ? row.commands.map(normalizeCommand).filter((item): item is BotCommand => item !== null && item.response.trim().length > 0).slice(0, 200)
      : [];
    const timers = Array.isArray(row.timers)
      ? row.timers.map(normalizeTimer).filter((item): item is BotTimer => item !== null).slice(0, 100)
      : [];
    const haveCommands = new Set(this.file.commands.map((command) => command.name));
    const haveTimers = new Set(this.file.timers.map((timer) => timer.name.toLowerCase()));
    const skipped: string[] = [];
    const addCommands: BotCommand[] = [];
    const addTimers: BotTimer[] = [];
    for (const command of commands) {
      if (haveCommands.has(command.name)) {
        skipped.push(`Command !${command.name} is already saved.`);
        continue;
      }
      haveCommands.add(command.name);
      addCommands.push(command);
    }
    for (const timer of timers) {
      if (haveTimers.has(timer.name.toLowerCase())) {
        skipped.push(`Timer ${timer.name} is already saved.`);
        continue;
      }
      haveTimers.add(timer.name.toLowerCase());
      addTimers.push(timer);
    }
    const result = { commandsAdded: addCommands.length, timersAdded: addTimers.length, skipped };
    if (addCommands.length === 0 && addTimers.length === 0) return Promise.resolve(result);
    return this.rememberConfig({
      ...this.file,
      commands: [...this.file.commands, ...addCommands],
      timers: [...this.file.timers, ...addTimers],
    }).then(() => result);
  }


  protected mergeImport(commands: BotCommand[], timers: BotTimer[]): Promise<void> {
    const names = new Set(commands.map((command) => command.name));
    const kept = this.file.commands.filter((command) => !names.has(command.name));
    const timerNames = new Set(timers.map((timer) => timer.name));
    const keptTimers = this.file.timers.filter((timer) => !timerNames.has(timer.name));
    return this.rememberConfig({ ...this.file, commands: [...kept, ...commands], timers: [...keptTimers, ...timers] });
  }

}
