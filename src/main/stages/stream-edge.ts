/**
 * The OBS stream-level edge derivation (#443 CP-2). Chat feeds the live
 * streaming level through here so a live edge (false→true, including the
 * first non-null sight) opens a stream-gated session and a stop edge
 * (true→false) archives one. A null level (a disconnect) is never an edge:
 * OBS reconnecting must not archive a session mid-stream.
 */

export type StreamEdge = "live" | "stopped" | null;

/** Derive the edge from the previous level and the current non-null level. */
export function streamEdge(previous: boolean | null, current: boolean): StreamEdge {
  if (previous !== true && current === true) return "live";
  if (previous === true && current === false) return "stopped";
  return null;
}
