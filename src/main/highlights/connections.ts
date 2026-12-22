/**
 * The Highlights side of the shared Ask connection surface.
 *
 * Ask owns `ask.json` and `ask-keys.json`; this module only reads them through
 * `readAskConnections` and shapes the result for the service. The renderer
 * receives summaries (`id`, `label`, `model`, `hasKey`); the endpoint and key
 * stay in the main process.
 */

import { readAskConnections } from "../ask-service";
import type { HighlightsConnectionSummary } from "../../shared/highlights";

export interface HighlightsConnection extends HighlightsConnectionSummary {
  /** The full chat-completions URL. Never sent to the renderer or written to a run file. */
  endpoint: string;
  /** The saved key, or empty. Never sent to the renderer or written to a run file. */
  apiKey: string;
}

export interface HighlightsConnections {
  /** Usable connections, in Ask's order. The first one is the shared default. */
  list(): HighlightsConnectionSummary[];
  /**
   * Resolve a saved connection id. Empty follows the shared default; a stale
   * id falls back to that same default rather than erroring.
   */
  resolve(connectionId: string): HighlightsConnection | null;
}

/** A resolver over the live Ask files. Re-read on every call so a new key or profile is seen. */
export function askHighlightsConnections(configDir: () => string): HighlightsConnections {
  const read = () => readAskConnections(configDir());
  return {
    list: () => read().map((connection) => summaryOf(connection)),
    resolve: (connectionId: string) => {
      const all = read();
      const wanted = connectionId.trim();
      const chosen = (wanted ? all.find((connection) => connection.id === wanted) : undefined) ?? all[0];
      return chosen ? { ...chosen, hasKey: chosen.apiKey.trim() !== "" } : null;
    },
  };
}

function summaryOf(connection: { id: string; label: string; model: string; apiKey: string }): HighlightsConnectionSummary {
  return {
    id: connection.id,
    label: connection.label,
    model: connection.model,
    hasKey: connection.apiKey.trim() !== "",
  };
}
