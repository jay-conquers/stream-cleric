/**
 * Channel points and account import.
 * Reward edits go to the redeem engine. Import previews a paste or a signed-in
 * Twitch login, then apply writes commands and timers through the bot and
 * reward rows through the engine. A token used for a preview is not stored.
 */

import type { BotImportAddResult, ImportApplyResult, ImportedQuote, ImportPreview, TwitchRewardDraft } from "../shared/import-preview";
import type { BotFilters, FilterWord } from "../shared/bot-model";
import { redactError } from "../shared/redact";
import { jsonObject } from "../shared/record";
import { clampVolume, normalizePlacement, type ImportedMapping, type RedeemCreateFields, type RedeemMapping, type RedeemSnapshot, type RedeemWriteFields, type TwitchRewardRef } from "../shared/redeems";
import type { AuthState } from "../shared/types";
import { previewTwitchRewards, assertImportSize } from "../../packages/bot/src/index.ts";
import {
  deriveAccountImport,
  fetchAccountImportSource,
  fetchTwitchImport,
  sanitizeAccountSource,
  type AccountImportSource,
} from "./import-sources";
import { previewImport } from "./import-sources";
import type { RedeemEngine } from "./redeems/engine";

type RedeemDesk = Pick<
  RedeemEngine,
  | "refresh"
  | "saveMapping"
  | "createReward"
  | "updateTwitchReward"
  | "deleteReward"
  | "restoreHiddenReward"
  | "applyImported"
  | "test"
  | "skip"
  | "clearQueue"
  | "setAlertVolume"
  | "setShoutoutVolume"
>;

export interface RedeemImportDeps {
  engine: () => RedeemDesk | null;
  auth: () => AuthState;
  listRewards: (userId: string) => Promise<readonly TwitchRewardDraft[]>;
  addImported: (payload: unknown) => Promise<BotImportAddResult>;
  /**
   * The identities already saved in the current bot file, for the collision
   * annotation: a command/regular name, a command's aliases and slug id, and a
   * timer's case-insensitive name and id (#819).
   */
  botNames: () => Promise<{
    commands: readonly string[];
    timers: readonly string[];
    regulars: readonly string[];
    filters?: BotFilters;
    commandIds?: readonly string[];
    commandAliases?: readonly string[];
    timerIds?: readonly string[];
    quoteTexts?: readonly string[];
  }>;
  /** Apply the imported filter set's blocked words to the shared store as a replace. */
  replaceBlockedWords?: (before: readonly FilterWord[], after: readonly FilterWord[]) => Promise<void>;
}

/** The exact source Apply re-derives from. It is kept in the main process only. */
type ImportSourcePayload =
  | { kind: "pasted"; payload: unknown }
  | { kind: "account"; source: AccountImportSource }
  | { kind: "twitch"; rewards: readonly TwitchRewardDraft[] };

/** ONE derivation: source payload -> the exact rows the preview shows and Apply installs. */
function deriveImport(source: ImportSourcePayload): ImportPreview {
  if (source.kind === "pasted") return previewImport(source.payload);
  if (source.kind === "account") return deriveAccountImport(source.source);
  return previewTwitchRewards(source.rewards);
}

const FILTERS_REPLACE_NOTE = "Applying this import replaces the current spam protection settings with the imported ones.";

export class RedeemImportService {
  private readonly sources = new Map<string, ImportSourcePayload>();
  private nextSourceId = 0;

  constructor(private readonly deps: RedeemImportDeps) {}

  refresh(): Promise<RedeemSnapshot> {
    return this.engine().refresh();
  }

  save(mapping: RedeemMapping): Promise<RedeemSnapshot> {
    return this.engine().saveMapping(mapping);
  }

  create(title: string, cost: number, extras: RedeemCreateFields = {}): Promise<RedeemSnapshot> {
    return this.engine().createReward(title, cost, extras);
  }

  update(rewardId: string, patch: RedeemWriteFields): Promise<RedeemSnapshot> {
    return this.engine().updateTwitchReward(rewardId, patch);
  }

  delete(rewardId: string, title: string): Promise<RedeemSnapshot> {
    return this.engine().deleteReward(rewardId, title);
  }

  restore(rewardId: string): Promise<RedeemSnapshot> {
    return this.engine().restoreHiddenReward(rewardId);
  }

  test(rewardId: string, draft?: RedeemMapping): Promise<void> {
    return this.engine().test(rewardId, draft);
  }

  skip(): RedeemSnapshot {
    return this.engine().skip();
  }

  clear(): RedeemSnapshot {
    return this.engine().clearQueue();
  }

  setAlertVolume(volume: unknown): Promise<RedeemSnapshot> {
    return this.engine().setAlertVolume(volume);
  }

  setShoutoutVolume(volume: unknown): Promise<number> {
    return this.engine().setShoutoutVolume(volume);
  }

  async importTwitch(): Promise<ImportPreview> {
    const { preview, rewards } = await fetchTwitchImport(this.deps.auth(), (userId) => this.deps.listRewards(userId));
    if (rewards !== null) preview.importId = this.remember({ kind: "twitch", rewards });
    return this.annotate(preview);
  }

  async previewPasted(payload: unknown): Promise<ImportPreview> {
    // The hosted path caps its body at 1 MiB; the desktop entry uses the same
    // bound, before parsing (#818).
    assertImportSize(payload);
    return this.annotate(this.derive({ kind: "pasted", payload }));
  }

  async importAccount(secret: string): Promise<ImportPreview> {
    const source = sanitizeAccountSource(await fetchAccountImportSource(secret), secret.trim());
    return this.annotate(this.derive({ kind: "account", source }));
  }

  private derive(source: ImportSourcePayload): ImportPreview {
    const preview = deriveImport(source);
    preview.importId = this.remember(source);
    return preview;
  }

  /** Keep the source in the main process, bounded, so Apply can re-derive it. */
  private remember(source: ImportSourcePayload): string {
    const id = `import-${Date.now().toString(36)}-${(this.nextSourceId += 1).toString(36)}`;
    this.sources.set(id, source);
    while (this.sources.size > 8) {
      const oldest = this.sources.keys().next().value;
      if (oldest === undefined) break;
      this.sources.delete(oldest);
    }
    return id;
  }

  /**
   * Fill the preview's collision list from the current bot file, and deepen the
   * filter replace into plain consequences. Apply re-derives existence when it
   * runs, so a stale annotation can only mislabel, never corrupt.
   */
  private async annotate(preview: ImportPreview): Promise<ImportPreview> {
    try {
      const names = await this.deps.botNames();
      const collisions = collisionNames(preview, names);
      preview.collisions = collisions;
      // The merge appends regulars and quotes against the saved list and the
      // 500 cap, so show only what Apply can actually land (#812).
      const regularRoom = Math.max(0, 500 - names.regulars.length);
      const haveRegulars = new Set(names.regulars);
      preview.regulars = preview.regulars.filter((login) => !haveRegulars.has(login)).slice(0, regularRoom);
      const haveQuotes = new Set(names.quoteTexts ?? []);
      const quoteRoom = Math.max(0, 500 - haveQuotes.size);
      preview.quotes = preview.quotes.filter((quote) => !haveQuotes.has(quote.text)).slice(0, quoteRoom);
      if (preview.filters !== null) {
        this.discloseFilters(preview, names.filters ?? null);
        if (!preview.notes.includes(FILTERS_REPLACE_NOTE)) preview.notes.push(FILTERS_REPLACE_NOTE);
      }
    } catch {
      // The bot snapshot is not available; leave the collision list empty.
    }
    return preview;
  }

  /** Name the concrete consequences of replacing the filters object, including the shared blocked-word list. */
  private discloseFilters(preview: ImportPreview, current: BotFilters | null): void {
    if (preview.filters === null) return;
    const change = preview.filtersChange ?? {
      replaces: true,
      lines: ["Spam protection settings will be replaced with the imported ones."],
      blockedWordsChanged: false,
      blockedWordsAdded: [],
      blockedWordsRemoved: [],
    };
    const currentWords = new Set((current?.blacklist ?? []).map((word) => word.word));
    const importedWords = new Set(preview.filters.blacklist.map((word) => word.word));
    const added = [...importedWords].filter((word) => !currentWords.has(word));
    const removed = [...currentWords].filter((word) => !importedWords.has(word));
    const lines = [...change.lines];
    if (added.length > 0 || removed.length > 0) {
      lines.push(`Blocked words: ${added.length} added, ${removed.length} removed.`);
      lines.push("Blocked words are shared with Speech and Ask, so this change also affects their filtering.");
      if (added.length > 0) lines.push(`Added blocked words: ${added.slice(0, 12).join(", ")}${added.length > 12 ? ", and more" : ""}.`);
      if (removed.length > 0) lines.push(`Removed blocked words: ${removed.slice(0, 12).join(", ")}${removed.length > 12 ? ", and more" : ""}.`);
    }
    preview.filtersChange = {
      replaces: true,
      lines,
      blockedWordsChanged: added.length > 0 || removed.length > 0,
      blockedWordsAdded: added,
      blockedWordsRemoved: removed,
    };
  }

  async apply(payload: unknown): Promise<ImportApplyResult> {
    assertImportSize(payload);
    const row = jsonObject(payload) ?? {};
    const sourceId = typeof row.importId === "string" ? row.importId : "";
    const source = sourceId ? this.sources.get(sourceId) : undefined;
    const overwrite = row.overwrite === true;
    const result: ImportApplyResult = {
      commandsAdded: 0,
      timersAdded: 0,
      rewardsAdded: 0,
      rewardsFilled: 0,
      rewardsLeft: 0,
      commandsReplaced: 0,
      timersReplaced: 0,
      regularsAdded: 0,
      quotesAdded: 0,
      filtersApplied: false,
      skipped: [],
      error: "",
    };
    if (!source) {
      result.error = "Preview the import again before applying it.";
      return result;
    }
    // Apply RE-RUNS the derivation from the main-process source. Nothing the
    // renderer sent in the preview object is installed.
    const derived = deriveImport(source);
    const commands = derived.commands.slice(0, 200);
    const timers = derived.timers.slice(0, 100);
    const regulars = cleanRegulars(derived.regulars);
    const quotes = cleanQuotes(derived.quotes);
    const filters = derived.filters;
    const effects = cleanEffects(derived.effects);
    const twitch = cleanTwitchRewards(derived.twitchRewards);
    const hasBot = commands.length > 0 || timers.length > 0 || regulars.length > 0 || quotes.length > 0 || filters !== null;
    if (!hasBot && effects.length === 0 && twitch.length === 0) {
      result.error = "Nothing to import.";
      return result;
    }
    if (hasBot) {
      let before: BotFilters | null = null;
      if (filters !== null) {
        try {
          before = (await this.deps.botNames()).filters ?? null;
        } catch {
          before = null;
        }
      }
      try {
        const added = await this.deps.addImported({ commands, timers, regulars, quotes, filters, overwrite });
        result.commandsAdded = added.commandsAdded;
        result.timersAdded = added.timersAdded;
        result.commandsReplaced = added.commandsReplaced;
        result.timersReplaced = added.timersReplaced;
        result.regularsAdded = added.regularsAdded;
        result.quotesAdded = added.quotesAdded;
        result.filtersApplied = added.filtersApplied;
        result.skipped = added.skipped;
        // #783: an import's filter replace is authoritative for the bot's
        // blocked words, and the shared list must follow the same replace so a
        // later union sync cannot resurrect a word the import removed.
        if (added.filtersApplied && filters !== null && before !== null && this.deps.replaceBlockedWords) {
          try {
            await this.deps.replaceBlockedWords(before.blacklist, filters.blacklist);
          } catch (err) {
            result.error = [result.error, redactError(err)].filter(Boolean).join(" ");
          }
        }
      } catch (err) {
        result.error = redactError(err);
      }
    }
    if (effects.length > 0 || twitch.length > 0) {
      try {
        const rewards = await this.engine().applyImported(effects, twitch);
        result.rewardsAdded = rewards.added;
        result.rewardsFilled = rewards.filled;
        result.rewardsLeft = rewards.left;
      } catch (err) {
        result.error = [result.error, redactError(err)].filter(Boolean).join(" ");
      }
    }
    return result;
  }

  private engine(): RedeemDesk {
    const engine = this.deps.engine();
    if (!engine) throw new Error("Channel points are still starting.");
    return engine;
  }
}

function cleanEffects(value: unknown): ImportedMapping[] {
  if (!Array.isArray(value)) return [];
  const out: ImportedMapping[] = [];
  for (const item of value.slice(0, 50)) {
    const row = jsonObject(item);
    if (!row) continue;
    const title = typeof row.title === "string" ? row.title.trim().slice(0, 80) : "";
    const filePath = typeof row.filePath === "string" ? row.filePath.trim() : "";
    const action = row.action === "video" || row.action === "sound" ? row.action : null;
    if (!title || !filePath || !action || filePath.length > 500 || /^https?:\/\//i.test(filePath)) continue;
    out.push({
      twitchId: typeof row.twitchId === "string" ? row.twitchId.trim().slice(0, 80) : "",
      title,
      action,
      filePath,
      volume: clampVolume(row.volume),
      placement: action === "video" ? normalizePlacement(row.placement) : undefined,
    });
  }
  return out;
}

function cleanRegulars(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string").slice(0, 500);
}

function cleanQuotes(value: unknown): ImportedQuote[] {
  if (!Array.isArray(value)) return [];
  const out: ImportedQuote[] = [];
  for (const item of value.slice(0, 500)) {
    const row = jsonObject(item);
    if (!row) continue;
    const text = typeof row.text === "string" ? row.text.trim().slice(0, 400) : "";
    if (!text) continue;
    out.push({
      text,
      by: typeof row.by === "string" ? row.by.slice(0, 25) : "",
      at: typeof row.at === "number" && Number.isFinite(row.at) ? row.at : 0,
    });
  }
  return out;
}

function cleanTwitchRewards(value: unknown): TwitchRewardRef[] {
  if (!Array.isArray(value)) return [];
  const out: TwitchRewardRef[] = [];
  for (const item of value.slice(0, 50)) {
    const row = jsonObject(item);
    if (!row || typeof row.id !== "string" || typeof row.title !== "string") continue;
    const id = row.id.trim();
    const title = row.title.trim().slice(0, 80);
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id) || !title) continue;
    out.push({ id, title });
  }
  return out;
}

/**
 * The identities an imported command or timer can collide on, against the
 * saved file and within the payload: a command's name, every alias, and its
 * slug-derived id; a timer's case-insensitive name and id (#819). The names
 * that collided are reported through the same collision shape a name
 * collision has always used.
 */
function collisionNames(
  preview: ImportPreview,
  names: Awaited<ReturnType<RedeemImportDeps["botNames"]>>,
): ImportPreview["collisions"] {
  const key = (value: string): string => value.trim().toLowerCase();
  const existingCommands = new Set(
    [...names.commands, ...(names.commandIds ?? []), ...(names.commandAliases ?? [])].map(key).filter(Boolean),
  );
  const existingTimers = new Set([...names.timers, ...(names.timerIds ?? [])].map(key).filter(Boolean));
  const haveRegulars = new Set(names.regulars);

  const commandHits: string[] = [];
  const seenCommands = new Set<string>();
  for (const command of preview.commands) {
    const identities = [...new Set([command.name, ...command.aliases, command.id].map(key).filter(Boolean))];
    if (identities.some((identity) => existingCommands.has(identity) || seenCommands.has(identity))) commandHits.push(command.name);
    for (const identity of identities) seenCommands.add(identity);
  }

  const timerHits: string[] = [];
  const seenTimers = new Set<string>();
  for (const timer of preview.timers) {
    const identities = [...new Set([timer.name, timer.id].map(key).filter(Boolean))];
    if (identities.some((identity) => existingTimers.has(identity) || seenTimers.has(identity))) timerHits.push(timer.name);
    for (const identity of identities) seenTimers.add(identity);
  }

  return {
    commands: [...new Set(commandHits)],
    timers: [...new Set(timerHits)],
    regulars: [...new Set(preview.regulars.filter((login) => haveRegulars.has(login)))],
  };
}
