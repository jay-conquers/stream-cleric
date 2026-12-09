/**
 * Twitch clip lookup.
 * Helix supplies the clip list when the signed-in account can call it.
 * The playable file comes from Twitch's website player data at gql.twitch.tv.
 * A change to that response is meant to be fixed in this file only.
 * This does not store an account token. The website client id below is the
 * public id shipped in Twitch's own web player.
 */

export const TWITCH_CLIP_GQL = "https://gql.twitch.tv/gql";
/** Twitch's published website client id. Not an account credential. */
export const TWITCH_WEB_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";

export const CLIP_LIST_TTL_MS = 30 * 60 * 1000;
export const CLIP_MONTH_MS = 30 * 24 * 60 * 60 * 1000;
export const CLIP_ALL_TIME_COUNT = 100;
export const CLIP_MONTH_COUNT = 50;

export interface TwitchClip {
  id: string;
  title: string;
  views: number;
  createdAt: number;
  durationSec: number;
  featured: boolean;
}

export interface HelixClipRecord {
  id?: string;
  url?: string;
  embed_url?: string;
  thumbnail_url?: string;
  video_url?: string;
}

/** A direct file already on the record. A preview image is not a video. */
export function clipPlayback(clip: HelixClipRecord): { playable: true; url: string } | { playable: false; reason: string } {
  const direct = directMedia(clip.video_url);
  if (direct) return { playable: true, url: direct };
  return {
    playable: false,
    reason: "Twitch's clip list gives a page address and a preview image, not a video file. The overlay does not guess a media address from that preview.",
  };
}

export function clipListFresh(fetchedAt: number, now: number, ttl = CLIP_LIST_TTL_MS): boolean {
  return Number.isFinite(fetchedAt) && now >= fetchedAt && now - fetchedAt < ttl;
}

/** Helix Get Clips `data` rows. Unknown rows are skipped. */
export function parseHelixClips(payload: unknown): TwitchClip[] {
  const data = record(payload)?.data;
  if (!Array.isArray(data)) return [];
  const clips: TwitchClip[] = [];
  for (const row of data) clips.push(...oneHelix(row));
  return clips;
}

export function clipCatalogQuery(login: string, period: "ALL_TIME" | "LAST_MONTH", first: number): { query: string; variables: { login: string } } {
  const filter = period === "LAST_MONTH" ? "LAST_MONTH" : "ALL_TIME";
  const count = Math.min(100, Math.max(1, Math.round(first)));
  return {
    query:
      `query ClipCatalog($login:String!){user(login:$login){displayName login clips(first:${count},criteria:{filter:${filter}}){edges{node{slug title durationSeconds viewCount createdAt isFeatured}}}}}`,
    variables: { login },
  };
}

export function parseClipCatalog(payload: unknown): { displayName: string; login: string; clips: TwitchClip[] } | null {
  const user = record(record(payload)?.data)?.user;
  const row = record(user);
  if (!row) return null;
  const login = text(row.login).toLowerCase();
  const edges = record(row.clips)?.edges;
  const clips: TwitchClip[] = [];
  if (Array.isArray(edges)) {
    for (const edge of edges) clips.push(...oneGql(record(edge)?.node));
  }
  return { displayName: text(row.displayName) || login, login, clips };
}

export function clipPlaybackQuery(slug: string): { query: string; variables: { slug: string } } {
  return {
    query:
      "query ClipPlayback($slug:ID!){clip(slug:$slug){playbackAccessToken(params:{platform:\"web\",playerType:\"embed\"}){signature value} videoQualities{quality sourceURL}}}",
    variables: { slug },
  };
}

export interface ClipAccess {
  sourceURL: string;
  signature: string;
  value: string;
}

/** The highest https quality, plus the signature and token value. Nothing is signed here. */
export function parseClipPlayback(payload: unknown): ClipAccess | null {
  const clip = record(record(payload)?.data)?.clip;
  const token = record(record(clip)?.playbackAccessToken);
  const signature = text(token?.signature);
  const value = text(token?.value);
  const qualities = record(clip)?.videoQualities;
  if (!signature || !value || !Array.isArray(qualities)) return null;
  let best = "";
  let rank = -1;
  for (const item of qualities) {
    const row = record(item);
    const source = text(row?.sourceURL);
    if (!httpsUrl(source)) continue;
    const score = qualityRank(text(row?.quality));
    if (score >= rank) {
      rank = score;
      best = source;
    }
  }
  if (!best) return null;
  return { sourceURL: best, signature, value };
}

/** `sourceURL?sig=&token=`. The token stays on this side of the overlay. */
export function signedClipUrl(sourceURL: string, signature: string, token: string): string | null {
  if (!signature || !token) return null;
  let url: URL;
  try {
    url = new URL(sourceURL);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  url.searchParams.set("sig", signature);
  url.searchParams.set("token", token);
  return url.toString();
}

export type ClipPlayerMode = { mode: "video"; slug: string } | { mode: "embed"; slug: string } | { mode: "none"; reason: string };

/**
 * Clean video when a signed file is in hand. Official mode, a missing file,
 * or a player error uses the public embed. The embed needs a clip slug.
 */
export function chooseClipPlayer(input: {
  preference: "clean" | "official";
  slug: string;
  signedUrl: string | null;
  videoFailed?: boolean;
}): ClipPlayerMode {
  const slug = clipSlug(input.slug);
  if (!slug) return { mode: "none", reason: "This clip has no id." };
  const clean = input.preference !== "official" && input.videoFailed !== true && httpsUrl(input.signedUrl ?? "");
  if (clean) return { mode: "video", slug };
  return { mode: "embed", slug };
}

export function clipSlug(value: string): string {
  const slug = value.trim();
  return /^[A-Za-z0-9-]{1,200}$/.test(slug) ? slug : "";
}

function oneHelix(value: unknown): TwitchClip[] {
  const row = record(value);
  const id = clipSlug(text(row?.id));
  if (!row || !id) return [];
  return [clipFrom(id, text(row.title), number(row.view_count), date(row.created_at), number(row.duration), row.is_featured === true)];
}

function oneGql(value: unknown): TwitchClip[] {
  const row = record(value);
  const id = clipSlug(text(row?.slug));
  if (!row || !id) return [];
  return [clipFrom(id, text(row.title), number(row.viewCount), date(row.createdAt), number(row.durationSeconds), row.isFeatured === true)];
}

function clipFrom(id: string, title: string, views: number, createdAt: number, durationSec: number, featured: boolean): TwitchClip {
  return {
    id,
    title: title.slice(0, 200),
    views: Math.max(0, Math.round(views)),
    createdAt: Number.isFinite(createdAt) ? createdAt : 0,
    durationSec: Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0,
    featured,
  };
}

function qualityRank(quality: string): number {
  if (quality === "chunked" || quality === "source") return 10_000;
  const numeric = Number(quality);
  return Number.isFinite(numeric) ? numeric : 0;
}

function directMedia(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    if (!/\.(mp4|webm)$/i.test(url.pathname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function httpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function number(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function date(value: unknown): number {
  if (typeof value !== "string") return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}
