export const DEFAULT_E2E_PORT: number;
export const WORKTREE_E2E_PORT_START: number;
export const WORKTREE_E2E_PORT_SPAN: number;
export const WORKTREE_SCHEMA_RE: RegExp;
export const LOCAL_POSTGRES_HOSTS: Set<string>;
export const BROWSER_RESERVED_PORTS: Set<number>;

export interface GitWorktreeInfo {
  inGitRepo: boolean;
  repoRoot: string | null;
  gitDir: string | null;
  gitCommonDir: string | null;
  mainRepoRoot: string | null;
  isLinkedWorktree: boolean;
  branch: string | null;
}

export interface GitWorktreeEntry {
  path: string;
  branch: string | null;
  bare: boolean;
  prunable: boolean;
}

export function getRealPath(targetPath: string): string;
export function getWebDir(fromDir: string): string;
export function computeWorkspaceHash(webDir: string): string;
export function getWorktreeSchemaName(workspaceHash: string): string;
export function isValidWorktreeSchema(name: string | null | undefined): boolean;
export function getTmpBaseDir(): string;
export function getTmpWorkspaceDir(workspaceHash: string): string;
export function getDevStateFile(workspaceHash: string): string;
export function isTruthyEnv(value: string | undefined): boolean;
export function isFalsyEnv(value: string | undefined): boolean;
export function getGitWorktreeInfo(cwd: string): GitWorktreeInfo;
export function listGitWorktrees(cwd: string): GitWorktreeEntry[];
export function getCandidateE2ePort(
  webDir: string,
  isLinkedWorktree: boolean,
): number;
export function findAvailableE2ePortSync(
  preferredPort: number,
  maxAttempts?: number,
): number;
export function isLocalPostgresUrl(urlString: string): boolean;
export function extractSearchPathSchema(urlString: string): string | null;
export function withPostgresSchema(
  urlString: string,
  schemaName: string,
  databaseName?: string | null,
): string;
export function stripPostgresOptions(
  urlString: string,
  databaseName?: string | null,
): string;
export function unquoteEnvValue(raw: string): string;
export function readEnvKeyFromFile(
  filePath: string,
  key: string,
): string | null;
export function resolveEffectiveDevEnvKey(
  webDir: string,
  key: string,
): { value: string | null; source: string | null };
