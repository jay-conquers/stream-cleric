/**
 * An error whose message was written for the caller, with the HTTP status
 * it should travel with. The bot's validation and its curated
 * upstream-failure sentences throw this. Anything else that reaches the
 * HTTP layer is internal by default: the caller gets a generic answer and
 * the detail goes to the server log, never the response.
 */
export class DomainError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function hookError(err: unknown): string {
  const message = err instanceof Error ? err.message : "";
  if (message.startsWith("The hook ") || message.startsWith("That address ")) return message.slice(0, 180);
  return "The hook did not answer.";
}

export function safeError(err: unknown): string {
  const message = err instanceof Error ? err.message : "Bot request failed.";
  return message.replace(/Bearer\s+\S+/gi, "Bearer [redacted]").replace(/OAuth\s+\S+/gi, "OAuth [redacted]").replace(/ya29\.[A-Za-z0-9_\-]+/g, "[redacted]").slice(0, 180);
}
