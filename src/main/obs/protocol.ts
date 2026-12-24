import crypto from "node:crypto";
import { OBS_EVENT_SUBSCRIPTIONS } from "../../shared/obs-connection";

/**
 * The obs-websocket v5 opcodes this client speaks, in one place.
 *
 * The official map is: 0 Hello, 1 Identify, 2 Identified, 3 Reidentify,
 * 5 Event, 6 Request, 7 RequestResponse, 8 RequestBatch,
 * 9 RequestBatchResponse. Op 4 does not exist. Getting one of these wrong
 * is not subtle: a real OBS closes the connection with 4006
 * "Unknown OpCode: N" the first time it sees the wrong one.
 */
export const OBS_OPCODE = {
  hello: 0,
  identify: 1,
  identified: 2,
  event: 5,
  request: 6,
  requestResponse: 7,
} as const;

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
  op: typeof OBS_OPCODE.identify;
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
  return { op: OBS_OPCODE.identify, d };
}
