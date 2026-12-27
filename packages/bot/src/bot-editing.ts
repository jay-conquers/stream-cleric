import { canonicalExportFiles } from "./bot-export.ts";
import type { BotImportAddResult } from "../../../src/shared/import-preview.ts";
import { commandRecord, hookRecord, listRecord, timerRecord, VIA_DESK, VIA_IMPORT, type BotChange, type BotChangeVia } from "./change-log.ts";
import { COMMAND_CAP, normalizeCommand, normalizeFilters, normalizeRegulars, normalizeShoutout, normalizeTimer, type BotCommand, type BotFile, type BotTimer } from "./model.ts";
import { importQuoteList, normalizeQuotes } from "./quotes.ts";
import { dedupeCommands, dedupeTimers } from "./import-merge.ts";
import { normalizeHook, normalizeHooks, redactHookUrl, sampleHookPayload } from "./chat-hook.ts";
import { callChatHook } from "./chat-hook-send.ts";
import { channelIdFromJwt, importStreamElements } from "./se.ts";
import { normalizeThanks } from "./thanks.ts";
import { readYoutubeTokens } from "./store.ts";
import { DomainError, hookError } from "./errors.ts";
import { asRecord } from "./values.ts";
import { BotState } from "./bot-state.ts";
import type { ChannelTokenBridge } from "./service.ts";

/** The shared import bound lives here too, so callers that import the editing layer get one definition (#818). */
export { IMPORT_BODY_LIMIT, ImportTooLargeError, assertImportSize, importPayloadBytes } from "./import-limits.ts";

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
      regulars: this.file.regulars,
    };
  }


  /**
   * The canonical export (#713): configuration only, with a Markdown summary.
   * Both strings are ready to download. exportConfig above stays the raw
   * backup/restore artifact and is deliberately unchanged.
   */
  exportCanonical(now = Date.now()): { json: string; summary: string } {
    return canonicalExportFiles(this.file, now);
  }


  /**
   * Replace the config with an imported one. Each area the import carried
   * is recorded as one entry with the row counts before and after. The rows
   * are not recorded: an import is a bulk change, and the record says how
   * much it replaced.
   */
  importConfig(payload: unknown, via: BotChangeVia = VIA_IMPORT): Promise<void> {
    const row = asRecord(payload) ?? {};
    const before = this.file;
    const commands = Array.isArray(row.commands) ? row.commands.map(normalizeCommand).filter((item): item is BotCommand => item !== null) : this.file.commands;
    const timers = Array.isArray(row.timers) ? row.timers.map(normalizeTimer).filter((item): item is BotTimer => item !== null) : this.file.timers;
    const filters = row.filters ? normalizeFilters(row.filters) : this.file.filters;
    const channelLogin = typeof row.channelLogin === "string" ? row.channelLogin : this.file.channelLogin;
    const broadcasterId = typeof row.broadcasterId === "string" ? row.broadcasterId : this.file.broadcasterId;
    const quotes = Array.isArray(row.quotes) ? (row.replaceQuotes === true ? normalizeQuotes(row.quotes) : importQuoteList(row.quotes, this.file.quotes)) : this.file.quotes;
    const thanks = row.thanks ? normalizeThanks(row.thanks) : this.file.thanks;
    const shoutout = row.shoutout ? normalizeShoutout(row.shoutout) : this.file.shoutout;
    const hooks = Array.isArray(row.hooks) ? normalizeHooks(row.hooks) : this.file.hooks;
    const regulars = Array.isArray(row.regulars) ? normalizeRegulars(row.regulars) : this.file.regulars;
    const next = { ...this.file, commands, timers, filters, channelLogin, broadcasterId, quotes, thanks, shoutout, hooks, regulars };
    return this.rememberConfig(next, importedConfigChanges(row, before, next, via));
  }


  /**
   * A bot Twitch session from a token file. The entry holds the session as
   * the token file does, access and refresh tokens included, for redactDeep
   * to mark both: the record shows that a session is present and never what
   * could be used as one.
   */
  importTokens(payload: unknown, via: BotChangeVia = VIA_IMPORT): Promise<void> {
    const row = asRecord(payload) ?? {};
    if (typeof row.accessToken !== "string" || typeof row.refreshToken !== "string" || typeof row.userId !== "string" || typeof row.login !== "string") {
      throw new DomainError("That token file is missing the bot session.");
    }
    const before = this.tokens;
    this.tokens = {
      clientId: typeof row.clientId === "string" ? row.clientId : this.deps.clientId(),
      accessToken: row.accessToken,
      refreshToken: row.refreshToken,
      expiresAt: typeof row.expiresAt === "number" ? row.expiresAt : Date.now() + 3600_000,
      scopes: Array.isArray(row.scopes) ? row.scopes.filter((item): item is string => typeof item === "string") : [],
      userId: row.userId,
      login: row.login,
    };
    const change: BotChange = { area: "import", op: "replace", name: "twitch session", before: before ? { ...before } : null, after: { ...this.tokens }, via };
    return this.recordWhenSaved(this.store.saveTokens(this.tokens), [change]).then(() => {
      void this.connect();
    });
  }


  /** A bot YouTube session from a token file, recorded the way importTokens records a Twitch one. */
  importYoutubeTokens(payload: unknown, via: BotChangeVia = VIA_IMPORT): Promise<void> {
    const tokens = readYoutubeTokens(payload);
    if (!tokens) throw new DomainError("That token file is missing the YouTube session.");
    const before = this.youtubeTokens;
    this.youtubeTokens = tokens;
    const pending = this.store.saveYoutubeTokens(tokens);
    this.deps.onAccountsChanged?.();
    void this.registry.get("youtube")?.reconnect();
    const change: BotChange = { area: "import", op: "replace", name: "youtube session", before: before ? { ...before } : null, after: { ...tokens }, via };
    return this.recordWhenSaved(pending, [change]);
  }


  /** The Google client the YouTube account signs in with. Its secret is in the entry for redactDeep to mark, on both sides. */
  saveGoogleClient(input: unknown, via: BotChangeVia = VIA_DESK): Promise<void> {
    const row = asRecord(input) ?? {};
    const before = this.store.loadGoogleClient();
    const clientId = typeof row.clientId === "string" ? row.clientId.trim() : before.clientId;
    const clientSecret = typeof row.clientSecret === "string" ? row.clientSecret : "";
    if (!clientId) throw new DomainError("Add a Google client ID.");
    const pending = this.store.saveGoogleClient({ clientId, clientSecret });
    const change: BotChange = { area: "accounts", op: "update", name: "google client", before, after: this.store.loadGoogleClient(), via };
    return this.recordWhenSaved(pending, [change]);
  }


  /** Save one command. A new one is an add; one already saved is an update, with the row it was and the row it is now. */
  saveCommand(input: unknown, via: BotChangeVia = VIA_DESK): Promise<void> {
    const command = normalizeCommand(input);
    if (!command) throw new DomainError("That command needs a name and a response.");
    const index = this.file.commands.findIndex((item) => item.id === command.id || item.name === command.name);
    const commands = [...this.file.commands];
    const row = asRecord(input);
    const previous = index >= 0 ? commands[index] : undefined;
    if (index >= 0) {
      commands[index] = {
        ...command,
        id: previous?.id ?? command.id,
        aliases: Array.isArray(row?.aliases) ? command.aliases : previous?.aliases ?? command.aliases,
        keywords: Array.isArray(row?.keywords) ? command.keywords ?? [] : previous?.keywords ?? command.keywords ?? [],
        count: previous?.count ?? command.count,
        platforms: row && "platforms" in row ? command.platforms : previous?.platforms ?? command.platforms,
      };
    } else commands.push(command);
    const saved = index >= 0 ? commands[index] : command;
    // The list keeps COMMAND_CAP commands. A new one past the last is not saved, so it is not recorded either.
    const changes: BotChange[] = previous
      ? [{ area: "commands", op: "update", name: command.name, before: commandRecord(previous), after: commandRecord(saved), via }]
      : this.file.commands.length < COMMAND_CAP
        ? [{ area: "commands", op: "add", name: command.name, after: commandRecord(saved), via }]
        : [];
    return this.rememberConfig({ ...this.file, commands }, changes);
  }


  /** Delete one command. An id that matches nothing changes nothing, and is not recorded. */
  deleteCommand(id: string, via: BotChangeVia = VIA_DESK): Promise<void> {
    const previous = this.file.commands.find((item) => item.id === id);
    const changes: BotChange[] = previous ? [{ area: "commands", op: "delete", name: previous.name, before: commandRecord(previous), via }] : [];
    return this.rememberConfig({ ...this.file, commands: this.file.commands.filter((item) => item.id !== id) }, changes);
  }


  /**
   * Save one hook. Its URL is recorded as the host and the shape of its path
   * (redactUrlShape), and its secret is left for redactDeep to mark. The list
   * keeps 20 hooks and a new one past the last is not saved, so it is not
   * recorded either.
   */
  saveHook(input: unknown, via: BotChangeVia = VIA_DESK): Promise<void> {
    const hook = normalizeHook(input);
    if (!hook) throw new DomainError("A hook needs a name, a command such as !ask, and an https address. http is only allowed for localhost.");
    const row = asRecord(input);
    const index = this.file.hooks.findIndex((item) => item.id === hook.id || item.name.toLowerCase() === hook.name.toLowerCase());
    const hooks = [...this.file.hooks];
    const previous = index >= 0 ? hooks[index] : undefined;
    if (index >= 0) {
      const clearSecret = row?.clearSecret === true;
      hooks[index] = {
        ...hook,
        id: previous?.id ?? hook.id,
        secret: clearSecret ? "" : hook.secret || previous?.secret || "",
        keywords: Array.isArray(row?.keywords) ? hook.keywords : previous?.keywords ?? hook.keywords,
      };
    } else hooks.push(hook);
    const saved = index >= 0 ? hooks[index] : hook;
    const savedHooks = hooks.slice(0, 20);
    const changes: BotChange[] = previous
      ? [{ area: "hooks", op: "update", name: hook.name, before: hookRecord(previous), after: hookRecord(saved), via }]
      : savedHooks.includes(saved)
        ? [{ area: "hooks", op: "add", name: hook.name, after: hookRecord(saved), via }]
        : [];
    return this.rememberConfig({ ...this.file, hooks: savedHooks }, changes);
  }


  /** Delete one hook. An id that matches nothing changes nothing, and is not recorded. */
  deleteHook(id: string, via: BotChangeVia = VIA_DESK): Promise<void> {
    const previous = this.file.hooks.find((item) => item.id === id);
    const changes: BotChange[] = previous ? [{ area: "hooks", op: "delete", name: previous.name, before: hookRecord(previous), via }] : [];
    return this.rememberConfig({ ...this.file, hooks: this.file.hooks.filter((item) => item.id !== id) }, changes);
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


  /**
   * Save the thanks, shoutout, and quotes settings. Each one the save changed
   * is one entry. Quotes are a list, so that entry holds the rows that left
   * and the rows that arrived, not the whole list.
   */
  saveExtras(input: unknown, via: BotChangeVia = VIA_DESK): Promise<void> {
    const row = asRecord(input) ?? {};
    const before = this.file;
    const thanks = "thanks" in row ? normalizeThanks(row.thanks) : this.file.thanks;
    const shoutout = "shoutout" in row ? normalizeShoutout(row.shoutout) : this.file.shoutout;
    let quotes = this.file.quotes;
    if (Array.isArray(row.quotes)) quotes = row.replaceQuotes === true ? normalizeQuotes(row.quotes) : importQuoteList(row.quotes, this.file.quotes);
    const changes: BotChange[] = [];
    if (thanks !== before.thanks) changes.push({ area: "extras", op: "update", name: "thanks", before: before.thanks, after: thanks, via });
    if (shoutout !== before.shoutout) changes.push({ area: "extras", op: "update", name: "shoutout", before: before.shoutout, after: shoutout, via });
    if (quotes !== before.quotes) {
      // A quote is known by its number and its text: a replaced list numbers its quotes again, so the number alone would miss a quote that changed.
      const changed = listRecord(before.quotes, quotes, (quote) => `${quote.id}:${quote.text}`);
      changes.push({
        area: "extras",
        op: row.replaceQuotes === true ? "replace" : "update",
        name: "quotes",
        before: { count: before.quotes.length, removed: changed.removed },
        after: { count: quotes.length, added: changed.added },
        via,
      });
    }
    return this.rememberConfig({ ...this.file, thanks, shoutout, quotes }, changes);
  }

  /** A notice the desk already kept (toggle on, not a duplicate). The bot may thank them. */

  /** Save one timer, recorded the way saveCommand records a command. The chat engine's schedule on the row is left out of both sides. */
  saveTimer(input: unknown, now = Date.now(), via: BotChangeVia = VIA_DESK): Promise<void> {
    const timer = normalizeTimer(input);
    if (!timer) throw new DomainError("That timer needs a name and at least one message.");
    const row = asRecord(input);
    const explicitId = typeof row?.id === "string" && row.id.trim() ? timer.id : "";
    const timers = [...this.file.timers];
    let index = explicitId ? timers.findIndex((item) => item.id === explicitId) : -1;
    if (index < 0 && !explicitId) index = timers.findIndex((item) => item.name.toLowerCase() === timer.name.toLowerCase());
    const previous = index >= 0 ? timers[index] : undefined;
    if (index >= 0) {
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
    const saved = index >= 0 ? timers[index] : timer;
    const change: BotChange = previous
      ? { area: "timers", op: "update", name: timer.name, before: timerRecord(previous), after: timerRecord(saved), via }
      : { area: "timers", op: "add", name: timer.name, after: timerRecord(saved), via };
    return this.rememberConfig({ ...this.file, timers }, [change]);
  }


  /** Delete one timer. An id that matches nothing changes nothing, and is not recorded. */
  deleteTimer(id: string, via: BotChangeVia = VIA_DESK): Promise<void> {
    const previous = this.file.timers.find((item) => item.id === id);
    const changes: BotChange[] = previous ? [{ area: "timers", op: "delete", name: previous.name, before: timerRecord(previous), via }] : [];
    return this.rememberConfig({ ...this.file, timers: this.file.timers.filter((item) => item.id !== id) }, changes);
  }


  /**
   * Save the filters. One entry holds the rules as they were and as they are
   * now. The blocked and allowed word lists are a list each, so each side
   * holds the words that left or arrived rather than the whole list.
   */
  saveFilters(input: unknown, via: BotChangeVia = VIA_DESK): Promise<void> {
    const row = asRecord(input) ?? {};
    const before = this.file.filters;
    const links = asRecord(row.links);
    const caps = asRecord(row.caps);
    const symbols = asRecord(row.symbols);
    const filters = normalizeFilters({
      ...before,
      ...row,
      links: { ...before.links, ...(links ?? {}) },
      caps: { ...before.caps, ...(caps ?? {}) },
      symbols: { ...before.symbols, ...(symbols ?? {}) },
    });
    const blocked = listRecord(before.blacklist, filters.blacklist, (rule) => rule.word.toLowerCase());
    const allowed = listRecord(before.whitelist, filters.whitelist, (word) => word);
    const change: BotChange = {
      area: "filters",
      op: "update",
      name: "filters",
      before: filterRecord(before, { blocked: blocked.removed, allowed: allowed.removed }),
      after: filterRecord(filters, { blocked: blocked.added, allowed: allowed.added }),
      via,
    };
    return this.rememberConfig({ ...this.file, filters }, [change]);
  }


  /**
   * Save the regulars list. The list is normalized on the way in (the same
   * normalization the file loader applies), and one change entry records it
   * when it actually changed. A save that lands on the same list records
   * nothing, the way a delete that matches nothing records nothing.
   */
  saveRegulars(input: unknown, via: BotChangeVia = VIA_DESK): Promise<void> {
    // The desk passes the list straight through; the HTTP route wraps it in an
    // object because a JSON body has to be an object. Both land on the same
    // list and normalize the same way.
    const list = Array.isArray(input) ? input : asRecord(input)?.regulars;
    const next = normalizeRegulars(list);
    const before = this.file.regulars;
    const same = before.length === next.length && before.every((login, index) => login === next[index]);
    if (same) return Promise.resolve();
    const change: BotChange = { area: "regulars", op: "update", name: "Regulars", before: [...before], after: [...next], via };
    return this.rememberConfig({ ...this.file, regulars: next }, [change]);
  }


  /** Import from StreamElements. The JWT is used for this read and never saved, so it is never in the record either. */
  async importSe(jwt?: string, via: BotChangeVia = VIA_IMPORT): Promise<void> {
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
    await this.mergeImport(imported.commands, imported.timers, "streamelements", via);
    this.deps.log("info", "imported streamelements bot data", { commands: String(imported.commands.length), timers: String(imported.timers.length) });
  }


  /** Import commands and timers from JSON, in the StreamElements shape or the bot's own export shape. */
  importJson(payload: unknown, via: BotChangeVia = VIA_IMPORT): Promise<void> {
    const imported = importStreamElements(payload, payload);
    const row = asRecord(payload) ?? {};
    const commands = imported.commands.length ? imported.commands : (Array.isArray(row.commands) ? row.commands.map(normalizeCommand).filter((item): item is BotCommand => item !== null) : []);
    const timers = imported.timers.length ? imported.timers : (Array.isArray(row.timers) ? row.timers.map(normalizeTimer).filter((item): item is BotTimer => item !== null) : []);
    if (commands.length === 0 && timers.length === 0) throw new DomainError("That JSON did not contain commands or timers.");
    return this.mergeImport(commands, timers, "json", via);
  }


  /**
   * Add commands and timers whose names are not already saved, plus the
   * regulars, quotes, and filters the import carried. An existing command or
   * timer is left as it is, including its response, unless the import asks to
   * overwrite, in which case a name collision replaces the saved row. Each
   * area it added to or replaced is recorded with the counts before and
   * after, never the rows.
   */
  addImported(payload: unknown, via: BotChangeVia = VIA_IMPORT): Promise<BotImportAddResult> {
    const row = asRecord(payload) ?? {};
    const overwrite = row.overwrite === true;
    const commands = Array.isArray(row.commands)
      ? dedupeCommands(row.commands.map(normalizeCommand).filter((item): item is BotCommand => item !== null))
      : [];
    const timers = Array.isArray(row.timers)
      ? dedupeTimers(row.timers.map(normalizeTimer).filter((item): item is BotTimer => item !== null))
      : [];

    const result: BotImportAddResult = {
      commandsAdded: 0,
      timersAdded: 0,
      commandsReplaced: 0,
      timersReplaced: 0,
      regularsAdded: 0,
      quotesAdded: 0,
      filtersApplied: false,
      skipped: [],
    };

    const changes: BotChange[] = [];
    const next = { ...this.file };

    // Commands: a name collision is skipped, or replaces the saved row on overwrite.
    // An import is also refused when an alias or slug-derived id would collide,
    // because a later id-based edit or delete would hit the wrong row (#819).
    const commandNames = new Set(commands.map((command) => command.name));
    const keptCommands = this.file.commands.filter((command) => !commandNames.has(command.name));
    const addedCommands = commands.filter((command) => !this.file.commands.some((existing) => existing.name === command.name));
    if (overwrite) {
      result.commandsReplaced = this.file.commands.length - keptCommands.length;
      result.commandsAdded = addedCommands.length;
      if (commands.length > 0) {
        // Two rows in one payload that share an alias or id must not both land.
        const seenIdentities = new Set<string>();
        const uniqueIncoming: BotCommand[] = [];
        for (const command of commands) {
          const identities = commandIdentities(command);
          if (identities.some((identity) => seenIdentities.has(identity))) {
            result.skipped.push(`Command !${command.name} collides with another imported command.`);
            continue;
          }
          for (const identity of identities) seenIdentities.add(identity);
          uniqueIncoming.push(command);
        }
        next.commands = [...keptCommands, ...uniqueIncoming];
        result.commandsAdded = uniqueIncoming.filter((command) => !this.file.commands.some((existing) => existing.name === command.name)).length;
        changes.push({
          area: "commands",
          op: "replace",
          name: "add",
          before: { count: this.file.commands.length },
          after: { count: next.commands.length, imported: uniqueIncoming.length },
          via,
        });
      }
    } else {
      const have = new Set<string>();
      for (const existing of this.file.commands) for (const identity of commandIdentities(existing)) have.add(identity);
      const addCommands: BotCommand[] = [];
      for (const command of commands) {
        const identities = commandIdentities(command);
        if (identities.some((identity) => have.has(identity))) {
          result.skipped.push(`Command !${command.name} is already saved.`);
          continue;
        }
        for (const identity of identities) have.add(identity);
        addCommands.push(command);
      }
      result.commandsAdded = addCommands.length;
      if (addCommands.length > 0) {
        next.commands = [...this.file.commands, ...addCommands];
        changes.push({
          area: "commands",
          op: "add",
          name: "add",
          before: { count: this.file.commands.length },
          after: { count: next.commands.length, added: addCommands.length },
          via,
        });
      }
    }

    // Timers: names match case-insensitively, the way the desk's collision check does.
    // A slug-derived id is part of a timer's identity too.
    const timerNames = new Set(timers.map((timer) => timer.name.toLowerCase()));
    const keptTimers = this.file.timers.filter((timer) => !timerNames.has(timer.name.toLowerCase()));
    const addedTimers = timers.filter((timer) => !this.file.timers.some((existing) => existing.name.toLowerCase() === timer.name.toLowerCase()));
    if (overwrite) {
      result.timersReplaced = this.file.timers.length - keptTimers.length;
      result.timersAdded = addedTimers.length;
      if (timers.length > 0) {
        const seenIdentities = new Set<string>();
        const uniqueIncoming: BotTimer[] = [];
        for (const timer of timers) {
          const identities = timerIdentities(timer);
          if (identities.some((identity) => seenIdentities.has(identity))) {
            result.skipped.push(`Timer ${timer.name} collides with another imported timer.`);
            continue;
          }
          for (const identity of identities) seenIdentities.add(identity);
          uniqueIncoming.push(timer);
        }
        next.timers = [...keptTimers, ...uniqueIncoming];
        result.timersAdded = uniqueIncoming.filter((timer) => !this.file.timers.some((existing) => existing.name.toLowerCase() === timer.name.toLowerCase())).length;
        changes.push({
          area: "timers",
          op: "replace",
          name: "add",
          before: { count: this.file.timers.length },
          after: { count: next.timers.length, imported: uniqueIncoming.length },
          via,
        });
      }
    } else {
      const have = new Set<string>();
      for (const existing of this.file.timers) for (const identity of timerIdentities(existing)) have.add(identity);
      const addTimers: BotTimer[] = [];
      for (const timer of timers) {
        const identities = timerIdentities(timer);
        if (identities.some((identity) => have.has(identity))) {
          result.skipped.push(`Timer ${timer.name} is already saved.`);
          continue;
        }
        for (const identity of identities) have.add(identity);
        addTimers.push(timer);
      }
      result.timersAdded = addTimers.length;
      if (addTimers.length > 0) {
        next.timers = [...this.file.timers, ...addTimers];
        changes.push({
          area: "timers",
          op: "add",
          name: "add",
          before: { count: this.file.timers.length },
          after: { count: next.timers.length, added: addTimers.length },
          via,
        });
      }
    }

    // Regulars: add names not already present, capped by the model (500).
    if (Array.isArray(row.regulars)) {
      const have = new Set(this.file.regulars);
      const added: string[] = [];
      for (const login of normalizeRegulars(row.regulars)) {
        if (have.has(login)) continue;
        if (this.file.regulars.length + added.length >= 500) break;
        have.add(login);
        added.push(login);
      }
      result.regularsAdded = added.length;
      if (added.length > 0) {
        next.regulars = [...this.file.regulars, ...added];
        changes.push({
          area: "regulars",
          op: "add",
          name: "Regulars",
          before: { count: this.file.regulars.length },
          after: { count: next.regulars.length, added: added.length },
          via,
        });
      }
    }

    // Quotes: merge through importQuoteList, counting what actually landed.
    if (Array.isArray(row.quotes)) {
      const merged = importQuoteList(row.quotes, this.file.quotes);
      const added = merged.length - this.file.quotes.length;
      result.quotesAdded = added;
      if (added > 0) {
        next.quotes = merged;
        changes.push({
          area: "extras",
          op: "add",
          name: "quotes",
          before: { count: this.file.quotes.length },
          after: { count: merged.length, added },
          via,
        });
      }
    }

    // Filters: a non-null set replaces the whole filters object.
    if (row.filters !== undefined && row.filters !== null) {
      const filters = normalizeFilters(row.filters);
      result.filtersApplied = true;
      next.filters = filters;
      changes.push({
        area: "filters",
        op: "replace",
        name: "add",
        before: { blocked: this.file.filters.blacklist.length, allowed: this.file.filters.whitelist.length },
        after: { blocked: filters.blacklist.length, allowed: filters.whitelist.length },
        via,
      });
    }

    if (changes.length === 0) return Promise.resolve(result);
    return this.rememberConfig(next, changes).then(() => result);
  }


  /**
   * Merge an import: a command or timer the import names replaces the saved
   * one, and the rest are added. That is a bulk change, so each area the
   * import carried is one entry with the counts before and after, never the
   * rows. An area it carried nothing for is not recorded.
   */
  protected mergeImport(commands: BotCommand[], timers: BotTimer[], source: string, via: BotChangeVia): Promise<void> {
    const uniqueCommands = dedupeCommands(commands);
    const uniqueTimers = dedupeTimers(timers);
    const names = new Set(uniqueCommands.map((command) => command.name));
    const kept = this.file.commands.filter((command) => !names.has(command.name));
    const timerNames = new Set(uniqueTimers.map((timer) => timer.name));
    const keptTimers = this.file.timers.filter((timer) => !timerNames.has(timer.name));
    const changes: BotChange[] = [];
    if (uniqueCommands.length > 0) {
      changes.push({
        area: "commands",
        op: "replace",
        name: source,
        before: { count: this.file.commands.length },
        after: { count: kept.length + uniqueCommands.length, imported: uniqueCommands.length },
        via,
      });
    }
    if (uniqueTimers.length > 0) {
      changes.push({
        area: "timers",
        op: "replace",
        name: source,
        before: { count: this.file.timers.length },
        after: { count: keptTimers.length + uniqueTimers.length, imported: uniqueTimers.length },
        via,
      });
    }
    return this.rememberConfig({ ...this.file, commands: [...kept, ...uniqueCommands], timers: [...keptTimers, ...uniqueTimers] }, changes);
  }

}

/** The filters as a record holds them: the rules, and for each word list only the words that left or arrived on that side. */
function filterRecord(filters: BotFile["filters"], lists: { blocked: unknown[]; allowed: unknown[] }): Record<string, unknown> {
  return {
    links: filters.links,
    caps: filters.caps,
    symbols: filters.symbols,
    permitSec: filters.permitSec,
    platforms: filters.platforms,
    blacklistExemptRegulars: filters.blacklistExemptRegulars,
    presetDecided: filters.presetDecided,
    blacklist: lists.blocked,
    whitelist: lists.allowed,
  };
}

/**
 * What an imported config changed, one entry per area it carried. The
 * import's channel is recorded too, when it moved the bot to another
 * channel. An area the import did not carry is left alone and is not
 * recorded.
 */
function importedConfigChanges(row: Record<string, unknown>, before: BotFile, next: BotFile, via: BotChangeVia): BotChange[] {
  const changes: BotChange[] = [];
  const list = (area: BotChange["area"], was: unknown[], now: unknown[], op: BotChange["op"] = "replace"): void => {
    changes.push({ area, op, name: "config", before: { count: was.length }, after: { count: now.length }, via });
  };
  if (Array.isArray(row.commands)) list("commands", before.commands, next.commands);
  if (Array.isArray(row.timers)) list("timers", before.timers, next.timers);
  if (Array.isArray(row.hooks)) list("hooks", before.hooks, next.hooks);
  if (Array.isArray(row.regulars)) list("regulars", before.regulars, next.regulars);
  if (Array.isArray(row.quotes)) list("extras", before.quotes, next.quotes, row.replaceQuotes === true ? "replace" : "add");
  if (row.filters) {
    changes.push({
      area: "filters",
      op: "replace",
      name: "config",
      before: { blocked: before.filters.blacklist.length, allowed: before.filters.whitelist.length },
      after: { blocked: next.filters.blacklist.length, allowed: next.filters.whitelist.length },
      via,
    });
  }
  if (row.thanks) {
    changes.push({ area: "extras", op: "replace", name: "config", before: { enabled: enabledThanks(before.thanks) }, after: { enabled: enabledThanks(next.thanks) }, via });
  }
  if (row.shoutout) {
    // The template is the content, so it is left out; who may use the shoutout is the setting.
    changes.push({
      area: "extras",
      op: "replace",
      name: "config",
      before: { audience: shoutoutAudience(before.shoutout) },
      after: { audience: shoutoutAudience(next.shoutout) },
      via,
    });
  }
  const was = { channel: before.channelLogin, broadcasterId: before.broadcasterId };
  const now = { channel: next.channelLogin, broadcasterId: next.broadcasterId };
  if (was.channel !== now.channel || was.broadcasterId !== now.broadcasterId) {
    changes.push({ area: "import", op: "update", name: "config", before: was, after: now, via });
  }
  return changes;
}

/** How many thank-yous are turned on. */
function enabledThanks(thanks: BotFile["thanks"]): number {
  return Object.values(thanks).filter((item) => item.enabled).length;
}

/** The groups that may use the shoutout. */
function shoutoutAudience(shoutout: BotFile["shoutout"]): string[] {
  return Object.entries(shoutout.audience).filter(([, allowed]) => allowed).map(([group]) => group);
}

/** The identities a saved or imported command can be reached by: name, aliases, and slug id (#819). */
function commandIdentities(command: BotCommand): string[] {
  const key = (value: string): string => value.trim().toLowerCase();
  return [...new Set([command.name, ...command.aliases, command.id].map(key).filter(Boolean))];
}

/** The identities a saved or imported timer can be reached by: case-insensitive name and slug id (#819). */
function timerIdentities(timer: BotTimer): string[] {
  const key = (value: string): string => value.trim().toLowerCase();
  return [...new Set([timer.name, timer.id].map(key).filter(Boolean))];
}
