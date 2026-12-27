/**
 * The one 1 MiB import bound every entry point shares (#818): the hosted HTTP
 * body reader, the desktop preview, and Apply. It lives in its own small
 * module so http.ts can read it without pulling in the editing surface; the
 * shared bot-editing layer re-exports it for callers that already import there.
 */
export const IMPORT_BODY_LIMIT = 1_048_576;

export class ImportTooLargeError extends Error {
  constructor() {
    super("That import is larger than 1 MiB. Split it or remove items and try again.");
    this.name = "ImportTooLargeError";
  }
}

/** The serialized size of an import payload, or Infinity when it cannot be serialized. */
export function importPayloadBytes(payload: unknown): number {
  if (typeof payload === "string") return Buffer.byteLength(payload, "utf8");
  try {
    return Buffer.byteLength(JSON.stringify(payload), "utf8");
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** Refuse an import over the shared bound before any parser sees it (#818). */
export function assertImportSize(payload: unknown): void {
  if (importPayloadBytes(payload) > IMPORT_BODY_LIMIT) throw new ImportTooLargeError();
}
