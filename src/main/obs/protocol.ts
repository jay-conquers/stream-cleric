import crypto from "node:crypto";
import { OBS_EVENT_SUBSCRIPTIONS } from "../../shared/obs-connection";

/**
 * obs-websocket v5 handshake.
 * Authentication is base64(sha256(password + salt)), then base64(sha256(that + challenge)).
 * The password is an argument. It is not written into the returned string's neighbors.
 */

export function obsAuthentication(password: string, salt: string, challenge: string): string {
  const secret = crypto.createHash("sha256").update(password + salt).digest("base64");
  return crypto.createHash("sha256").update(secret + challenge).digest("base64");
}

export function obsIdentify(password: string, hello: { authentication?: { salt?: string; challenge?: string } }): {
  op: 1;
  d: { rpcVersion: 1; eventSubscriptions: number; authentication?: string };
} {
  const d: { rpcVersion: 1; eventSubscriptions: number; authentication?: string } = {
    rpcVersion: 1,
    eventSubscriptions: OBS_EVENT_SUBSCRIPTIONS,
  };
  const auth = hello.authentication;
  if (auth && typeof auth.salt === "string" && typeof auth.challenge === "string") {
    d.authentication = obsAuthentication(password, auth.salt, auth.challenge);
  }
  return { op: 1, d };
}
