import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { boundDesk } from "../src/main/mcp-service";
import type { McpReadDesk } from "../src/main/mcp-server";

/**
 * The boundDesk parity guard. Batches P2-7 through P2-9 added optional
 * methods to McpReadDesk without adding their forwarders in McpService, so
 * those tools were registered in the catalog but could not reach the desk
 * on the service path — and typecheck could not see it, because the
 * members are optional. This test enumerates the interface from its source
 * and asserts every method member is forwarded. Adding a desk method
 * without a forwarder fails here, on purpose.
 */

// Members that are data, not calls, and have no consumer through the desk.
// Anything new belongs in boundDesk, not in this list.
const NOT_FORWARDED = new Set(["obs"]);

function deskInterfaceMembers(): string[] {
  const sourcePath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/main/mcp-server.ts");
  const source = fs.readFileSync(sourcePath, "utf8");
  const block = /export interface McpReadDesk \{([\s\S]*?)\n\}/.exec(source);
  if (!block) throw new Error("McpReadDesk interface not found in mcp-server.ts");
  const members = new Set<string>();
  for (const line of block[1].split("\n")) {
    const member = /^\s{2}(\w+)[?(]/.exec(line);
    if (member) members.add(member[1]);
  }
  return [...members];
}

describe("boundDesk", () => {
  it("forwards every method on the McpReadDesk interface", () => {
    const members = deskInterfaceMembers();
    expect(members.length).toBeGreaterThan(50);
    const fake: Record<string, unknown> = {};
    for (const name of members) fake[name] = async () => null;
    const bound = boundDesk(() => fake as unknown as McpReadDesk) as unknown as Record<string, unknown>;
    const missing = members.filter((name) => !NOT_FORWARDED.has(name) && typeof bound[name] !== "function");
    expect(missing).toEqual([]);
  });
});
