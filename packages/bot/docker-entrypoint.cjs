"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

/**
 * The container starts as root so an existing volume can be handed to the
 * node user. The bot itself does not listen until that drop succeeds.
 */
function nodeAccount() {
  let text = "";
  try {
    text = fs.readFileSync("/etc/passwd", "utf8");
  } catch {
    return null;
  }
  for (const line of text.split("\n")) {
    const parts = line.split(":");
    if (parts[0] === "node" && parts[2] && parts[3]) {
      return { uid: Number(parts[2]), gid: Number(parts[3]) };
    }
  }
  return null;
}

function tightenTree(dir, owner) {
  const root = path.resolve(dir);
  const visit = (current) => {
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) return;
    const resolved = path.resolve(current);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) return;
    if (stat.isDirectory()) {
      if (owner) fs.chownSync(current, owner.uid, owner.gid);
      fs.chmodSync(current, 0o700);
      for (const name of fs.readdirSync(current)) visit(path.join(current, name));
      return;
    }
    if (!stat.isFile()) return;
    if (owner) fs.chownSync(current, owner.uid, owner.gid);
    fs.chmodSync(current, 0o600);
  };
  visit(root);
}

/** `STREAMCLERIC_<suffix>`. An empty value is unset. */
function brandEnv(suffix) {
  const current = process.env[`STREAMCLERIC_${suffix}`];
  if (current) return current;
  return "";
}

function main() {
  // Default only when the directory is unset.
  if (!brandEnv("BOT_DIR")) process.env.STREAMCLERIC_BOT_DIR = "/data";
  const dir = brandEnv("BOT_DIR");
  fs.mkdirSync(dir, { recursive: true });
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    const account = nodeAccount();
    if (!account) {
      console.error("The image has no node user. Refusing to run the bot as root.");
      process.exit(1);
    }
    try {
      tightenTree(dir, account);
    } catch {
      console.error("Could not prepare the data directory before dropping root.");
      process.exit(1);
    }
    process.setgid(account.gid);
    process.setuid(account.uid);
  }
  try {
    fs.accessSync(dir, fs.constants.W_OK);
  } catch {
    console.error(`The bot cannot write ${dir}. Start the container as root once so it can hand the volume to the node user.`);
    process.exit(1);
  }
  if (brandEnv("HOSTED") === "1") {
    runHosted();
    return;
  }
  require("./bot.cjs");
}

/**
 * Hosted machines run two processes (Phase 3 F1). The overlay server is spawned
 * first with the signer key in its environment, then the key is deleted from
 * this process's environment, then the bot is spawned with the scrubbed
 * environment. The bot is a child, not an in-process require, precisely so its
 * exec environment — and every subprocess it ever spawns — never holds the key.
 */
function runHosted() {
  const overlayScript = path.join(__dirname, "overlay.cjs");
  const botScript = path.join(__dirname, "bot.cjs");
  let overlay = null;
  let bot = null;
  let exiting = false;

  const note = (message) => console.error(`[entrypoint] ${message}`);

  const stop = (child, signal) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    try {
      child.kill(signal);
    } catch {
      // The child is already gone.
    }
  };

  const finish = (code, why) => {
    if (exiting) return;
    exiting = true;
    note(why);
    // The entrypoint's life is the machine's life: a half-alive machine is the
    // silent failure this wave exists to kill, so the survivor is terminated.
    stop(overlay, "SIGTERM");
    stop(bot, "SIGTERM");
    process.exit(code);
  };

  const spawnChild = (name, script, env) => {
    const child = spawn(process.execPath, [script], { stdio: "inherit", env });
    child.on("error", (err) => finish(1, `${name} failed to spawn: ${err.message}`));
    child.on("exit", (code, signal) => {
      const detail = signal ? `signal ${signal}` : `code ${code === null ? 1 : code}`;
      finish(code === null ? 1 : code, `${name} exited with ${detail}`);
    });
    return child;
  };

  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => {
      note(`received ${signal}; forwarding`);
      stop(overlay, signal);
      stop(bot, signal);
    });
  }

  try {
    overlay = spawnChild("overlay", overlayScript, { ...process.env });
  } finally {
    // Keep the key's span in this process as short as the contract allows:
    // spawn the overlay, delete the key, spawn the bot. Nothing else is spawned.
    delete process.env.STREAMCLERIC_SIGNER_KEY;
  }
  bot = spawnChild("bot", botScript, process.env);
}

if (require.main === module) main();

module.exports = { tightenTree, nodeAccount, runHosted };
