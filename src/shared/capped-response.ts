/**
 * One size-capped reader for a fetch Response. RemoteBot started this for
 * its 4 MB snapshot cap; the Rumble poller uses it too. The request-body
 * reader in `src/main/http-body.ts` does not fit — that one reads an
 * IncomingMessage, not a fetch body.
 *
 * A declared Content-Length over the limit is refused before the body is
 * read. A streamed body is cancelled the moment it passes the cap.
 * `overflow` is the caller's own message and must stay generic: some
 * callers are holding a secret in the request URL.
 *
 * A caller may pass an AbortSignal: the read then fails as soon as the
 * signal fires, even while a chunk is still outstanding, instead of
 * waiting on a body that may never finish. Callers that pass no signal
 * get exactly the old behaviour.
 */
export async function readCappedResponse(response: Response, limit: number, overflow: string, signal?: AbortSignal): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    await cancelBody(response.body);
    throw new Error(overflow);
  }
  if (!response.body) return "";
  if (signal?.aborted) {
    await cancelBody(response.body);
    throw abortError(signal);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  let rejectAborted: ((error: Error) => void) | null = null;
  const aborted = signal
    ? new Promise<never>((_resolve, reject) => {
        rejectAborted = reject;
      })
    : null;
  const onAbort = (): void => {
    void reader.cancel().catch(() => undefined);
    rejectAborted?.(abortError(signal as AbortSignal));
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      const { done, value } = aborted ? await Promise.race([reader.read(), aborted]) : await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        throw new Error(overflow);
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
  return text + decoder.decode();
}

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error("aborted");
}

async function cancelBody(body: ReadableStream<Uint8Array> | null): Promise<void> {
  if (!body) return;
  await body.cancel().catch(() => undefined);
}
