import { asRecord } from "../../shared/record";
import type { PlatformStreamDraft, StreamEditRequest } from "../../shared/stream-edit";
import type { StreamUpdate } from "../../shared/types";
import type { WindowIpc } from "./types";
import { handled } from "./guard";

/** Stream title, category, and tags. */
export function registerStreamIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  on("app:search-categories", (query, platform) => {
    if (typeof query !== "string") return [];
    return runtime.searchCategories(query, platform === "kick" ? "kick" : "twitch");
  });
  on("app:update-stream", (update) => runtime.updateStream(asStreamUpdate(update)));
  on("app:update-streams", (request) => runtime.updateStreams(asStreamEditRequest(request)));
  on("app:kick-stream", () => runtime.kickStream());
}

function asStreamEditRequest(value: unknown): StreamEditRequest {
  const row = asRecord(value);
  if (!row || typeof row.applyAll !== "boolean" || typeof row.title !== "string" || !Array.isArray(row.edits)) {
    throw new Error("Stream info was incomplete.");
  }
  const edits = row.edits.map((item): PlatformStreamDraft => {
    const edit = asRecord(item);
    const platform = edit?.platform;
    if (platform !== "twitch" && platform !== "youtube" && platform !== "kick") throw new Error("Stream info was incomplete.");
    if (!edit || typeof edit.title !== "string") throw new Error("Stream info was incomplete.");
    const tags = edit.tags;
    if (tags !== undefined && (!Array.isArray(tags) || !tags.every((tag) => typeof tag === "string"))) {
      throw new Error("Tags must be text.");
    }
    return {
      platform,
      title: edit.title,
      gameId: typeof edit.gameId === "string" ? edit.gameId : undefined,
      tags: Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === "string") : undefined,
    };
  });
  return { applyAll: row.applyAll, title: row.title, edits };
}

function asStreamUpdate(value: unknown): StreamUpdate {
  const row = asRecord(value);
  if (!row || typeof row.title !== "string" || typeof row.gameId !== "string" || !Array.isArray(row.tags)) {
    throw new Error("Stream info was incomplete.");
  }
  if (!row.tags.every((tag) => typeof tag === "string")) throw new Error("Tags must be text.");
  return { title: row.title, gameId: row.gameId, tags: row.tags };
}
