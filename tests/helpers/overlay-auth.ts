import { createTicketSigner, type TicketSigner } from "../../src/main/overlay-tickets";
import type { OverlayServerAuth } from "../../src/main/server";

/**
 * Shared test auth for the overlay server and widget host (#884). Both now
 * require auth at construction; tests pass a fixed-key signer plus a
 * `verifyRootKey` that accepts one fixed secret, so any test can mint the ticket
 * it needs with the same key the server verifies.
 */

/** A fixed 32-byte signing key, shared by every test that needs one. */
export const TEST_SIGNING_KEY = Buffer.from("ap2-3a-test-signing-key-32-bytes", "utf8");

/** The one fixed root secret the test `verifyRootKey` accepts. */
export const TEST_ROOT_SECRET = "ap2-3a-test-root-secret-0123456789";

/** A signer over the shared fixed key, with an optional injected clock. */
export function testSigner(nowSeconds?: () => number): TicketSigner {
  return createTicketSigner(TEST_SIGNING_KEY, nowSeconds ? { nowSeconds } : {});
}

/** Server auth wiring over the shared fixed key and secret. */
export function testAuth(nowSeconds?: () => number): OverlayServerAuth {
  const signer = testSigner(nowSeconds);
  return {
    signer: () => signer,
    verifyRootKey: (presented) => presented === TEST_ROOT_SECRET,
  };
}

/**
 * Normalize a served document page for structural comparison: the keyed page
 * carries a minted ticket set inline (`var scTickets = {...};`) and a per-page
 * `doc` credential in the chat iframe URL; replace the set with the empty set
 * the unwired pages used to carry and drop the `doc` query, so byte-for-byte
 * structure assertions still hold. Ticket values are base64url, so the `[^}]*`
 * and `[^"&]+` spans are safe.
 */
export function stripPageTickets(html: string): string {
  return html
    .replace(/scTickets = \{[^}]*\};/g, "scTickets = {};")
    .replace(/&doc=[^"&]+/g, "")
    .replace(/\?doc=[^"&]+/g, "");
}
