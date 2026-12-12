/**
 * The repo's `.env` for the server and its doctor (T-228). On the Mac mini the
 * server runs under launchd, which has no shell profile, so `apps/server`
 * reads `<repo>/.env` itself at startup.
 *
 * - Node's built-in `process.loadEnvFile` (no dependency). It never overrides
 *   a variable the shell already set, so `TRAV_OFFLINE=1 pnpm server` still
 *   wins over the file.
 * - Values are never logged or returned: the caller learns only whether a file
 *   was loaded.
 * - `--demo` never reads `.env` (the demo stays the fake relay and the offline
 *   model, exactly as before), and tests pass a temp path, never the real file.
 * - Relative `TRAV_SERVER_DB` / `TRAV_SERVER_GROUPS` are read from the repo
 *   root, whatever directory the process started in (`pnpm server` runs in
 *   `apps/server`, `scripts/trav-start.sh` in the repo root).
 */
import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { ServerConfig } from './config.js';

export type EnvFileStatus = 'loaded' | 'absent' | 'skipped';

/** `<repo>/.env`. */
export function repoEnvPath(repoRoot: string): string {
  return join(repoRoot, '.env');
}

/** True when argv asks for the dev demo (`--demo` or `--demo=…`). */
export function argvWantsDemo(argv: readonly string[]): boolean {
  return argv.some((a) => a === '--demo' || a.startsWith('--demo='));
}

export interface LoadEnvOptions {
  /** The file to read (the real `<repo>/.env` only from `main.ts` / the doctor). */
  readonly path: string;
  readonly argv?: readonly string[];
  /** Test seam. Default `process.loadEnvFile`. */
  readonly load?: (path: string) => void;
}

/**
 * Loads `path` into `process.env` without overriding what is already set.
 * Absent file: nothing happens. Unreadable file: throws a message that names
 * no path and no value.
 */
export function loadServerEnv(options: LoadEnvOptions): EnvFileStatus {
  if (argvWantsDemo(options.argv ?? [])) return 'skipped';
  if (!existsSync(options.path)) return 'absent';
  const load = options.load ?? ((p: string) => process.loadEnvFile(p));
  try {
    load(options.path);
  } catch {
    throw new Error('the .env file could not be read');
  }
  return 'loaded';
}

/** A relative path from the env, read from the repo root. */
export function fromRepoRoot(repoRoot: string, path: string): string {
  return isAbsolute(path) ? path : resolve(repoRoot, path);
}

/** The config with its file paths anchored at the repo root. */
export function anchorConfigPaths(config: ServerConfig, repoRoot: string): ServerConfig {
  return {
    ...config,
    sqlitePath:
      config.sqlitePath === undefined ? undefined : fromRepoRoot(repoRoot, config.sqlitePath),
    groupsFile:
      config.groupsFile === undefined ? undefined : fromRepoRoot(repoRoot, config.groupsFile),
  };
}
