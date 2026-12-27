import type { ImportedQuote } from "../../../src/shared/import-preview.ts";
import type { BotCommand, BotTimer } from "./model.ts";

/**
 * The one dedupe/cap pipeline preview and Apply share (#812). A pasted payload
 * can repeat a command or timer name, or repeat a quote; the preview must count
 * what Apply will actually install, so both sides run these helpers in the
 * same order: dedupe within the payload by the identity the section uses, then
 * cap. The regular and quote caps are also applied against the saved list when
 * the desk annotates a preview, because those merges append rather than
 * replace.
 */
export const IMPORT_COMMAND_CAP = 200;
export const IMPORT_TIMER_CAP = 100;
export const IMPORT_REGULAR_CAP = 500;
export const IMPORT_QUOTE_CAP = 500;

/** Commands are identified by the exact name the store matches, as an import always has been. */
export function dedupeCommands(commands: readonly BotCommand[]): BotCommand[] {
  const seen = new Set<string>();
  const out: BotCommand[] = [];
  for (const command of commands) {
    if (seen.has(command.name)) continue;
    seen.add(command.name);
    out.push(command);
    if (out.length >= IMPORT_COMMAND_CAP) break;
  }
  return out;
}

/** Timer names match case-insensitively, the way the desk's collision check does. */
export function dedupeTimers(timers: readonly BotTimer[]): BotTimer[] {
  const seen = new Set<string>();
  const out: BotTimer[] = [];
  for (const timer of timers) {
    const key = timer.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(timer);
    if (out.length >= IMPORT_TIMER_CAP) break;
  }
  return out;
}

/** A quote's identity is its text: the merge has always skipped a repeated text. */
export function dedupeQuotes(quotes: readonly ImportedQuote[]): ImportedQuote[] {
  const seen = new Set<string>();
  const out: ImportedQuote[] = [];
  for (const quote of quotes) {
    if (seen.has(quote.text)) continue;
    seen.add(quote.text);
    out.push(quote);
    if (out.length >= IMPORT_QUOTE_CAP) break;
  }
  return out;
}
