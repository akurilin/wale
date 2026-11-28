#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const webDir = path.resolve(import.meta.dirname, "..");
const workspaceHash = crypto
  .createHash("sha256")
  .update(webDir)
  .digest("hex")
  .slice(0, 10);
const stateFile = path.join("/tmp/wale", `dev-${workspaceHash}.json`);

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function getListeningPids(port) {
  if (!Number.isInteger(port) || port <= 0) return [];
  try {
    const out = execFileSync("lsof", [`-tiTCP:${port}`, "-sTCP:LISTEN"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!out) return [];
    return out
      .split(/\s+/)
      .map((s) => Number(s))
      .filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    return [];
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function stopPid(pid) {
  if (!isAlive(pid)) return false;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return false;
  }

  for (let i = 0; i < 20; i++) {
    if (!isAlive(pid)) return true;
    await sleep(100);
  }

  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Process exited between check and SIGKILL
  }
  return true;
}

async function main() {
  if (!fs.existsSync(stateFile)) {
    console.log("No local Wale dev server is currently tracked as running.");
    return;
  }

  let state;
  try {
    state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  } catch {
    fs.rmSync(stateFile, { force: true });
    console.log("Cleaned up stale Wale dev server state.");
    return;
  }

  const pids = new Set();
  if (isAlive(state.childPid)) pids.add(state.childPid);
  if (isAlive(state.pid)) pids.add(state.pid);

  // Only inspect the recorded port if the tracked dev process is actually alive,
  // so we never accidentally kill an unrelated app that later reused the port.
  if (pids.size > 0 && state.port) {
    for (const pid of getListeningPids(state.port)) {
      pids.add(pid);
    }
  }

  let stoppedAny = false;
  for (const pid of pids) {
    if (await stopPid(pid)) {
      stoppedAny = true;
    }
  }

  fs.rmSync(stateFile, { force: true });

  if (stoppedAny) {
    console.log(`Stopped local Wale dev server on port ${state.port}.`);
  } else {
    console.log(
      `Wale dev server (previously on port ${state.port}) was already stopped.`,
    );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
