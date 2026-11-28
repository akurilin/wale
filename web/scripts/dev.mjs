#!/usr/bin/env node
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const DEFAULT_PORT = 3000;
const MAX_PORT_ATTEMPTS = 100;
// Reserved by web/playwright.config.ts for E2E runs
const RESERVED_PORTS = new Set([3100]);

const webDir = path.resolve(import.meta.dirname, "..");
const stateDir = "/tmp/wale";
const workspaceHash = crypto
  .createHash("sha256")
  .update(webDir)
  .digest("hex")
  .slice(0, 10);
const stateFile = path.join(stateDir, `dev-${workspaceHash}.json`);

function parseExplicitPortFromArgs(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-p" || arg === "--port") {
      const next = args[i + 1];
      if (next && /^\d+$/.test(next)) return Number(next);
    } else if (arg.startsWith("--port=")) {
      const val = arg.slice("--port=".length);
      if (/^\d+$/.test(val)) return Number(val);
    } else if (/^-p\d+$/.test(arg)) {
      return Number(arg.slice(2));
    }
  }
  return null;
}

function isTruthyEnv(value) {
  if (!value) return false;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function isFalsyEnv(value) {
  if (!value) return false;
  return ["0", "false", "no", "off"].includes(value.trim().toLowerCase());
}

function canBind(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", (err) => {
      if (err.code === "EADDRINUSE" || err.code === "EACCES") {
        resolve(false);
      } else {
        // Ignore EAFNOSUPPORT / EADDRNOTAVAIL on hosts without IPv6
        resolve(true);
      }
    });
    server.listen({ port, host, exclusive: true }, () => {
      server.close(() => resolve(true));
    });
  });
}

async function isPortFree(port) {
  for (const host of ["127.0.0.1", "0.0.0.0", "::1", "::"]) {
    if (!(await canBind(port, host))) {
      return false;
    }
  }
  return true;
}

async function findAvailablePort(startPort) {
  let port = startPort;
  let checked = 0;

  while (checked < MAX_PORT_ATTEMPTS && port <= 65535) {
    if (!RESERVED_PORTS.has(port)) {
      checked++;
      if (await isPortFree(port)) {
        return port;
      }
    }
    port++;
  }

  throw new Error(
    `Could not find a free port after checking ${MAX_PORT_ATTEMPTS} ports starting at ${startPort}.`,
  );
}

function openBrowser(url) {
  let cmd;
  let args;
  if (process.platform === "darwin") {
    cmd = "open";
    args = [url];
  } else if (process.platform === "win32") {
    cmd = "cmd";
    args = ["/c", "start", "", url];
  } else {
    cmd = "xdg-open";
    args = [url];
  }

  try {
    const opener = spawn(cmd, args, { stdio: "ignore", detached: true });
    opener.on("error", () => {
      // Ignore if no browser opener is available (e.g. headless Linux)
    });
    opener.unref();
  } catch {
    // Non-fatal
  }
}

async function waitForServerAndOpen(port, child) {
  const url = `http://localhost:${port}`;
  const healthUrl = `${url}/api/health`;
  const deadline = Date.now() + 30_000;

  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.killed) return;
    try {
      await fetch(healthUrl, { signal: AbortSignal.timeout(1000) });
      if (child.exitCode !== null || child.killed) return;
      openBrowser(url);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

function writeState(data) {
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(data, null, 2));
  } catch {
    // Non-fatal: dev server still works without state tracking
  }
}

function cleanupState(expectedPid) {
  try {
    if (!fs.existsSync(stateFile)) return;
    const current = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    if (current.pid === expectedPid) {
      fs.unlinkSync(stateFile);
    }
  } catch {
    // Ignore cleanup errors
  }
}

async function main() {
  const rawArgs = process.argv.slice(2);
  let disableOpenFromFlag = false;
  let forceOpenFromFlag = false;
  const passthroughArgs = [];

  for (const arg of rawArgs) {
    if (arg === "--no-open") {
      disableOpenFromFlag = true;
    } else if (arg === "--open") {
      forceOpenFromFlag = true;
    } else {
      passthroughArgs.push(arg);
    }
  }

  const cliPort = parseExplicitPortFromArgs(passthroughArgs);
  const envPort =
    process.env.PORT && /^\d+$/.test(process.env.PORT)
      ? Number(process.env.PORT)
      : null;

  const isPlaywright = process.env.NEXT_DIST_DIR === ".next-playwright";
  const isCI = isTruthyEnv(process.env.CI);
  const disableOpenFromEnv =
    isTruthyEnv(process.env.NO_OPEN) || isFalsyEnv(process.env.OPEN);

  const shouldOpenBrowser =
    forceOpenFromFlag ||
    (!disableOpenFromFlag && !disableOpenFromEnv && !isPlaywright && !isCI);

  let chosenPort;
  const nextArgs = ["dev", ...passthroughArgs];

  if (cliPort !== null) {
    chosenPort = cliPort;
  } else if (envPort !== null) {
    chosenPort = envPort;
    nextArgs.push("-p", String(chosenPort));
  } else {
    chosenPort = await findAvailablePort(DEFAULT_PORT);
    if (chosenPort !== DEFAULT_PORT) {
      console.log(
        `Port ${DEFAULT_PORT} is busy — starting Wale on http://localhost:${chosenPort}`,
      );
    }
    nextArgs.push("-p", String(chosenPort));
  }

  const nextBin = path.join(webDir, "node_modules", ".bin", "next");
  const child = spawn(nextBin, nextArgs, {
    cwd: webDir,
    stdio: "inherit",
    env: {
      ...process.env,
      PORT: String(chosenPort),
    },
  });

  const trackState = !isPlaywright;
  if (trackState) {
    writeState({
      pid: process.pid,
      childPid: child.pid,
      port: chosenPort,
      cwd: webDir,
      startedAt: new Date().toISOString(),
    });
  }

  if (shouldOpenBrowser) {
    void waitForServerAndOpen(chosenPort, child);
  }

  const forwardSignal = (signal) => {
    if (child.exitCode === null && !child.killed) {
      child.kill(signal);
    }
  };

  process.on("SIGINT", () => forwardSignal("SIGINT"));
  process.on("SIGTERM", () => forwardSignal("SIGTERM"));
  process.on("SIGHUP", () => forwardSignal("SIGHUP"));

  child.on("exit", (code, signal) => {
    if (trackState) {
      cleanupState(process.pid);
    }
    if (signal) {
      process.kill(process.pid, signal);
    } else {
      process.exit(code ?? 0);
    }
  });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
