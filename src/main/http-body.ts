import type { IncomingMessage } from "node:http";

/**
 * The main process's one request-body reader. Returns the body, or null when
 * it grows past the limit. A declared Content-Length over the limit is
 * refused without reading. Callers that parse JSON do it themselves so each
 * keeps its own fallback for a body that does not parse.
 */
export async function readBodyBuffer(req: IncomingMessage, limit: number): Promise<Buffer | null> {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > limit) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > limit) return null;
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}
