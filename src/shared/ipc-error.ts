/** Electron wraps a main-process error as `Error invoking remote method 'channel': Error: …`. The desk shows the sentence after that marker. */

export function plainIpcError(err: unknown, fallback: string): string {
  const message = err instanceof Error ? err.message : fallback;
  const marker = ": Error: ";
  const at = message.lastIndexOf(marker);
  return (at >= 0 ? message.slice(at + marker.length) : message) || fallback;
}
