import { reapStaleClericTempDirs } from "./temp-reaper";

export default async function setup(): Promise<void> {
  try {
    const summary = await reapStaleClericTempDirs();
    if (summary.reaped > 0 || summary.capped) {
      console.log(
        `[temp-reaper] reaped ${summary.reaped} stale cleric-* temp dirs (scanned ${summary.scanned}, capped: ${summary.capped})`,
      );
    }
  } catch {
    // Cleanup is best-effort; a broken reaper must not fail the suite.
  }
}
