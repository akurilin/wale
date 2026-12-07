import path from "node:path";
import {
  computeWorkspaceHash,
  extractSearchPathSchema as extractSearchPathSchemaFromString,
  findAvailableE2ePortSync,
  getCandidateE2ePort,
  getGitWorktreeInfo,
  getRealPath,
  getTmpWorkspaceDir,
  getWorktreeSchemaName,
  isTruthyEnv,
} from "../../scripts/workspace.mjs";

export { isTruthyEnv };

export interface E2eWorkspaceInfo {
  webDir: string;
  workspaceRoot: string;
  workspaceHash: string;
  isLinkedWorktree: boolean;
  worktreeSchema: string;
  branch: string;
}

function detectWorkspaceInfo(): E2eWorkspaceInfo {
  const webDir = getRealPath(path.resolve(__dirname, "..", ".."));
  const workspaceRoot = getRealPath(path.resolve(webDir, ".."));
  const workspaceHash = computeWorkspaceHash(webDir);
  const gitInfo = getGitWorktreeInfo(webDir);

  return {
    webDir,
    workspaceRoot,
    workspaceHash,
    isLinkedWorktree: gitInfo.isLinkedWorktree,
    worktreeSchema: getWorktreeSchemaName(workspaceHash),
    branch: gitInfo.branch ?? "detached-head",
  };
}

export const E2E_WORKSPACE = detectWorkspaceInfo();
export const IS_CI = isTruthyEnv(process.env.CI);

function resolveE2ePort(): number {
  const explicit = process.env.E2E_PORT?.trim();
  if (explicit && /^\d+$/.test(explicit)) {
    return Number(explicit);
  }

  const candidate = getCandidateE2ePort(
    E2E_WORKSPACE.webDir,
    E2E_WORKSPACE.isLinkedWorktree,
  );

  // In the parent Playwright runner process (before workers spawn), probe for
  // an actually available, browser-safe port starting from the hash candidate
  // and propagate it via process.env.E2E_PORT so globalSetup, webServer, and
  // every worker agree on the exact same port.
  const isWorker = process.env.TEST_WORKER_INDEX !== undefined;
  const chosen =
    !isWorker && !IS_CI ? findAvailableE2ePortSync(candidate) : candidate;
  process.env.E2E_PORT = String(chosen);
  return chosen;
}

export function extractSearchPathSchema(url: URL): string | null {
  return extractSearchPathSchemaFromString(url.href);
}

export const E2E_PORT = resolveE2ePort();
export const E2E_APP_URL = `http://localhost:${E2E_PORT}`;
export const E2E_TMP_DIR = getTmpWorkspaceDir(E2E_WORKSPACE.workspaceHash);
export const E2E_STORAGE_STATE_PATH = path.join(
  E2E_TMP_DIR,
  "playwright-auth-state.json",
);
export const E2E_OUTPUT_ROOT = IS_CI ? E2E_WORKSPACE.webDir : E2E_TMP_DIR;
