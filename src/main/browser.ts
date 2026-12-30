import { verificationUrlProblem } from "../shared/cantrip";
import { cantripBaseUrl } from "./cantrip/client";

const ALLOWED_EXTERNAL = [
  /^https:\/\/www\.twitch\.tv\/activate(?:[/?#]|$)/,
  /^https:\/\/dev\.twitch\.tv\/console\/apps\/?(?:[?#]|$)/,
  /^https:\/\/dev\.twitch\.tv\/docs\/authentication(?:[/?#]|$)/,
  /^http:\/\/127\.0\.0\.1:\d+\/portal\/?$/,
  /^http:\/\/localhost:\d+\/portal\/?$/,
  /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth(?:[?#]|$)/,
  /^https:\/\/console\.cloud\.google\.com\/apis\/credentials(?:[/?#]|$)/,
  /^https:\/\/console\.cloud\.google\.com\/apis\/library\/youtube\.googleapis\.com(?:[/?#]|$)/,
  /^https:\/\/console\.cloud\.google\.com\/apis\/api\/youtube\.googleapis\.com(?:[/?#]|$)/,
  /^https:\/\/studio\.youtube\.com\/$/,
  /^https:\/\/studio\.youtube\.com\/video\/[A-Za-z0-9_-]{11}\/livestreaming$/,
  /^https:\/\/studio\.youtube\.com\/channel\/UC[A-Za-z0-9_-]{22}\/livestreaming$/,
  /^https:\/\/id\.kick\.com\/oauth\/authorize(?:[?#]|$)/,
  /^https:\/\/kick\.com\/settings\/developer(?:[/?#]|$)/,
  /^https:\/\/docs\.kick\.com\/(?:[^\s]*)?$/,
  /^https:\/\/github\.com\/jay-conquers\/stream-cleric\/blob\/main\/docs\/kick-relay\.md(?:[?#]|$)/,
  /^https:\/\/github\.com\/jay-conquers\/stream-cleric\/releases\/latest(?:[?#]|$)/,
  /^https:\/\/github\.com\/jay-conquers\/stream-cleric\/releases\/tag\/v(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:[?#]|$)/,
];

export function assertAllowedExternal(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("That link cannot be opened.");
  }
  const href = parsed.toString();
  const allowed =
    ALLOWED_EXTERNAL.some((pattern) => pattern.test(href)) ||
    // The Cantrip connect service validates the page against the configured API
    // origin with this same rule before it asks the opener to open it.
    verificationUrlProblem(href, cantripBaseUrl()) === null;
  if (!allowed) {
    throw new Error("That link cannot be opened.");
  }
  return href;
}
