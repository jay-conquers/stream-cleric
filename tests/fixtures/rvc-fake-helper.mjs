/**
 * Speaks the character-voice JSON-lines protocol and never loads a model.
 * The app tests spawn this instead of Python.
 */
import fs from "node:fs";
import readline from "node:readline";

process.stderr.write("helper log\n");
process.stdout.write(`${JSON.stringify({ event: "ready", proto: 1, python: "3.12.0", torch: "0", devices: ["cpu"], device: "cpu" })}\n`);

const input = readline.createInterface({ input: process.stdin });
input.on("line", (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    process.stdout.write(`${JSON.stringify({ ok: false, code: "internal", message: "The voice engine failed." })}\n`);
    return;
  }
  if (msg.op === "shutdown") {
    process.stdout.write(`${JSON.stringify({ id: msg.id, ok: true })}\n`);
    process.exit(0);
  }
  if (msg.op === "crash") process.exit(1);
  if (msg.op === "hang") return;
  if (msg.op === "unload") {
    process.stdout.write(`${JSON.stringify({ id: msg.id, ok: true })}\n`);
    return;
  }
  if (typeof msg.model === "string" && msg.model.includes("bad-model")) {
    process.stdout.write(`${JSON.stringify({ id: msg.id, ok: false, code: "model", message: "That character voice could not be read." })}\n`);
    return;
  }
  if (msg.op === "warmup") {
    process.stdout.write(`${JSON.stringify({ id: msg.id, ok: true, sr: 40000, device: "cpu" })}\n`);
    return;
  }
  if (msg.op === "inspect") {
    process.stdout.write(`${JSON.stringify({ id: msg.id, ok: true, sr: 40000, version: "v2", f0: true, indexOk: true })}\n`);
    return;
  }
  if (msg.op === "convert" && typeof msg.model === "string" && msg.model.includes("oom-budget")) {
    const budget = Number(msg.budgetMs);
    const tight = Number.isFinite(budget) && budget < 1000;
    setTimeout(() => {
      process.stdout.write(`${JSON.stringify({ id: msg.id, ok: false, code: "oom", message: "The voice engine ran out of memory." })}\n`);
    }, tight ? 0 : 800);
    return;
  }
  if (msg.op === "convert" && typeof msg.output === "string") {
    const body = Buffer.alloc(160, 1);
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + body.length, 4);
    header.write("WAVE", 8);
    header.write("fmt ", 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(40000, 24);
    header.writeUInt32LE(80000, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36);
    header.writeUInt32LE(body.length, 40);
    fs.writeFileSync(msg.output, Buffer.concat([header, body]));
  }
  process.stdout.write(`${JSON.stringify({ id: msg.id, ok: true, ms: 1, sr: 40000, device: "cpu" })}\n`);
});
input.on("close", () => process.exit(0));
