import { useEffect, useState } from "react";
import { KICK_TITLE_MAX, TWITCH_TITLE_MAX, YOUTUBE_TITLE_MAX } from "../../shared/defaults";
import { kickTitleBlock } from "../../shared/kick/channel";
import { youtubeTitleBlock } from "../../shared/platform/youtube-broadcast";
import { platformLabel } from "../../shared/platform/selection";
import type { PlatformStreamResult, StreamEditRequest, StreamEditResult } from "../../shared/stream-edit";
import type { AuthState, CategoryHit, Platform, StreamInfo } from "../../shared/types";
import type { KickStreamContext, YoutubeStreamContext } from "./StreamInfoView";

const PLATFORM_IDS = ["twitch", "youtube", "kick", "rumble"] as const;

/** Rumble is read-only: the card shows what the poll last saw, and editing stays off. */
export interface RumbleStreamContext {
  title: string;
  categoryName: string;
}

const EMPTY_RUMBLE: RumbleStreamContext = { title: "", categoryName: "" };

interface CardSource {
  title: string;
  gameId: string;
  gameName: string;
  tags: string[];
}

function sourceFor(
  platform: Platform,
  stream: StreamInfo | null,
  youtube: YoutubeStreamContext,
  kick: KickStreamContext,
  rumble: RumbleStreamContext,
): CardSource {
  if (platform === "twitch") {
    return { title: stream?.title ?? "", gameId: stream?.gameId ?? "", gameName: stream?.gameName ?? "", tags: stream?.tags ?? [] };
  }
  if (platform === "youtube") return { title: youtube.title, gameId: "", gameName: "", tags: [] };
  if (platform === "rumble") return { title: rumble.title, gameId: "", gameName: rumble.categoryName, tags: [] };
  return { title: kick.title, gameId: kick.categoryId, gameName: kick.categoryName, tags: [] };
}

function blockFor(platform: Platform, auth: AuthState, youtube: YoutubeStreamContext, kick: KickStreamContext): string | null {
  if (platform === "rumble") return "Rumble is read-only — its official API can't change the title or category.";
  if (platform === "youtube") return youtubeTitleBlock({ loggedIn: youtube.loggedIn, scopes: youtube.scopes });
  if (platform === "kick") return kickTitleBlock({ loggedIn: kick.loggedIn, scopes: kick.scopes });
  if (!auth.loggedIn) return "Sign in on Twitch to edit the title and category.";
  if (auth.missingScopes.includes("channel:manage:broadcast")) {
    return "This Twitch login is missing channel:manage:broadcast. Log in again from Stream info to edit.";
  }
  return null;
}

/**
 * The dashboard's stream info cards: what each channel currently says it is
 * playing, with a compact inline edit through the same stream-info service
 * the Stream info page uses. The point is the pre-stream nudge — see a
 * stale title or last week's game and fix it without leaving the desk.
 * Tags are not edited here; the current Twitch tags ride along untouched
 * because the edit planner replaces them when they are omitted.
 */
export function StreamInfoCards({
  enabledIds,
  auth,
  stream,
  youtube,
  kick,
  rumble = EMPTY_RUMBLE,
  onSave,
  onSearch,
}: {
  enabledIds: readonly string[];
  auth: AuthState;
  stream: StreamInfo | null;
  youtube: YoutubeStreamContext;
  kick: KickStreamContext;
  rumble?: RumbleStreamContext;
  onSave: (request: StreamEditRequest) => Promise<StreamEditResult>;
  onSearch: (query: string, platform?: "twitch" | "kick") => Promise<CategoryHit[]>;
}) {
  const platforms = PLATFORM_IDS.filter((id) => enabledIds.includes(id));
  if (platforms.length === 0) return null;
  return (
    <section className="dash-panel" data-testid="dashboard-stream-info">
      <div className="dash-panel-head">
        <h3>Stream info</h3>
      </div>
      <p className="dashboard-note">What each channel says right now. Still showing last week's game? Fix it here.</p>
      <div className="readiness-cards">
        {platforms.map((platform) => (
          <StreamInfoCard
            key={platform}
            platform={platform}
            source={sourceFor(platform, stream, youtube, kick, rumble)}
            block={blockFor(platform, auth, youtube, kick)}
            onSave={onSave}
            onSearch={onSearch}
          />
        ))}
      </div>
    </section>
  );
}

function StreamInfoCard({
  platform,
  source,
  block,
  onSave,
  onSearch,
}: {
  platform: Platform;
  source: CardSource;
  block: string | null;
  onSave: (request: StreamEditRequest) => Promise<StreamEditResult>;
  onSearch: (query: string, platform?: "twitch" | "kick") => Promise<CategoryHit[]>;
}) {
  const [editing, setEditing] = useState(false);
  const [result, setResult] = useState<PlatformStreamResult | null>(null);

  return (
    <article className="platform-card stream-card" data-testid={`dashboard-stream-card-${platform}`}>
      <header>
        <strong>{platformLabel(platform)}</strong>
        {editing || block ? null : (
          <button type="button" className="ghost stream-card-edit" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
      </header>
      {editing ? (
        <StreamInfoEditor
          platform={platform}
          source={source}
          onSearch={onSearch}
          onCancel={() => setEditing(false)}
          onSave={async (draft) => {
            const outcome = await onSave({
              applyAll: false,
              title: draft.title,
              edits: [
                {
                  platform,
                  title: draft.title,
                  gameId: platform === "youtube" ? undefined : draft.gameId,
                  tags: platform === "twitch" ? source.tags : undefined,
                },
              ],
            });
            const row = outcome.results.find((entry) => entry.platform === platform) ?? null;
            setResult(row);
            if (row?.ok) setEditing(false);
            return row;
          }}
        />
      ) : (
        <>
          <p className="stream-card-title">{source.title || "No title set."}</p>
          <p className="stream-card-game">
            {platform === "youtube" ? "Game is set in YouTube Studio." : source.gameName || "No category set."}
          </p>
        </>
      )}
      {block ? <p className="form-note">{block}</p> : null}
      {result ? (
        <p className={result.ok ? "form-note" : "form-error"} role="status">
          {result.message}
        </p>
      ) : null}
    </article>
  );
}

function StreamInfoEditor({
  platform,
  source,
  onSearch,
  onSave,
  onCancel,
}: {
  platform: Platform;
  source: CardSource;
  onSearch: (query: string, platform?: "twitch" | "kick") => Promise<CategoryHit[]>;
  onSave: (draft: { title: string; gameId: string }) => Promise<PlatformStreamResult | null>;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(source.title);
  const [gameId, setGameId] = useState(source.gameId);
  const [gameName, setGameName] = useState(source.gameName);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ forQuery: string; hits: CategoryHit[] }>({ forQuery: "", hits: [] });
  const [searchError, setSearchError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const max = platform === "youtube" ? YOUTUBE_TITLE_MAX : platform === "kick" ? KICK_TITLE_MAX : TWITCH_TITLE_MAX;
  const hits = found.forQuery === query ? found.hits : [];

  /**
   * The draft is dirty once any field differs from the seed: the saved
   * values the editor last agreed with. While it is dirty, a refresh of
   * the saved stream info (the periodic poll, a channel.update event,
   * another client) must not re-seed the fields — that would silently
   * throw away what the streamer is typing. A clean editor still
   * follows the saved values, so an external change shows up on its own
   * and becomes the new seed. The sync runs during render (React's
   * adjust-state-on-prop-change pattern) keyed on the saved values
   * themselves, because the parent builds a fresh source object on
   * every render.
   */
  const sourceKey = `${source.title}\n${source.gameId}\n${source.gameName}`;
  const [seed, setSeed] = useState(source);
  const [syncedKey, setSyncedKey] = useState(sourceKey);
  if (sourceKey !== syncedKey) {
    setSyncedKey(sourceKey);
    if (title === seed.title && gameId === seed.gameId && gameName === seed.gameName) {
      setSeed(source);
      setTitle(source.title);
      setGameId(source.gameId);
      setGameName(source.gameName);
    }
  }

  useEffect(() => {
    if (platform === "youtube" || platform === "rumble" || query.trim().length < (platform === "kick" ? 3 : 2)) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void onSearch(query, platform)
        .then((next) => {
          if (!cancelled) {
            setFound({ forQuery: query, hits: next });
            setSearchError(null);
          }
        })
        .catch((err: unknown) => {
          if (!cancelled) setSearchError(err instanceof Error ? err.message : "Category search failed.");
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, onSearch, platform]);

  async function save(): Promise<void> {
    setSaving(true);
    setError(null);
    try {
      await onSave({ title, gameId });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update the stream.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="stream-card-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label>
        Title
        <textarea value={title} maxLength={max} rows={2} onChange={(event) => setTitle(event.target.value)} />
        <span className="count">
          {title.trim().length}/{max}
        </span>
      </label>
      {platform !== "youtube" ? (
        <>
          <label>
            Category
            <input value={query} placeholder={gameName || "Search games"} onChange={(event) => setQuery(event.target.value)} autoComplete="off" />
          </label>
          {gameName ? <p className="picked">Selected: {gameName}</p> : null}
          {searchError ? <p className="form-error">{searchError}</p> : null}
          {hits.length > 0 ? (
            <ul className="hits">
              {hits.map((hit) => (
                <li key={hit.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setGameId(hit.id);
                      setGameName(hit.name);
                      setQuery("");
                    }}
                  >
                    {hit.boxArtUrl ? <img src={hit.boxArtUrl} alt="" /> : null}
                    <span>{hit.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : (
        <p className="form-note">YouTube has no game field. Set the game in YouTube Studio.</p>
      )}
      {error ? <p className="form-error">{error}</p> : null}
      <div className="form-actions">
        <button type="submit" className="primary" disabled={saving || !title.trim() || (platform === "twitch" && !gameId)}>
          {saving ? "Saving" : "Save"}
        </button>
        <button type="button" className="ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
