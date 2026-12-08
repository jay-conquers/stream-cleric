import { MCP_RATE_LIMITS, MCP_RATE_WINDOW_MS, type McpRateBucket } from "../shared/mcp-policy";

/**
 * Per-token counters for the last minute.
 * A call over the limit is refused before the desk method runs.
 */
export class McpRateLimit {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly now: () => number = Date.now) {}

  take(tokenId: string, bucket: McpRateBucket): { ok: true } | { ok: false; retryAfter: number } {
    const key = `${tokenId}:${bucket}`;
    const at = this.now();
    const kept = (this.hits.get(key) ?? []).filter((stamp) => at - stamp < MCP_RATE_WINDOW_MS);
    const limit = MCP_RATE_LIMITS[bucket];
    if (kept.length >= limit) {
      const oldest = kept[0] ?? at;
      const retryAfter = Math.max(1, Math.ceil((oldest + MCP_RATE_WINDOW_MS - at) / 1000));
      this.hits.set(key, kept);
      return { ok: false, retryAfter };
    }
    kept.push(at);
    this.hits.set(key, kept);
    return { ok: true };
  }
}

/** One guarded call at a time for a token, including the time the dialog is open. */
export class McpGuardLock {
  private readonly held = new Set<string>();

  tryEnter(tokenId: string): boolean {
    if (this.held.has(tokenId)) return false;
    this.held.add(tokenId);
    return true;
  }

  leave(tokenId: string): void {
    this.held.delete(tokenId);
  }
}
