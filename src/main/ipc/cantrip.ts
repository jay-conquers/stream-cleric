import type { WindowIpc } from "./types";
import { handled } from "./guard";
import { asCantripInstallLabel, asHostedPrepareInput, asHostedRunId } from "../ipc-args";

/** Cantrip hosting: status, the device-grant connect flow, local disconnect, and hosted file jobs. */
export function registerCantripIpc(deps: WindowIpc): void {
  const { ipc, runtime } = deps;
  const on = handled(ipc);
  on("app:cantrip-status", () => runtime.cantrip().status());
  on("app:cantrip-begin-connect", (label) => runtime.cantrip().beginConnect(asCantripInstallLabel(label)));
  on("app:cantrip-cancel-connect", () => runtime.cantrip().cancelConnect());
  on("app:cantrip-disconnect", () => runtime.cantrip().disconnect());
  on("app:cantrip-dismiss-notice", () => runtime.cantrip().dismissNotice());
  // Hosted highlights, stage 1: prepare (create a parked run and get a quote),
  // confirm (submit, upload, poll, ingest), and abandon (discard the prepared
  // run through the store's discard path).
  on("app:cantrip-prepare-hosted", (input) => {
    const parsed = asHostedPrepareInput(input);
    if (!runtime.cantrip().isLinked()) throw new Error("Connect to Cantrip before starting a hosted run.");
    return runtime.hosted().prepareHostedRun(parsed);
  });
  on("app:cantrip-confirm-hosted", async (runId) => {
    const id = asHostedRunId(runId);
    await runtime.hosted().confirmHostedRun(id);
    return runtime.highlights().getRun(id);
  });
  on("app:cantrip-abandon-hosted", (runId) => runtime.hosted().abandonHostedRun(asHostedRunId(runId)));
  // Wave 5.4: convert a hosted run back to a local one. The preview names the
  // counts already debited on the current job view before the person confirms.
  on("app:cantrip-convert-preview", (runId) => runtime.highlights().hostedConvertView(asHostedRunId(runId)));
  on("app:cantrip-convert-hosted", (runId) => runtime.highlights().convertHostedRun(asHostedRunId(runId)));
}
