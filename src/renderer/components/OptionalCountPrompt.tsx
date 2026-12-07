import type { ReactNode } from "react";
import {
  OPTIONAL_COUNT_STALE,
  TWITCH_SUBS_ALLOW,
  TWITCH_SUBS_ERROR,
  TWITCH_SUBS_SCOPE,
  YOUTUBE_MEMBERS_ALLOW,
  YOUTUBE_MEMBERS_ERROR,
  YOUTUBE_MEMBERS_SCOPE,
  optionalCountWanted,
  scopeGranted,
  type OptionalCountKey,
  type OptionalCountNotice,
  type OptionalCountNotices,
} from "../../shared/optional-counts";

export interface CountEditorNote {
  key: OptionalCountKey;
  kind: "allow" | "error" | "stale";
  line: string;
}

/** The one line the editor shows. Nothing here starts a login. */
export function countEditorNote(input: {
  key: OptionalCountKey;
  wanted: boolean;
  granted: boolean;
  notice: OptionalCountNotice;
}): CountEditorNote | null {
  if (!input.wanted) return null;
  if (input.notice === "error") {
    return {
      key: input.key,
      kind: "error",
      line: input.key === "twitch.subs" ? TWITCH_SUBS_ERROR : YOUTUBE_MEMBERS_ERROR,
    };
  }
  if (input.notice === "stale") return { key: input.key, kind: "stale", line: OPTIONAL_COUNT_STALE };
  if (!input.granted) {
    return {
      key: input.key,
      kind: "allow",
      line: input.key === "twitch.subs" ? TWITCH_SUBS_ALLOW : YOUTUBE_MEMBERS_ALLOW,
    };
  }
  return null;
}

export function OptionalCountPrompt({
  note,
  onAllow,
}: {
  note: CountEditorNote;
  onAllow?: (which: "twitch" | "youtube") => void;
}): ReactNode {
  const which = note.key === "twitch.subs" ? "twitch" : "youtube";
  return (
    <p className="form-note" data-optional-count={note.key} data-optional-count-kind={note.kind}>
      {note.line}
      {note.kind === "stale" ? null : (
        <button type="button" onClick={() => onAllow?.(which)}>
          Allow
        </button>
      )}
    </p>
  );
}

/**
 * Shown when the open layout or an installed package lists the key.
 * The Allow button is the only control that can start the extra login.
 */
export function OptionalCountLayoutNotes({
  widgets,
  packagePermissions,
  twitchScopes,
  youtubeScopes,
  notices,
  onAllow,
}: {
  widgets: readonly { settings?: unknown }[];
  packagePermissions: readonly (readonly string[])[];
  twitchScopes: readonly string[];
  youtubeScopes: readonly string[];
  notices: OptionalCountNotices;
  onAllow?: (which: "twitch" | "youtube") => void;
}): ReactNode {
  const notes = [
    countEditorNote({
      key: "twitch.subs",
      wanted: optionalCountWanted({ settingsOn: false, widgets, packagePermissions, key: "twitch.subs" }),
      granted: scopeGranted(twitchScopes, TWITCH_SUBS_SCOPE),
      notice: notices.twitch,
    }),
    countEditorNote({
      key: "youtube.members",
      wanted: optionalCountWanted({ settingsOn: false, widgets, packagePermissions, key: "youtube.members" }),
      granted: scopeGranted(youtubeScopes, YOUTUBE_MEMBERS_SCOPE),
      notice: notices.youtube,
    }),
  ].filter((note): note is CountEditorNote => note !== null);
  if (notes.length === 0) return null;
  return (
    <div data-testid="optional-count-layout">
      {notes.map((note) => (
        <OptionalCountPrompt key={note.key} note={note} onAllow={onAllow} />
      ))}
    </div>
  );
}
