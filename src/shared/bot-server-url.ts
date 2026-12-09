/** The desk sends the admin token to this origin. Public servers must be https. */
export function validateBotServerUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("The bot server URL must be https://bot.example.com, or http://localhost for a server on this computer.");
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("The bot server URL must be https, except on localhost.");
  }
  if (url.username || url.password) throw new Error("Don't put a password in the bot server URL.");
  return url.origin;
}
