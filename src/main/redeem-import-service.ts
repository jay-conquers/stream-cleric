/**
 * Channel points and account import.
 * Reward edits go to the redeem engine. Import previews a paste or a signed-in
 * Twitch login, then apply writes commands and timers through the bot and
 * reward rows through the engine. A token used for a preview is not stored.
 */

import type { BotImportAddResult, ImportApplyResult, ImportedQuote, ImportPreview, TwitchRewardDraft } from "../shared/import-preview";
import { redactError } from "../shared/redact";
import { jsonObject } from "../shared/record";
import { clampVolume, normalizePlacement, type ImportedMapping, type RedeemCreateFields, type RedeemMapping, type RedeemSnapshot, type RedeemWriteFields, type TwitchRewardRef } from "../shared/redeems";
import type { AuthState } from "../shared/types";
import { fetchAccountImport, previewImport, previewTwitchLogin } from "./import-sources";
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
  /** The names already saved in the current bot file, for the collision annotation. */
  botNames: () => Promise<{ commands: readonly string[]; timers: readonly string[]; regulars: readonly string[] }>;
}

const FILTERS_REPLACE_NOTE = "Applying this import replaces the current spam protection settings with the imported ones.";

export class RedeemImportService {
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

  importTwitch(): Promise<ImportPreview> {
    return previewTwitchLogin(this.deps.auth(), (userId) => this.deps.listRewards(userId));
  }

  async previewPasted(payload: unknown): Promise<ImportPreview> {
    return this.annotate(previewImport(payload));
  }

  async importAccount(secret: string): Promise<ImportPreview> {
    return this.annotate(await fetchAccountImport(secret));
  }

  /**
   * Fill the preview's collision list from the current bot file, and note a
   * filter replace. Apply re-derives existence when it runs, so a stale
   * annotation can only mislabel, never corrupt.
   */
  private async annotate(preview: ImportPreview): Promise<ImportPreview> {
    try {
      const names = await this.deps.botNames();
      const haveCommands = new Set(names.commands);
      const haveTimers = new Set(names.timers.map((name) => name.toLowerCase()));
      const haveRegulars = new Set(names.regulars);
      preview.collisions = {
        commands: preview.commands.filter((command) => haveCommands.has(command.name)).map((command) => command.name),
        timers: preview.timers.filter((timer) => haveTimers.has(timer.name.toLowerCase())).map((timer) => timer.name),
        regulars: preview.regulars.filter((login) => haveRegulars.has(login)),
      };
      if (preview.filters !== null && !preview.notes.includes(FILTERS_REPLACE_NOTE)) {
        preview.notes.push(FILTERS_REPLACE_NOTE);
      }
    } catch {
      // The bot snapshot is not available; leave the collision list empty.
    }
    return preview;
  }

  async apply(payload: unknown): Promise<ImportApplyResult> {
    const row = jsonObject(payload) ?? {};
    const overwrite = row.overwrite === true;
    const commands = Array.isArray(row.commands) ? row.commands.slice(0, 200) : [];
    const timers = Array.isArray(row.timers) ? row.timers.slice(0, 100) : [];
    const regulars = cleanRegulars(row.regulars);
    const quotes = cleanQuotes(row.quotes);
    const filters = cleanFilters(row.filters);
    const effects = cleanEffects(row.effects);
    const twitch = cleanTwitchRewards(row.twitchRewards);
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
    const hasBot = commands.length > 0 || timers.length > 0 || regulars.length > 0 || quotes.length > 0 || filters !== null;
    if (!hasBot && effects.length === 0 && twitch.length === 0) {
      result.error = "Nothing to import.";
      return result;
    }
    if (hasBot) {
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

function cleanFilters(value: unknown): Record<string, unknown> | null {
  return jsonObject(value);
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
