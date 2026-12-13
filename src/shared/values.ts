/**
 * The one copy of the small value readers that used to live in several
 * files with slightly different rules. The bot's rules are the canonical
 * ones: clampInt coerces numeric strings (hand-edited config files rely on
 * it), and commandName deletes invalid characters instead of stopping at
 * the first one.
 */

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

/** Command and hook names: no leading !, lower case, letters, digits, and underscores. */
export function commandName(value: string): string {
  return value.trim().replace(/^!+/, "").toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 40);
}

/** A YouTube channel id is UC plus 22 more word characters. Anything else is not one. */
export function isYoutubeChannelId(value: unknown): value is string {
  return typeof value === "string" && /^UC[\w-]{22}$/.test(value.trim());
}
