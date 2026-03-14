import { readdir, mkdir, rename, unlink, stat } from "node:fs/promises";
import { join } from "node:path";

export const TEAM_ROOT = ".team";
const SAFE_NAME = /^[a-z0-9-]+$/;

const LOCK_TIMEOUT_MS = 10_000;
const LOCK_RETRY_MS = 50;
const LOCK_MAX_RETRIES = 100;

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
  const tmp = path + ".tmp";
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

export async function withLock<T>(lockPath: string, fn: () => Promise<T>): Promise<T> {
  let acquired = false;
  for (let i = 0; i < LOCK_MAX_RETRIES; i++) {
    if (await exists(lockPath)) {
      const content = await Bun.file(lockPath).text().catch(() => "0");
      const lockTime = parseInt(content, 10) || 0;
      if (Date.now() - lockTime > LOCK_TIMEOUT_MS) {
        await Bun.write(lockPath, Date.now().toString());
        acquired = true;
        break;
      }
      await Bun.sleep(LOCK_RETRY_MS);
    } else {
      await Bun.write(lockPath, Date.now().toString());
      acquired = true;
      break;
    }
  }

  if (!acquired) {
    throw new Error(`Failed to acquire lock: ${lockPath} (timed out after ${LOCK_MAX_RETRIES * LOCK_RETRY_MS}ms)`);
  }

  try {
    return await fn();
  } finally {
    await unlink(lockPath).catch(() => {});
  }
}
