import { asRecord } from "../../shared/record";
import { normalizePlacement, type RedeemMapping } from "../../shared/redeems";
import type { WindowIpc } from "./types";
import { handled } from "./guard";

/** Channel points, reward alerts, and account import. */
export function registerRedeemIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  on("app:redeems-refresh", () => runtime.refreshRedeems());
  on("app:redeems-save", (mapping) => runtime.saveRedeem(asMapping(mapping)));
  on("app:redeems-create", (title, cost, extras) => {
    if (typeof title !== "string" || typeof cost !== "number") throw new Error("Reward name and cost are required.");
    const row = asRecord(extras) ?? {};
    return runtime.createReward(title, cost, {
      prompt: typeof row.prompt === "string" ? row.prompt : undefined,
      cooldownSec: typeof row.cooldownSec === "number" ? row.cooldownSec : undefined,
    });
  });
  on("app:redeems-delete", (rewardId, title) => {
    if (typeof rewardId !== "string" || typeof title !== "string") throw new Error("Missing reward.");
    return runtime.deleteReward(rewardId, title);
  });
  on("app:redeems-restore", (rewardId) => {
    if (typeof rewardId !== "string") throw new Error("Missing reward.");
    return runtime.restoreHiddenReward(rewardId);
  });
  on("app:redeems-update", (rewardId, patch) => {
    if (typeof rewardId !== "string") throw new Error("Missing reward.");
    const row = asRecord(patch) ?? {};
    return runtime.updateReward(rewardId, {
      title: typeof row.title === "string" ? row.title : undefined,
      cost: typeof row.cost === "number" ? row.cost : undefined,
      enabled: typeof row.enabled === "boolean" ? row.enabled : undefined,
      prompt: typeof row.prompt === "string" ? row.prompt : undefined,
      cooldownSec: typeof row.cooldownSec === "number" ? row.cooldownSec : undefined,
    });
  });
  on("app:import-twitch", () => runtime.importTwitchPreview());
  on("app:import-preview", (payload) => runtime.previewPasted(payload));
  on("app:import-account", (secret) => {
    if (typeof secret !== "string") throw new Error("Paste a StreamElements JWT or a Nightbot token.");
    return runtime.importAccount(secret);
  });
  on("app:import-apply", (payload) => runtime.applyImport(payload));
  on("app:redeems-test", (rewardId, mapping) => {
    if (typeof rewardId !== "string") throw new Error("Missing reward.");
    return runtime.testRedeem(rewardId, mapping ? asMapping(mapping) : undefined);
  });
  on("app:redeems-skip", () => runtime.skipAlert());
  on("app:redeems-clear", () => runtime.clearAlerts());
}

function asMapping(value: unknown): RedeemMapping {
  const row = asRecord(value);
  if (!row || typeof row.title !== "string") throw new Error("That mapping is incomplete.");
  const action = row.action === "video" || row.action === "sound" || row.action === "tts" || row.action === "none" ? row.action : "none";
  return {
    rewardId: typeof row.rewardId === "string" ? row.rewardId : "",
    title: row.title,
    action,
    filePath: typeof row.filePath === "string" ? row.filePath : "",
    ...(Array.isArray(row.filePaths) ? { filePaths: row.filePaths.filter((item): item is string => typeof item === "string") } : {}),
    volume: typeof row.volume === "number" ? row.volume : 100,
    maxDurationMs: typeof row.maxDurationMs === "number" ? row.maxDurationMs : null,
    enabled: row.enabled !== false,
    placement: normalizePlacement(row.placement),
  };
}
