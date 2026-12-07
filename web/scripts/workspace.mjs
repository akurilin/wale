import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_E2E_PORT = 3100;
export const WORKTREE_E2E_PORT_START = 3101;
export const WORKTREE_E2E_PORT_SPAN = 1899; // 3101..4999
export const WORKTREE_SCHEMA_RE = /^wt_[0-9a-f]{10}$/;
export const LOCAL_POSTGRES_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
// Browser-unsafe ports rejected by Chromium and Next.js's KNOWN_RESERVED_PORTS
// within the local dev/E2E port range.
export const BROWSER_RESERVED_PORTS = new Set([3659, 4045, 5060, 5061, 6000]);

export function getRealPath(targetPath) {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

export function getWebDir(fromDir) {
  return getRealPath(path.resolve(fromDir, ".."));
}

export function computeWorkspaceHash(webDir) {
  return crypto
    .createHash("sha256")
    .update(getRealPath(webDir))
    .digest("hex")
    .slice(0, 10);
}

export function getWorktreeSchemaName(workspaceHash) {
  return `wt_${workspaceHash}`;
}

export function isValidWorktreeSchema(name) {
  return typeof name === "string" && WORKTREE_SCHEMA_RE.test(name);
}

export function getTmpBaseDir() {
  return process.platform === "win32"
    ? path.join(os.tmpdir(), "wale")
    : "/tmp/wale";
}

export function getTmpWorkspaceDir(workspaceHash) {
  return path.join(getTmpBaseDir(), workspaceHash);
}

export function getDevStateFile(workspaceHash) {
  return path.join(getTmpBaseDir(), `dev-${workspaceHash}.json`);
}

export function isTruthyEnv(value) {
  if (!value) return false;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

export function isFalsyEnv(value) {
  if (!value) return false;
  return ["0", "false", "no", "off"].includes(value.trim().toLowerCase());
}

function runGit(args, cwd) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export function getGitWorktreeInfo(cwd) {
  const repoRootRaw = runGit(["rev-parse", "--show-toplevel"], cwd);
  if (!repoRootRaw) {
    return {
      inGitRepo: false,
      repoRoot: null,
      gitDir: null,
      gitCommonDir: null,
      mainRepoRoot: null,
      isLinkedWorktree: false,
      branch: null,
    };
  }

  const repoRoot = getRealPath(repoRootRaw);
  const gitDirRaw = runGit(["rev-parse", "--git-dir"], repoRoot);
  const gitCommonDirRaw = runGit(["rev-parse", "--git-common-dir"], repoRoot);
  const gitDir = gitDirRaw
    ? getRealPath(path.resolve(repoRoot, gitDirRaw))
    : null;
  const gitCommonDir = gitCommonDirRaw
    ? getRealPath(path.resolve(repoRoot, gitCommonDirRaw))
    : null;

  const isLinkedWorktree = Boolean(
    gitDir && gitCommonDir && gitDir !== gitCommonDir,
  );
  const mainRepoRoot = gitCommonDir
    ? getRealPath(path.dirname(gitCommonDir))
    : repoRoot;
  const branchRaw = runGit(["rev-parse", "--abbrev-ref", "HEAD"], repoRoot);
  const branch = branchRaw && branchRaw !== "HEAD" ? branchRaw : null;

  return {
    inGitRepo: true,
    repoRoot,
    gitDir,
    gitCommonDir,
    mainRepoRoot,
    isLinkedWorktree,
    branch,
  };
}

export function listGitWorktrees(cwd) {
  const out = runGit(["worktree", "list", "--porcelain"], cwd);
  if (!out) return [];

  const entries = [];
  let current = null;
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) {
      if (current) entries.push(current);
      const rawPath = line.slice("worktree ".length).trim();
      current = {
        path: getRealPath(rawPath),
        branch: null,
        bare: false,
        prunable: false,
      };
    } else if (current && line.startsWith("branch ")) {
      const ref = line.slice("branch ".length).trim();
      current.branch = ref.replace(/^refs\/heads\//, "");
    } else if (current && line === "bare") {
      current.bare = true;
    } else if (current && (line === "prunable" || line.startsWith("prunable "))) {
      current.prunable = true;
    }
  }
  if (current) entries.push(current);
  return entries;
}

export function getCandidateE2ePort(webDir, isLinkedWorktree) {
  const envPort = process.env.E2E_PORT?.trim();
  if (envPort && /^\d+$/.test(envPort)) {
    return Number(envPort);
  }
  if (!isLinkedWorktree || isTruthyEnv(process.env.CI)) {
    return DEFAULT_E2E_PORT;
  }
  const hash = computeWorkspaceHash(webDir);
  let offset = parseInt(hash.slice(0, 8), 16) % WORKTREE_E2E_PORT_SPAN;
  let port = WORKTREE_E2E_PORT_START + offset;
  while (BROWSER_RESERVED_PORTS.has(port)) {
    offset = (offset + 1) % WORKTREE_E2E_PORT_SPAN;
    port = WORKTREE_E2E_PORT_START + offset;
  }
  return port;
}

/**
 * Synchronously selects a free, browser-safe TCP port starting from
 * `preferredPort`. Used once by Playwright's parent runner process so the
 * chosen port can be propagated via `process.env.E2E_PORT` to `webServer`,
 * `globalSetup`, and worker processes without races or reserved-port failures.
 */
export function findAvailableE2ePortSync(preferredPort, maxAttempts = 200) {
  const reserved = JSON.stringify([...BROWSER_RESERVED_PORTS]);
  const script = `
    const net = require("node:net");
    const reserved = new Set(${reserved});
    const start = ${Number(preferredPort)};
    const maxAttempts = ${Number(maxAttempts)};
    const hosts = ["127.0.0.1", "0.0.0.0", "::1", "::"];
    function canBind(port, host) {
      return new Promise((resolve) => {
        const s = net.createServer();
        s.unref();
        s.once("error", (err) => {
          resolve(!(err.code === "EADDRINUSE" || err.code === "EACCES"));
        });
        s.listen({ port, host, exclusive: true }, () => s.close(() => resolve(true)));
      });
    }
    (async () => {
      let port = start;
      for (let i = 0; i < maxAttempts && port <= 65535; i++, port++) {
        if (reserved.has(port)) continue;
        let free = true;
        for (const h of hosts) {
          if (!(await canBind(port, h))) { free = false; break; }
        }
        if (free) { process.stdout.write(String(port)); return; }
      }
      process.exit(1);
    })();
  `;
  const out = execFileSync(process.execPath, ["-e", script], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  const port = Number(out);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(
      `Could not find a free E2E port starting from ${preferredPort}. Set E2E_PORT explicitly.`,
    );
  }
  return port;
}

export function isLocalPostgresUrl(urlString) {
  try {
    const parsed = new URL(urlString);
    return (
      (parsed.protocol === "postgres:" || parsed.protocol === "postgresql:") &&
      LOCAL_POSTGRES_HOSTS.has(parsed.hostname)
    );
  } catch {
    return false;
  }
}

export function extractSearchPathSchema(urlString) {
  try {
    const parsed = new URL(urlString);
    const options = parsed.searchParams.get("options");
    if (!options) return null;
    const match = options.match(/(?:^|\s)-c\s*search_path=([^\s,]+)/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export function withPostgresSchema(urlString, schemaName, databaseName = null) {
  if (!isValidWorktreeSchema(schemaName)) {
    throw new Error(`Invalid worktree schema name: ${schemaName}`);
  }
  const parsed = new URL(urlString);
  if (databaseName) {
    parsed.pathname = `/${databaseName}`;
  }
  parsed.searchParams.set("options", `-csearch_path=${schemaName}`);
  return parsed.href;
}

export function stripPostgresOptions(urlString, databaseName = null) {
  const parsed = new URL(urlString);
  if (databaseName) {
    parsed.pathname = `/${databaseName}`;
  }
  parsed.searchParams.delete("options");
  return parsed.href;
}

export function unquoteEnvValue(raw) {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function readEnvKeyFromFile(filePath, key) {
  if (!fs.existsSync(filePath)) return null;
  const content = fs.readFileSync(filePath, "utf8");
  const re = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=(.*)$`, "m");
  const match = content.match(re);
  return match ? unquoteEnvValue(match[1]) : null;
}

/**
 * Resolves the effective value of an env key using Next.js development
 * precedence: process.env > .env.development.local > .env.local >
 * .env.development > .env.
 */
export function resolveEffectiveDevEnvKey(webDir, key) {
  const fromProcess = process.env[key]?.trim();
  if (fromProcess) {
    return { value: fromProcess, source: "process.env" };
  }
  const files = [
    ".env.development.local",
    ".env.local",
    ".env.development",
    ".env",
  ];
  for (const name of files) {
    const fullPath = path.join(webDir, name);
    const val = readEnvKeyFromFile(fullPath, key);
    if (val) {
      return { value: val, source: name };
    }
  }
  return { value: null, source: null };
}
