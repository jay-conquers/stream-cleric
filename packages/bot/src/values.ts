/** Small readers shared by the bot config loader, the command engine, and chat hooks. */
import crypto from "node:crypto";
import type { UserLevel } from "./config.ts";

export { asRecord } from "../../../src/shared/record.ts";

export function numberOr(value: unknown, fallback: number): number {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
  return Number.isFinite(number) ? Math.round(number) : fallback;
}

/** Lowercase id. An empty result gets a short random suffix so two blanks do not collide. */
export function slugToken(value: string, emptyPrefix: string): string {
  const clean = value.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40);
  return clean || `${emptyPrefix}${crypto.randomBytes(4).toString("hex")}`;
}

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

/** Command and hook names: no leading !, lower case, letters, digits, and underscores. */
export function commandName(value: string): string {
  return value.trim().replace(/^!+/, "").toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 40);
}

export function splitCommand(text: string): { name: string; args: string } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("!")) return null;
  const space = trimmed.search(/\s/);
  const name = commandName(space === -1 ? trimmed : trimmed.slice(0, space));
  if (!name) return null;
  return { name, args: space === -1 ? "" : trimmed.slice(space + 1).trim() };
}

/** Broadcaster passes every gate. Mod passes vip and sub. Vip passes sub. */
export function levelAllows(required: UserLevel, roles: readonly UserLevel[]): boolean {
  if (required === "everyone") return true;
  if (roles.includes("broadcaster")) return true;
  if (required === "mod") return roles.includes("mod");
  if (required === "vip") return roles.includes("vip") || roles.includes("mod");
  return roles.includes("sub") || roles.includes("vip") || roles.includes("mod");
}
