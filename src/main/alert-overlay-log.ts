import type { IncomingMessage } from "node:http";
import type { OverlayServer } from "./server";

const EVENTS = new Set(["open", "close", "reconnect", "error"]);
const REASONS = new Set(["", "closed", "error", "connect-timeout", "silence", "reload-stayed", "failed"]);

export interface AlertOverlayReport {
  event: string;
  attempt: number;
  code: number;
  reason: string;
}

/** Keep overlay-page reports to a fixed set so a page cannot write arbitrary log lines. */
export function sanitizeAlertOverlayReport(body: unknown): AlertOverlayReport | null {
  const row = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const event = typeof row.event === "string" ? row.event : "";
  if (!EVENTS.has(event)) return null;
  const attemptRaw = typeof row.attempt === "number" ? row.attempt : 0;
  const codeRaw = typeof row.code === "number" ? row.code : 0;
  const reason = typeof row.reason === "string" && REASONS.has(row.reason) ? row.reason : "";
  return {
    event,
    attempt: Number.isFinite(attemptRaw) ? Math.max(0, Math.min(100, Math.floor(attemptRaw))) : 0,
    code: Number.isFinite(codeRaw) ? Math.max(0, Math.min(4999, Math.floor(codeRaw))) : 0,
    reason,
  };
}

/** The alerts page posts open, close, and reconnect here. The app log is the record. */
export function registerAlertOverlayConnection(
  server: OverlayServer,
  log: { info: (message: string, extra?: Record<string, unknown>) => void },
): void {
  server.registerRoute("POST", "/overlay/alerts/connection", async (req, res) => {
    if (!server.checkSideDoor(req, "alerts")) {
      res.writeHead(401, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    const report = sanitizeAlertOverlayReport(await readJson(req));
    if (report) {
      log.info("alert overlay socket", {
        event: report.event,
        attempt: report.attempt,
        code: report.code,
        reason: report.reason,
      });
    }
    res.writeHead(204, { "Cache-Control": "no-store" });
    res.end();
  });
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 4_000) {
        tooBig = true;
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooBig) {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown);
      } catch {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });
}
