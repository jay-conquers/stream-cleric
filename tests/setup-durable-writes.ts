import { afterEach } from "vitest";
import { flushDurableWrites, setDurablePerformer } from "../src/shared/durable-write";

/** Finish saves a test left running, and put the real disk writer back. */
afterEach(async () => {
  setDurablePerformer(null);
  await flushDurableWrites();
});
