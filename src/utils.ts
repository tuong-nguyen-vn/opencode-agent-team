import { readdir, mkdir, rename, unlink, rm, stat } from "node:fs/promises";
import { join } from "node:path";

export const TEAM_ROOT = ".team";
const SAFE_NAME = /^[a-z0-9-]+$/;

const LOCK_STALE_MS = 30_000;
const LOCK_RETRY_MIN_MS = 25;
const LOCK_RETRY_MAX_MS = 100;
const LOCK_ACQUIRE_TIMEOUT_MS = 10_000;

export function validateName(name: string, label: string): void {
  if (!SAFE_NAME.test(name)) {
    throw new Error(`Invalid ${label}: "${name}" (must be lowercase alphanumeric + hyphens)`);
  }
}

export function teamDir(base: string, teamName: string): string {
  validateName(teamName, "teamName");
  return join(base, TEAM_ROOT, teamName);
}

export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function writeJsonAtomic(path: string, data: unknown): Promise<void> {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  await Bun.write(tmp, JSON.stringify(data, null, 2));
  await rename(tmp, path);
}

export async function readJson<T>(path: string): Promise<T> {
  const file = Bun.file(path);
  if (!(await file.exists())) {
    throw new Error(`File not found: ${path}`);
  }
  return file.json() as Promise<T>;
}

export async function listJsonFiles(dir: string): Promise<string[]> {
  if (!(await exists(dir))) return [];
  const entries = await readdir(dir);
  return entries
    .filter((e) => e.endsWith(".json"))
    .map((e) => join(dir, e));
}

export async function ensureDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

function jitter(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

async function isLockStale(lockDir: string, staleMs: number): Promise<boolean> {
  try {
    const s = await stat(lockDir);
    return Date.now() - s.mtimeMs > staleMs;
  } catch {
    return true;
  }
}

/**
 * Atomic mkdir-based lock. Uses mkdir() which is atomic on POSIX.
 * One lock per team at `.team/.locks/<teamName>.lock/`.
 */
export async function withTeamLock<T>(
  base: string,
  teamName: string,
  fn: () => Promise<T>,
): Promise<T> {
  const locksRoot = join(base, TEAM_ROOT, ".locks");
  const lockDir = join(locksRoot, `${teamName}.lock`);

  await mkdir(locksRoot, { recursive: true });

  const startedAt = Date.now();

  while (true) {
    try {
      await mkdir(lockDir);

      try {
        return await fn();
      } finally {
        await rm(lockDir, { recursive: true, force: true }).catch(() => {});
      }
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;

      if (await isLockStale(lockDir, LOCK_STALE_MS)) {
        await rm(lockDir, { recursive: true, force: true }).catch(() => {});
        continue;
      }

      if (Date.now() - startedAt > LOCK_ACQUIRE_TIMEOUT_MS) {
        throw new Error(`Timed out acquiring team lock for "${teamName}"`);
      }

      await Bun.sleep(jitter(LOCK_RETRY_MIN_MS, LOCK_RETRY_MAX_MS));
    }
  }
}
