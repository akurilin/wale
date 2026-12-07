#!/usr/bin/env node
/**
 * Worktree lifecycle & isolation helper for concurrent agent work.
 *
 * Uses only Node built-ins at startup so it can run in a brand-new git worktree
 * before `web/node_modules` exists. Postgres is loaded dynamically after
 * dependencies are cloned/installed.
 *
 * Commands:
 *   init [--force] [--from <repoPath>] [--target-web <webDir>] [--no-prune]
 *   setup                  (worktree-aware: runs `init` in a linked worktree,
 *                           otherwise runs standard main-checkout setup)
 *   reset                  (drops and recreates the current worktree's isolated
 *                           Postgres schemas and re-runs all migrations cleanly)
 *   new <slug> [--dir <parentDir>] [--base <ref>]
 *   rm <slug-or-path> [--force]
 *   prune [--dry-run]
 *   migration <name>
 */
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  computeWorkspaceHash,
  extractSearchPathSchema,
  getCandidateE2ePort,
  getDevStateFile,
  getGitWorktreeInfo,
  getRealPath,
  getTmpBaseDir,
  getTmpWorkspaceDir,
  getWebDir,
  getWorktreeSchemaName,
  isLocalPostgresUrl,
  isValidWorktreeSchema,
  listGitWorktrees,
  readEnvKeyFromFile,
  stripPostgresOptions,
  unquoteEnvValue,
  withPostgresSchema,
} from "./workspace.mjs";

const TEST_DATABASE = "wale_test";
const LOCKFILE_MARKER = ".wale-lockfile.sha256";
const defaultWebDir = getWebDir(import.meta.dirname);
const callerCwd = process.env.INIT_CWD || process.cwd();

function sha256File(filePath) {
  return crypto
    .createHash("sha256")
    .update(fs.readFileSync(filePath))
    .digest("hex");
}

function readEnvKey(content, key) {
  const re = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=(.*)$`, "m");
  const match = content.match(re);
  return match ? unquoteEnvValue(match[1]) : null;
}

function upsertEnvKey(content, key, value) {
  const re = new RegExp(`^(\\s*(?:export\\s+)?${key}\\s*=).*$`, "m");
  if (re.test(content)) {
    // Use function replacer so `$` in database passwords is never interpreted
    // as a regex replacement pattern.
    return content.replace(re, (_, prefix) => `${prefix}${value}`);
  }
  const suffix = content.endsWith("\n") || content.length === 0 ? "" : "\n";
  return `${content}${suffix}${key}=${value}\n`;
}

function commentOutLocalAppUrl(content) {
  return content.replace(
    /^(\s*(?:export\s+)?APP_URL\s*=\s*["']?https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?["']?\s*)$/gm,
    "# $1  # Commented out by wt-init so getAppUrl() follows dynamic PORT",
  );
}

function writeOwnerOnlyEnv(filePath, content) {
  fs.writeFileSync(filePath, content, { mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Best-effort on platforms that ignore POSIX modes
  }
}

function isSourceNodeModulesFresh(sourceWebDir) {
  const sourceModules = path.join(sourceWebDir, "node_modules");
  const sourceLock = path.join(sourceWebDir, "package-lock.json");
  const installedLock = path.join(sourceModules, ".package-lock.json");
  if (!fs.existsSync(sourceModules) || !fs.existsSync(sourceLock)) {
    return false;
  }
  if (!fs.existsSync(installedLock)) {
    return false;
  }
  try {
    return (
      fs.statSync(installedLock).mtimeMs >= fs.statSync(sourceLock).mtimeMs
    );
  } catch {
    return false;
  }
}

function ensureNodeModules(targetWebDir, sourceWebDir) {
  const targetModules = path.join(targetWebDir, "node_modules");
  const targetLock = path.join(targetWebDir, "package-lock.json");
  const markerPath = path.join(targetModules, LOCKFILE_MARKER);
  const currentLockHash = fs.existsSync(targetLock)
    ? sha256File(targetLock)
    : null;

  if (fs.existsSync(targetModules)) {
    const recordedHash = fs.existsSync(markerPath)
      ? fs.readFileSync(markerPath, "utf8").trim()
      : null;
    if (currentLockHash && recordedHash === currentLockHash) {
      console.log("Dependencies are up to date in web/node_modules.");
      return;
    }
    console.log("Lockfile changed (or unverified) — refreshing dependencies with npm ci...");
    execFileSync("npm", ["ci"], { cwd: targetWebDir, stdio: "inherit" });
    if (currentLockHash) {
      fs.writeFileSync(markerPath, `${currentLockHash}\n`);
    }
    return;
  }

  const sourceModules = sourceWebDir
    ? path.join(sourceWebDir, "node_modules")
    : null;
  const sourceLock = sourceWebDir
    ? path.join(sourceWebDir, "package-lock.json")
    : null;

  const canCowClone =
    process.platform === "darwin" &&
    sourceWebDir &&
    sourceModules &&
    sourceLock &&
    currentLockHash &&
    fs.existsSync(sourceLock) &&
    isSourceNodeModulesFresh(sourceWebDir) &&
    sha256File(sourceLock) === currentLockHash;

  if (canCowClone) {
    console.log("Cloning web/node_modules via APFS copy-on-write...");
    const clone = spawnSync("cp", ["-c", "-R", sourceModules, targetModules], {
      stdio: "inherit",
    });
    if (clone.status === 0 && fs.existsSync(targetModules)) {
      fs.writeFileSync(markerPath, `${currentLockHash}\n`);
      return;
    }
    fs.rmSync(targetModules, { recursive: true, force: true });
    console.log("APFS clone unavailable; falling back to npm ci...");
  }

  console.log("Installing dependencies with npm ci...");
  execFileSync("npm", ["ci"], { cwd: targetWebDir, stdio: "inherit" });
  if (currentLockHash) {
    fs.writeFileSync(markerPath, `${currentLockHash}\n`);
  }
}

async function loadPostgres(modulesWebDir) {
  const pgEntry = path.join(
    modulesWebDir,
    "node_modules",
    "postgres",
    "src",
    "index.js",
  );
  if (!fs.existsSync(pgEntry)) {
    throw new Error(
      `Could not locate postgres driver at ${pgEntry}. Run npm install first.`,
    );
  }
  const mod = await import(pathToFileURL(pgEntry).href);
  return mod.default;
}

function sqlStringLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

async function provisionSchema(postgres, baseUrl, schemaName, ownerPath) {
  if (!isValidWorktreeSchema(schemaName)) {
    throw new Error(`Refusing to create invalid schema name: ${schemaName}`);
  }
  const sql = postgres(baseUrl, { max: 1, onnotice: () => {} });
  try {
    await sql.unsafe(`create schema if not exists "${schemaName}"`);
    await sql.unsafe(
      `comment on schema "${schemaName}" is ${sqlStringLiteral(ownerPath)}`,
    );
  } finally {
    await sql.end();
  }
}

async function dropSchema(postgres, baseUrl, schemaName) {
  if (!isValidWorktreeSchema(schemaName)) {
    throw new Error(`Refusing to drop invalid schema name: ${schemaName}`);
  }
  const sql = postgres(baseUrl, { max: 1, onnotice: () => {} });
  try {
    await sql.unsafe(`drop schema if exists "${schemaName}" cascade`);
  } finally {
    await sql.end();
  }
}

function runMigrations(targetWebDir, databaseUrl, label) {
  console.log(`Running migrations (${label})...`);
  execFileSync(process.execPath, [path.join(targetWebDir, "db", "migrate.mjs")], {
    cwd: targetWebDir,
    stdio: "inherit",
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
    },
  });
}

function loadDatabaseUrls(targetWebDir, mainRepoRoot) {
  const candidates = [
    path.join(targetWebDir, ".env"),
    mainRepoRoot ? path.join(mainRepoRoot, "web", ".env") : null,
    path.join(targetWebDir, ".env.example"),
  ].filter(Boolean);

  let devUrl = null;
  let testUrl = null;

  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    const raw = fs.readFileSync(envPath, "utf8");
    if (!devUrl) devUrl = readEnvKey(raw, "DATABASE_URL");
    if (!testUrl) testUrl = readEnvKey(raw, "TEST_DATABASE_URL");
    if (devUrl && testUrl) break;
  }

  return { devUrl, testUrl };
}

function buildBaseDbTargets(devUrl, testUrl) {
  const targets = [];
  const seen = new Set();

  if (devUrl && isLocalPostgresUrl(devUrl)) {
    const baseDev = stripPostgresOptions(devUrl);
    seen.add(baseDev);
    targets.push({
      label: new URL(baseDev).pathname.slice(1),
      url: baseDev,
    });
  }

  const rawTest =
    testUrl && isLocalPostgresUrl(testUrl)
      ? testUrl
      : devUrl && isLocalPostgresUrl(devUrl)
        ? devUrl
        : null;
  if (rawTest) {
    const baseTest = stripPostgresOptions(rawTest, TEST_DATABASE);
    if (!seen.has(baseTest)) {
      seen.add(baseTest);
      targets.push({ label: TEST_DATABASE, url: baseTest });
    }
  }

  return targets;
}

async function pruneOrphanedSchemas(
  targetWebDir,
  mainRepoRoot,
  { dryRun = false, quiet = false } = {},
) {
  const { devUrl, testUrl } = loadDatabaseUrls(targetWebDir, mainRepoRoot);
  const dbTargets = buildBaseDbTargets(devUrl, testUrl);
  if (dbTargets.length === 0) {
    if (!quiet) {
      console.log("Skipping schema prune: no local DATABASE_URL configured.");
    }
    return [];
  }

  // Only treat live (non-prunable, existing) git worktrees as active.
  // Also preserve any `wt_*` schema still referenced in a live worktree's `.env`
  // so `git worktree move` does not cause silent data loss.
  const activeWorktrees = listGitWorktrees(targetWebDir).filter(
    (wt) => !wt.prunable && fs.existsSync(wt.path),
  );
  const activeHashes = new Set();
  const activeSchemas = new Set();

  for (const wt of activeWorktrees) {
    const wtWebDir = path.join(wt.path, "web");
    const hash = computeWorkspaceHash(wtWebDir);
    activeHashes.add(hash);
    activeSchemas.add(getWorktreeSchemaName(hash));

    const envPath = path.join(wtWebDir, ".env");
    for (const key of ["DATABASE_URL", "TEST_DATABASE_URL"]) {
      const val = readEnvKeyFromFile(envPath, key);
      const schema = val ? extractSearchPathSchema(val) : null;
      if (isValidWorktreeSchema(schema)) {
        activeSchemas.add(schema);
        activeHashes.add(schema.slice(3));
      }
    }
  }

  const modulesWebDir = fs.existsSync(path.join(targetWebDir, "node_modules"))
    ? targetWebDir
    : mainRepoRoot && fs.existsSync(path.join(mainRepoRoot, "web", "node_modules"))
      ? path.join(mainRepoRoot, "web")
      : defaultWebDir;
  const postgres = await loadPostgres(modulesWebDir);

  const dropped = [];
  const liveStandaloneHashes = new Set();

  for (const target of dbTargets) {
    let sql;
    try {
      sql = postgres(target.url, { max: 1, onnotice: () => {} });
      const rows = await sql`
        select
          n.nspname as name,
          obj_description(n.oid, 'pg_namespace') as comment
        from pg_namespace n
        where n.nspname ~ '^wt_[0-9a-f]{10}$'
        order by n.nspname
      `;

      for (const row of rows) {
        if (activeSchemas.has(row.name)) continue;
        // Preserve standalone clones whose recorded directory still exists on disk
        if (
          row.comment &&
          path.isAbsolute(row.comment) &&
          fs.existsSync(row.comment)
        ) {
          liveStandaloneHashes.add(row.name.slice(3));
          continue;
        }

        if (dryRun) {
          console.log(
            `[dry-run] Would drop ${target.label}.${row.name} (${row.comment || "no path"})`,
          );
        } else {
          await sql.unsafe(`drop schema if exists "${row.name}" cascade`);
          dropped.push(`${target.label}.${row.name}`);
        }
      }
    } catch (err) {
      console.warn(
        `Warning: could not inspect ${target.label} for stale schemas: ${err instanceof Error ? err.message : err}`,
      );
    } finally {
      if (sql) await sql.end();
    }
  }

  // Clean up orphaned /tmp/wale/dev-<hash>.json files and /tmp/wale/<hash>/ dirs
  const tmpBase = getTmpBaseDir();
  if (!dryRun && fs.existsSync(tmpBase)) {
    for (const entry of fs.readdirSync(tmpBase)) {
      const stateMatch = entry.match(/^dev-([0-9a-f]{10})\.json$/);
      if (stateMatch) {
        const statePath = path.join(tmpBase, entry);
        try {
          const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
          const cwdExists = state.cwd && fs.existsSync(state.cwd);
          let alive = false;
          if (Number.isInteger(state.pid) && state.pid > 0) {
            try {
              process.kill(state.pid, 0);
              alive = true;
            } catch {
              alive = false;
            }
          }
          if (!cwdExists && !alive) {
            fs.rmSync(statePath, { force: true });
          }
        } catch {
          // Ignore unreadable state files
        }
        continue;
      }

      if (/^[0-9a-f]{10}$/.test(entry)) {
        const hash = entry;
        if (activeHashes.has(hash) || liveStandaloneHashes.has(hash)) continue;
        const dirPath = path.join(tmpBase, entry);
        try {
          if (fs.statSync(dirPath).isDirectory()) {
            fs.rmSync(dirPath, { recursive: true, force: true });
          }
        } catch {
          // Ignore cleanup errors
        }
      }
    }
  }

  if (dropped.length > 0) {
    console.log(`Pruned orphaned worktree schemas: ${dropped.join(", ")}`);
  } else if (!quiet && !dryRun) {
    console.log("No orphaned worktree schemas found.");
  }

  return dropped;
}

async function cmdInit(args) {
  let force = false;
  let noPrune = false;
  let fromRepo = null;
  let targetWebOverride = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--force") {
      force = true;
    } else if (arg === "--no-prune") {
      noPrune = true;
    } else if (arg === "--from") {
      fromRepo = args[++i];
    } else if (arg.startsWith("--from=")) {
      fromRepo = arg.slice("--from=".length);
    } else if (arg === "--target-web") {
      targetWebOverride = args[++i];
    } else if (arg.startsWith("--target-web=")) {
      targetWebOverride = arg.slice("--target-web=".length);
    } else {
      throw new Error(`Unknown option for init: ${arg}`);
    }
  }

  const targetWebDir = targetWebOverride
    ? getRealPath(path.resolve(callerCwd, targetWebOverride))
    : defaultWebDir;

  const info = getGitWorktreeInfo(targetWebDir);
  if (!info.isLinkedWorktree) {
    const allWorktrees = info.inGitRepo ? listGitWorktrees(targetWebDir) : [];
    const isMainOwningWorktrees =
      info.inGitRepo &&
      info.repoRoot === info.mainRepoRoot &&
      allWorktrees.length > 1;

    if (isMainOwningWorktrees) {
      throw new Error(
        "Refusing to isolate the main checkout while it owns linked git worktrees.\n" +
          "Keep the main checkout on the default `public` schema.",
      );
    }
    if (!force) {
      console.error(
        "This is the main checkout (not a linked git worktree).\n" +
          "The main checkout uses the default Postgres `public` schema.\n" +
          "Create a worktree with `make wt-new NAME=<slug>` or pass `FORCE=1` to isolate a standalone clone.",
      );
      process.exit(1);
    }
  }

  const sourceRepoRoot = fromRepo
    ? getRealPath(path.resolve(callerCwd, fromRepo))
    : info.isLinkedWorktree
      ? info.mainRepoRoot
      : null;
  const sourceWebDir = sourceRepoRoot ? path.join(sourceRepoRoot, "web") : null;

  const workspaceHash = computeWorkspaceHash(targetWebDir);
  const schemaName = getWorktreeSchemaName(workspaceHash);

  // 1. Dependencies (must happen before dynamically importing `postgres`)
  ensureNodeModules(targetWebDir, sourceWebDir);

  // 2. Prepare web/.env with isolated schema search_path
  const targetEnvPath = path.join(targetWebDir, ".env");
  let envContent;
  if (fs.existsSync(targetEnvPath)) {
    envContent = fs.readFileSync(targetEnvPath, "utf8");
  } else if (sourceWebDir && fs.existsSync(path.join(sourceWebDir, ".env"))) {
    envContent = fs.readFileSync(path.join(sourceWebDir, ".env"), "utf8");
    console.log(`Copied base web/.env from ${path.join(sourceWebDir, ".env")}`);
  } else {
    envContent = fs.readFileSync(path.join(targetWebDir, ".env.example"), "utf8");
    console.log("Initialized web/.env from web/.env.example");
  }

  const existingDbUrl = readEnvKey(envContent, "DATABASE_URL");
  if (!existingDbUrl) {
    throw new Error(
      "DATABASE_URL is missing from web/.env. Set a local Postgres DATABASE_URL in the main checkout's web/.env first.",
    );
  }
  if (!isLocalPostgresUrl(existingDbUrl)) {
    throw new Error(
      `Refusing to provision a worktree schema against non-local DATABASE_URL (${new URL(existingDbUrl).hostname}).`,
    );
  }

  const existingTestUrl = readEnvKey(envContent, "TEST_DATABASE_URL");
  const baseDevUrl = stripPostgresOptions(existingDbUrl);
  const baseTestUrl = stripPostgresOptions(
    existingTestUrl && isLocalPostgresUrl(existingTestUrl)
      ? existingTestUrl
      : existingDbUrl,
    TEST_DATABASE,
  );

  const isolatedDevUrl = withPostgresSchema(baseDevUrl, schemaName);
  const isolatedTestUrl = withPostgresSchema(
    baseTestUrl,
    schemaName,
    TEST_DATABASE,
  );

  envContent = upsertEnvKey(envContent, "DATABASE_URL", isolatedDevUrl);
  envContent = upsertEnvKey(envContent, "TEST_DATABASE_URL", isolatedTestUrl);
  envContent = commentOutLocalAppUrl(envContent);
  writeOwnerOnlyEnv(targetEnvPath, envContent);

  // 3. Create isolated schemas in local Postgres (wale + wale_test)
  const postgres = await loadPostgres(targetWebDir);
  await provisionSchema(postgres, baseDevUrl, schemaName, targetWebDir);
  await provisionSchema(postgres, baseTestUrl, schemaName, targetWebDir);

  // 4. Run migrations against both isolated schemas
  runMigrations(
    targetWebDir,
    isolatedDevUrl,
    `${new URL(baseDevUrl).pathname.slice(1)}.${schemaName}`,
  );
  runMigrations(targetWebDir, isolatedTestUrl, `${TEST_DATABASE}.${schemaName}`);

  // 5. Opportunistically prune orphaned schemas from removed worktrees
  if (!noPrune) {
    await pruneOrphanedSchemas(targetWebDir, sourceRepoRoot, { quiet: true });
  }

  const e2ePort = getCandidateE2ePort(targetWebDir, true);
  console.log("");
  console.log("Worktree ready:");
  console.log(`  Path:        ${info.repoRoot ?? path.dirname(targetWebDir)}`);
  console.log(`  Branch:      ${info.branch ?? "(detached HEAD)"}`);
  console.log(`  Schema:      ${schemaName} (in dev + ${TEST_DATABASE})`);
  console.log(`  E2E port:    ${e2ePort} (preferred; auto-probes if busy)`);
  console.log(`  Temp dir:    ${getTmpWorkspaceDir(workspaceHash)}`);
}

async function cmdReset() {
  const info = getGitWorktreeInfo(defaultWebDir);
  if (!info.isLinkedWorktree) {
    throw new Error(
      "`make wt-reset` can only be run inside a linked git worktree (it will never drop the main checkout's `public` schema).",
    );
  }

  const workspaceHash = computeWorkspaceHash(defaultWebDir);
  const schemaName = getWorktreeSchemaName(workspaceHash);
  const { devUrl, testUrl } = loadDatabaseUrls(defaultWebDir, info.mainRepoRoot);
  if (!devUrl || !isLocalPostgresUrl(devUrl)) {
    throw new Error(
      "Missing local DATABASE_URL in web/.env. Run `make wt-init` first.",
    );
  }

  const baseDevUrl = stripPostgresOptions(devUrl);
  const baseTestUrl = stripPostgresOptions(
    testUrl && isLocalPostgresUrl(testUrl) ? testUrl : devUrl,
    TEST_DATABASE,
  );
  const isolatedDevUrl = withPostgresSchema(baseDevUrl, schemaName);
  const isolatedTestUrl = withPostgresSchema(
    baseTestUrl,
    schemaName,
    TEST_DATABASE,
  );

  const postgres = await loadPostgres(defaultWebDir);
  await dropSchema(postgres, baseDevUrl, schemaName);
  await provisionSchema(postgres, baseDevUrl, schemaName, defaultWebDir);
  if (baseTestUrl !== baseDevUrl) {
    await dropSchema(postgres, baseTestUrl, schemaName);
    await provisionSchema(postgres, baseTestUrl, schemaName, defaultWebDir);
  }

  runMigrations(
    defaultWebDir,
    isolatedDevUrl,
    `${new URL(baseDevUrl).pathname.slice(1)}.${schemaName}`,
  );
  runMigrations(
    defaultWebDir,
    isolatedTestUrl,
    `${TEST_DATABASE}.${schemaName}`,
  );
  console.log(`Reset schema ${schemaName} cleanly in dev and ${TEST_DATABASE}.`);
}

async function cmdSetup() {
  const info = getGitWorktreeInfo(defaultWebDir);
  if (info.isLinkedWorktree) {
    console.log(
      "Linked git worktree detected — running worktree isolation setup...",
    );
    await cmdInit([]);
    return;
  }

  const envPath = path.join(defaultWebDir, ".env");
  if (!fs.existsSync(envPath)) {
    fs.copyFileSync(path.join(defaultWebDir, ".env.example"), envPath);
    console.log(
      "Created web/.env — add your OPENROUTER_API_KEY and DATABASE_URL.",
    );
  }
  execFileSync("npm", ["install"], { cwd: defaultWebDir, stdio: "inherit" });
  execFileSync("npm", ["run", "db:migrate"], {
    cwd: defaultWebDir,
    stdio: "inherit",
  });
}

function sanitizeWorktreeDirName(slug) {
  return slug.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
}

function branchExists(repoRoot, branchName) {
  const res = spawnSync(
    "git",
    ["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`],
    { cwd: repoRoot },
  );
  return res.status === 0;
}

async function cmdNew(args) {
  let slug = null;
  let parentDir = null;
  let baseRef = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--dir") {
      parentDir = args[++i];
    } else if (arg.startsWith("--dir=")) {
      parentDir = arg.slice("--dir=".length);
    } else if (arg === "--base") {
      baseRef = args[++i];
    } else if (arg.startsWith("--base=")) {
      baseRef = arg.slice("--base=".length);
    } else if (!arg.startsWith("-") && !slug) {
      slug = arg;
    } else {
      throw new Error(`Unexpected argument for new: ${arg}`);
    }
  }

  if (
    !slug ||
    !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(slug) ||
    slug.includes("..")
  ) {
    throw new Error(
      "Usage: make wt-new NAME=<branch-slug> [DIR=<parent-dir>] [BASE=<git-ref>]",
    );
  }

  const info = getGitWorktreeInfo(defaultWebDir);
  if (!info.inGitRepo || !info.mainRepoRoot) {
    throw new Error("Must be run inside a git repository.");
  }

  const repoName = path.basename(info.mainRepoRoot);
  const worktreesParent = parentDir
    ? path.resolve(callerCwd, parentDir)
    : path.join(path.dirname(info.mainRepoRoot), `${repoName}-worktrees`);
  const dirName = sanitizeWorktreeDirName(slug);
  const targetRepoDir = path.join(worktreesParent, dirName);

  if (fs.existsSync(targetRepoDir)) {
    throw new Error(
      `Target worktree directory already exists: ${targetRepoDir}`,
    );
  }

  const hasExistingBranch = branchExists(info.mainRepoRoot, slug);
  if (hasExistingBranch && baseRef) {
    throw new Error(
      `Branch "${slug}" already exists; cannot also specify BASE="${baseRef}". Omit BASE to check out the existing branch or pick a new NAME.`,
    );
  }

  fs.mkdirSync(worktreesParent, { recursive: true });

  const gitArgs = ["worktree", "add"];
  if (hasExistingBranch) {
    gitArgs.push(targetRepoDir, slug);
  } else {
    gitArgs.push("-b", slug, targetRepoDir);
    if (baseRef) gitArgs.push(baseRef);
  }

  execFileSync("git", gitArgs, { cwd: info.mainRepoRoot, stdio: "inherit" });

  const targetWebDir = path.join(targetRepoDir, "web");
  const targetScript = path.join(targetWebDir, "scripts", "worktree.mjs");
  const scriptToRun = fs.existsSync(targetScript)
    ? targetScript
    : path.join(defaultWebDir, "scripts", "worktree.mjs");

  // Pass --target-web explicitly so bootstrapping works even when BASE predates
  // web/scripts/worktree.mjs and falls back to the caller's script.
  execFileSync(
    process.execPath,
    [
      scriptToRun,
      "init",
      "--target-web",
      targetWebDir,
      "--from",
      info.mainRepoRoot,
    ],
    {
      cwd: targetWebDir,
      stdio: "inherit",
    },
  );

  console.log("");
  console.log("Next steps:");
  console.log(`  cd ${targetRepoDir}`);
  console.log("  make dev NO_OPEN=1");
  console.log("  make test");
}

function resolveWorktreeTarget(worktrees, target) {
  const candidatePath = path.resolve(callerCwd, target);
  const resolvedTarget = fs.existsSync(candidatePath)
    ? getRealPath(candidatePath)
    : null;

  if (resolvedTarget) {
    const exact = worktrees.find((wt) => wt.path === resolvedTarget);
    if (exact) return exact;
  }

  const sanitizedTarget = sanitizeWorktreeDirName(target);
  const matches = worktrees.filter(
    (wt) =>
      wt.branch === target ||
      path.basename(wt.path) === target ||
      path.basename(wt.path) === sanitizedTarget,
  );

  if (matches.length === 0) {
    throw new Error(`No git worktree matched "${target}".`);
  }
  if (matches.length > 1) {
    const list = matches
      .map((wt) => `  - ${wt.path} (branch: ${wt.branch ?? "detached"})`)
      .join("\n");
    throw new Error(
      `Ambiguous worktree target "${target}" matched multiple worktrees:\n${list}\nPass the full worktree path instead.`,
    );
  }
  return matches[0];
}

function isWorktreeDirty(worktreePath) {
  if (!fs.existsSync(worktreePath)) return false;
  try {
    const out = execFileSync("git", ["status", "--porcelain"], {
      cwd: worktreePath,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out.length > 0;
  } catch {
    return false;
  }
}

async function cmdRm(args) {
  let target = null;
  let force = false;

  for (const arg of args) {
    if (arg === "--force" || arg === "-f") {
      force = true;
    } else if (!arg.startsWith("-") && !target) {
      target = arg;
    } else {
      throw new Error(`Unexpected argument for rm: ${arg}`);
    }
  }

  if (!target) {
    throw new Error("Usage: make wt-rm NAME=<slug-or-path> [FORCE=1]");
  }

  const info = getGitWorktreeInfo(defaultWebDir);
  if (!info.inGitRepo || !info.mainRepoRoot) {
    throw new Error("Must be run inside a git repository.");
  }

  const worktrees = listGitWorktrees(info.mainRepoRoot);
  const match = resolveWorktreeTarget(worktrees, target);

  if (match.path === info.mainRepoRoot) {
    throw new Error("Refusing to remove the main checkout.");
  }

  // Refuse before killing the dev server if git would reject a dirty tree
  if (!force && isWorktreeDirty(match.path)) {
    throw new Error(
      `Worktree "${match.path}" contains modified or untracked files. Commit/stash them or re-run with FORCE=1.`,
    );
  }

  const targetWebDir = path.join(match.path, "web");
  const workspaceHash = computeWorkspaceHash(targetWebDir);
  const schemaName = getWorktreeSchemaName(workspaceHash);

  // Capture DB targets AND load the postgres driver BEFORE `git worktree remove`
  // deletes targetWebDir (important when wt-rm is run from inside the worktree
  // being removed). Actual schema drops still wait until git removal succeeds.
  const { devUrl, testUrl } = loadDatabaseUrls(targetWebDir, info.mainRepoRoot);
  const dbTargets = buildBaseDbTargets(devUrl, testUrl);
  const mainWebDir = path.join(info.mainRepoRoot, "web");
  const postgresRootDir = fs.existsSync(path.join(mainWebDir, "node_modules"))
    ? mainWebDir
    : fs.existsSync(path.join(defaultWebDir, "node_modules"))
      ? defaultWebDir
      : null;
  const postgres =
    dbTargets.length > 0 && postgresRootDir
      ? await loadPostgres(postgresRootDir)
      : null;

  // Stop any tracked dev server in that worktree
  const stopScript = path.join(targetWebDir, "scripts", "stop.mjs");
  if (fs.existsSync(stopScript)) {
    spawnSync(process.execPath, [stopScript], {
      cwd: targetWebDir,
      stdio: "inherit",
    });
  }

  // Remove the git worktree first so uncommitted changes abort safely
  const gitArgs = ["worktree", "remove"];
  if (force) gitArgs.push("--force");
  gitArgs.push(match.path);
  execFileSync("git", gitArgs, { cwd: info.mainRepoRoot, stdio: "inherit" });

  // Drop ONLY the path-derived schema owned by this worktree (never drop a
  // different schema that might have been copied into `.env` from another wt).
  if (postgres && dbTargets.length > 0) {
    try {
      for (const dbTarget of dbTargets) {
        await dropSchema(postgres, dbTarget.url, schemaName);
      }
      console.log(
        `Dropped Postgres schema ${schemaName} (${dbTargets.map((t) => t.label).join(" + ")}).`,
      );
    } catch (err) {
      console.warn(
        `Warning: could not drop Postgres schema ${schemaName}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  // Clean up /tmp/wale files for this worktree
  fs.rmSync(getTmpWorkspaceDir(workspaceHash), { recursive: true, force: true });
  fs.rmSync(getDevStateFile(workspaceHash), { force: true });

  console.log(`Removed worktree ${match.path}.`);
}

function cmdMigration(args) {
  const rawName = args.join("_").trim();
  const slug = rawName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

  if (!slug) {
    throw new Error("Usage: make migration NAME=<short_description>");
  }

  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = [
    now.getUTCFullYear(),
    pad(now.getUTCMonth() + 1),
    pad(now.getUTCDate()),
    pad(now.getUTCHours()),
    pad(now.getUTCMinutes()),
    pad(now.getUTCSeconds()),
  ].join("");

  const migrationsDir = path.join(defaultWebDir, "db", "migrations");
  const filename = `${stamp}_${slug}.sql`;
  const filePath = path.join(migrationsDir, filename);

  if (fs.existsSync(filePath)) {
    throw new Error(`Migration file already exists: ${filePath}`);
  }

  fs.writeFileSync(
    filePath,
    `-- ${rawName}\n-- Runs inside a transaction via web/db/migrate.mjs.\n\n`,
  );
  console.log(`Created ${path.relative(path.dirname(defaultWebDir), filePath)}`);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);

  switch (command) {
    case "init":
      await cmdInit(args);
      break;
    case "setup":
      await cmdSetup();
      break;
    case "reset":
      await cmdReset();
      break;
    case "new":
      await cmdNew(args);
      break;
    case "rm":
      await cmdRm(args);
      break;
    case "prune": {
      const dryRun = args.includes("--dry-run");
      const info = getGitWorktreeInfo(defaultWebDir);
      await pruneOrphanedSchemas(defaultWebDir, info.mainRepoRoot, { dryRun });
      break;
    }
    case "migration":
      cmdMigration(args);
      break;
    default:
      console.error(
        "Usage: node scripts/worktree.mjs <init|setup|reset|new|rm|prune|migration> [args...]",
      );
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
