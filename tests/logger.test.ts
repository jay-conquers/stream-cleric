import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as mainLogger from "../src/main/logger";
import { LOG_OLD_FILES, Logger } from "../src/shared/logger";
import { expectPrivateMode } from "./expect-mode";

describe("app log", () => {
  it("keeps queued lines in order and writes them before flush returns", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-log-"));
    const file = path.join(dir, "logs", "stream-cleric.log");
    const log = new Logger(file, { maxBytes: 1024 * 1024 });
    const messages = Array.from({ length: 40 }, (_, index) => `line-${index}`);
    for (const message of messages) log.info(message);
    expect(log.lines.at(-1)).toContain("line-39");
    await log.flush();
    const written = messagesIn(fs.readFileSync(file, "utf8"));
    expect(written).toEqual(messages);
    expectPrivateMode(file, 0o600);
    expectPrivateMode(path.dirname(file), 0o700);
  });

  it("rotates at the size cap, keeps a bounded set of old files, and redacts secrets", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-log-rot-"));
    const file = path.join(dir, "logs", "stream-cleric.log");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "already there\n");
    const log = new Logger(file, { maxBytes: 1, oldFiles: 2 });
    log.info("one");
    log.info("two");
    log.info("three");
    log.info("oauth:super-secret-value");
    log.info("five");
    await log.flush();

    expect(fs.existsSync(`${file}.3`)).toBe(false);
    const archived = [fs.readFileSync(`${file}.2`, "utf8"), fs.readFileSync(`${file}.1`, "utf8"), fs.readFileSync(file, "utf8")];
    const written = archived.flatMap((text) => messagesIn(text));
    expect(written).toEqual(["three", "oauth:[redacted]", "five"]);
    expect(archived.join("")).not.toContain("super-secret-value");
    expect(archived.join("")).not.toContain("already there");
    expect(archived.join("")).not.toContain(" info one");
    expectPrivateMode(file, 0o600);
    expectPrivateMode(`${file}.1`, 0o600);
  });

  it("keeps the newest five archives by default, and nothing older", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-log-old-"));
    const file = path.join(dir, "logs", "stream-cleric.log");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "already there\n");
    // The file already has bytes and every line is over the cap, so each line rotates the one before it.
    const log = new Logger(file, { maxBytes: 1 });
    for (const message of ["one", "two", "three", "four", "five", "six", "seven"]) log.info(message);
    await log.flush();

    expect(LOG_OLD_FILES).toBe(5);
    // `.1` is the newest archive.
    const archived = [5, 4, 3, 2, 1].map((index) => messagesIn(fs.readFileSync(`${file}.${index}`, "utf8")).join());
    expect(archived).toEqual(["two", "three", "four", "five", "six"]);
    expect(messagesIn(fs.readFileSync(file, "utf8"))).toEqual(["seven"]);
    expect(fs.existsSync(`${file}.6`)).toBe(false);
    expect(fs.readFileSync(`${file}.5`, "utf8")).not.toContain("one");
    expect(fs.readFileSync(`${file}.5`, "utf8")).not.toContain("already there");
    expectPrivateMode(`${file}.5`, 0o600);
  });

  it("the old main-process path hands out the same logger", () => {
    // src/main imports the shim; the callers there are not to change with the move.
    expect(mainLogger.Logger).toBe(Logger);
    expect(mainLogger.LOG_OLD_FILES).toBe(LOG_OLD_FILES);
  });

  it("still records a line when the log file cannot be opened", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleric-log-blocked-"));
    const blocker = path.join(dir, "not-a-directory");
    fs.writeFileSync(blocker, "x");
    const log = new Logger(path.join(blocker, "stream-cleric.log"));
    expect(() => log.info("still remembered")).not.toThrow();
    await log.flush();
    expect(log.lines.some((line) => line.includes("still remembered"))).toBe(true);
  });
});

function messagesIn(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => line.slice(line.indexOf(" info ") + " info ".length));
}
