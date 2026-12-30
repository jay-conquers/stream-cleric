import type { WindowIpc } from "./types";
import { handled } from "./guard";
import { redactError } from "../../shared/redact";

/** Automatic-highlights runs: source picker, start/list/read/cancel/retry, shortlist, and picks. */
export function registerHighlightsIpc(deps: WindowIpc): void {
  const { ipc, dialog, shell, runtime } = deps;
  const service = runtime.highlights();
  // Watchdog: any run left running by a crash is reconciled to `interrupted` at
  // app start, then the auto-delete sweep runs once (#444). The handlers below
  // are gated on this promise (#862): a window action can be invoked the moment
  // its channel exists, so none may race the reconcile/sweep. Registration
  // itself stays synchronous, like every other channel group; the readiness
  // gate lives in the handler wrapper.
  const startupReady: Promise<void> = service.reconcileAtStartup().then(
    () => undefined,
    (error: unknown) => {
      // A failed startup reconcile must not leave the handlers pending forever;
      // it is reported the way the old fire-and-forget call's rejection was.
      runtime.log.error("highlights startup reconcile failed", { message: redactError(error) });
    },
  );

  const handle = handled(ipc);
  const on = (channel: string, fn: (...args: unknown[]) => unknown): void => {
    handle(channel, (...args) => startupReady.then(() => fn(...args)));
  };
  const runId = (value: unknown): string => {
    if (typeof value !== "string" || !value) throw new Error("That run could not be found.");
    return value;
  };
  const poolIdOf = (value: unknown): string => {
    if (typeof value !== "string" || !value) throw new Error("That saved moment could not be found.");
    return value;
  };
  const collectionIdOf = (value: unknown): string => {
    if (typeof value !== "string" || !value) throw new Error("That collection could not be found.");
    return value;
  };
  const stringList = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item !== "") : [];

  on("app:highlights-sources", () => service.listSources());
  on("app:highlights-source-durations", (paths) => service.sourceDurations(paths));
  // The "Past streams" picker's session read (#443 CP-6): bindings resolved,
  // plus whether clips can be made right now.
  on("app:highlights-sessions", () => service.listSessionViews());
  on("app:highlights-pick-folder", async (purpose) => {
    const exportFolder = purpose === "export";
    const saved = runtime.settings.load().highlights;
    const result = await dialog.showOpenDialog({
      title: exportFolder ? "Choose the export folder" : "Choose the recordings folder",
      defaultPath: (exportFolder ? saved.exportFolder : saved.sourceFolder) || undefined,
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled) return null;
    return result.filePaths[0] ?? null;
  });
  on("app:highlights-start", (sourcePath) => {
    if (typeof sourcePath !== "string" || !sourcePath.trim()) throw new Error("Choose a recording to analyze.");
    return service.startRunId(sourcePath.trim());
  });
  // Start a run from an archived session (#443 CP-4). Resolves the run id, the
  // way `app:highlights-start` does after CP-3. Refusals surface through the
  // same error path every other highlights action uses.
  on("app:highlights-start-session", (sessionId) => {
    if (typeof sessionId !== "string" || !sessionId.trim()) throw new Error("That session could not be found.");
    return service.startClipSession(sessionId.trim()).then((run) => run.runId);
  });
  // The compilation start door (#753 MS-6): one service-level start for any
  // mix of recordings and archived sessions. A duplicate VOD refuses unless
  // the desk's explicit confirmation rides along.
  on("app:highlights-start-compilation", (input) => service.startCompilation(input).then((run) => run.runId));
  on("app:highlights-assemble", (input) => {
    const entryIds = input && typeof input === "object" && !Array.isArray(input) ? (input as { entryIds?: unknown }).entryIds : undefined;
    return service.assembleFromPool(stringList(entryIds)).then((run) => run.runId);
  });
  on("app:highlights-pool-material", () => service.listPoolMaterial());
  on("app:highlights-pool-state", (id) => service.poolStateForRun(runId(id)));
  on("app:highlights-pool-save", (id, collectionIds) => service.saveRunToPool(runId(id), stringList(collectionIds)));
  on("app:highlights-pool-remove-run", (id) => service.removeRunFromPool(runId(id)));
  on("app:highlights-pool-delete-entry", (value) => service.deletePoolEntry(poolIdOf(value)));
  on("app:highlights-pool-create-collection", (name) => service.createPoolCollection(name));
  on("app:highlights-pool-rename-collection", (value, name) => service.renamePoolCollection(collectionIdOf(value), name));
  on("app:highlights-pool-delete-collection", (value) => service.deletePoolCollection(collectionIdOf(value)));
  on("app:highlights-pool-set-entry-collections", (value, collectionIds) => service.setPoolEntryCollections(poolIdOf(value), stringList(collectionIds)));
  on("app:highlights-pool-make-self-contained", (value) => service.makePoolEntrySelfContained(poolIdOf(value)));
  on("app:highlights-order-by-stream-date", (id) => service.orderSelectionByStreamDate(runId(id)));
  on("app:highlights-review-target", (id, minutes) => service.saveReviewTargetDuration(runId(id), minutes));
  // Transcription setup (#655): resolve the environment and the model now, so a
  // job never reaches the network. The token goes in; only its presence comes back.
  on("app:highlights-transcription-state", () => service.transcriptionSetupState());
  on("app:highlights-transcription-progress", () => service.transcriptionSetupProgress());
  on("app:highlights-transcription-setup", () => service.setupTranscription());
  on("app:highlights-transcription-token", (token) => service.setHfToken(typeof token === "string" ? token : ""));
  on("app:highlights-list", () => service.listRuns());
  on("app:highlights-get", (id) => service.getRun(runId(id)));
  on("app:highlights-cancel", (id) => service.cancelRun(runId(id)));
  on("app:highlights-retry", (id) => service.retryStep(runId(id)));
  on("app:highlights-run-script-picker", (id) => service.runScriptPicker(runId(id)));
  on("app:highlights-discard", (id) => service.discardRun(runId(id)));
  on("app:highlights-candidates", (id) => service.candidates(runId(id)));
  on("app:highlights-selection-get", (id) => service.readSelection(runId(id)));
  on("app:highlights-selection-set", (id, input) => {
    const picks = input && typeof input === "object" && !Array.isArray(input) ? (input as { picks?: unknown }).picks : undefined;
    return service.saveSelection(runId(id), picks);
  });
  on("app:highlights-connections", () => service.listConnections());
  // The Model field's suggestions (#456). Anything that is not a connection id gets an empty list, not an error.
  on("app:highlights-models", (connectionId) => (typeof connectionId === "string" ? service.listModels(connectionId) : Promise.resolve([])));
  on("app:highlights-proposal", (id) => service.readProposal(runId(id)));
  on("app:highlights-propose-selection", (id) => service.proposeSelection(runId(id)));
  on("app:highlights-draft-titles", (id) => service.draftTitles(runId(id)));
  on("app:highlights-review", (id) => service.getReview(runId(id)));
  on("app:highlights-review-start", (id, lines) => service.startReview(runId(id), lines as { reelTitleLine?: unknown; vodTitle?: unknown; vodTitleLine?: unknown } | undefined));
  on("app:highlights-review-approve", (id) => service.approve(runId(id)));
  on("app:highlights-review-reject", (id) => service.reject(runId(id)));
  on("app:highlights-review-render", (id) => service.renderFinal(runId(id)));
  on("app:highlights-media-read", (id, fileName) => service.readMedia(runId(id), fileName));
  on("app:highlights-thumbnail-generate", (id, input) => service.generateThumbnails(runId(id), input));
  on("app:highlights-thumbnail-preview", (id, input) => service.previewThumbnail(runId(id), input));
  on("app:highlights-thumbnail-choose", (id, option) => service.chooseThumbnail(runId(id), option));
  on("app:highlights-thumbnail-choose-vod", (id, option, sourceKey) => service.chooseVodThumbnail(runId(id), option, sourceKey));
  on("app:highlights-export", (id) => service.exportRun(runId(id)));
  on("app:highlights-publish", (id) => service.publishRun(runId(id)));
  on("app:highlights-reveal", (id, bundleName) => {
    shell.showItemInFolder(service.exportRevealTarget(runId(id), bundleName));
  });
}
