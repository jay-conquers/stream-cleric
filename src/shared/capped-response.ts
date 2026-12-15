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
 */
export async function readCappedResponse(response: Response, limit: number, overflow: string): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    await cancelBody(response.body);
    throw new Error(overflow);
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new Error(overflow);
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

async function cancelBody(body: ReadableStream<Uint8Array> | null): Promise<void> {
  if (!body) return;
  await body.cancel().catch(() => undefined);
}
