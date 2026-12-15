/**
 * What the Ask page is allowed to see.
 * The API key, the import secret, and the provider body are not in these types.
 */

import type { AskProfile } from "./ask-ai";

export const ASK_KEY_REFUSED = "The API key was refused. Save a new key to replace it.";
export const ASK_KEY_MISSING = "No key is saved yet.";
export const ASK_VOICE_MISSING = "That voice is not installed. These clips use the current speech voice.";
export const ASK_REFUSAL = "The provider refused that question.";

export interface AskSpendView {
  spent: number;
  remaining: number | null;
  warn: boolean;
}

export interface AskProfileView {
  profile: AskProfile;
  keySaved: boolean;
  /** True when a webhook secret is stored. The secret itself is not on this view. */
  hookSaved: boolean;
  voiceNote: string;
  spend: AskSpendView;
  /** A short status line. Empty when the last call succeeded. */
  status: string;
  /** Recent questions are counted. Facts are the lines the streamer saved. */
  recall: { exchanges: number; facts: string[] };
}

export interface AskScreen {
  profiles: AskProfileView[];
  voices: string[];
  /** Set when ask.json was written by a newer build. Saving is refused. */
  message: string;
  /** True when ask.json is not on disk yet. The Ask page can then seed Jeeves. */
  missingFile?: boolean;
}

/** Import preview. The secret is not a field here. */
export interface AskImportView {
  found: boolean;
  command: string;
  unknownKeys: string[];
  secretPresent: boolean;
  optInWasOn: boolean;
  hookCommand: string;
  personaFile: string;
  hooks: string[];
  actions: string[];
}
