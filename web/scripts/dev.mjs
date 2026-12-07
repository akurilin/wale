#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  BROWSER_RESERVED_PORTS,
  computeWorkspaceHash,
  DEFAULT_E2E_PORT,
  extractSearchPathSchema,
  getCandidateE2ePort,
  getDevStateFile,
  getGitWorktreeInfo,
  getTmpBaseDir,
  getWebDir,
  getWorktreeSchemaName,
  isFalsyEnv,
  isLocalPostgresUrl,
  isTruthyEnv,
  resolveEffectiveDevEnvKey,
} from "./workspace.mjs";

const DEFAULT_PORT = 3000;
const MAX_PORT_ATTEMPTS = 100;

const webDir = getWebDir(import.meta.dirname);
const gitInfo = getGitWorktreeInfo(webDir);
const workspaceHash = computeWorkspaceHash(webDir);
const expectedWorktreeSchema = getWorktreeSchemaName(workspaceHash);
const stateDir = getTmpBaseDir();
const stateFile = getDevStateFile(workspaceHash);
// Reserved by web/playwright.config.ts and browser/Next.js unsafe-port rules
const RESERVED_PORTS = new Set([
  ...BROWSER_RESERVED_PORTS,
  DEFAULT_E2E_PORT,
  getCandidateE2ePort(webDir, gitInfo.isLinkedWorktree),
]);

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

function validateWorktreeDatabaseUrl(isPlaywright) {
  if (isPlaywright || !gitInfo.isLinkedWorktree || isTruthyEnv(process.env.CI)) {
    return null;
  }
  if (isTruthyEnv(process.env.WALE_ALLOW_SHARED_DB)) {
    return null;
  }

  const { value: dbUrl, source } = resolveEffectiveDevEnvKey(
    webDir,
    "DATABASE_URL",
  );
  if (!dbUrl) {
    throw new Error(
      "Linked git worktree is missing DATABASE_URL. Run `make wt-init` (or `make setup`) first to provision an isolated Postgres schema.",
    );
  }
  if (!isLocalPostgresUrl(dbUrl)) {
    throw new Error(
      `Linked git worktree DATABASE_URL (from ${source}) points at a non-local Postgres host.\n` +
        "Run `make wt-init` to use a local isolated schema (or set WALE_ALLOW_SHARED_DB=1 to override).",
    );
  }
  const schema = extractSearchPathSchema(dbUrl);
  if (schema !== expectedWorktreeSchema) {
    throw new Error(
      `Linked git worktree DATABASE_URL (from ${source}) targets schema "${schema ?? "public"}" instead of this worktree's schema "${expectedWorktreeSchema}".\n` +
        "Run `make wt-init` first to isolate this worktree (or set WALE_ALLOW_SHARED_DB=1 to override).",
    );
  }
  return dbUrl;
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
  const validatedDbUrl = validateWorktreeDatabaseUrl(isPlaywright);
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
  const childEnv = {
    ...process.env,
    PORT: String(chosenPort),
  };
  if (validatedDbUrl) {
    childEnv.DATABASE_URL = validatedDbUrl;
  }
  const child = spawn(nextBin, nextArgs, {
    cwd: webDir,
    stdio: "inherit",
    env: childEnv,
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
