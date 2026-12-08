import { afterEach } from "vitest";
import { flushDurableWrites, setDurablePerformer } from "../src/shared/durable-write";
import { installSecretCipher } from "../src/shared/secret-vault";

/** Finish saves a test left running, and put the real disk writer and the plain secret files back. */
afterEach(async () => {
  setDurablePerformer(null);
  await flushDurableWrites();
  installSecretCipher(null);
});
