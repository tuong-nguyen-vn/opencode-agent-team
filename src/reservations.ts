import { join } from "node:path";
import { readdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { FileReservation, ReservationStore, ReserveConflict, ReserveResult, FileCheckResult } from "./types";
import { TEAM_ROOT, teamDir, exists, readJson, writeJsonAtomic } from "./utils";

const DEFAULT_TTL_SECONDS = 1800; // 30 minutes
const MAX_TTL_SECONDS = 14400; // 4 hours

function reservationStorePath(base: string, teamName: string): string {
  return join(teamDir(base, teamName), "reservations.json");
}

function emptyStore(): ReservationStore {
  return { version: 1, updatedAt: new Date().toISOString(), reservations: [] };
}

async function loadStore(base: string, teamName: string): Promise<ReservationStore> {
  const path = reservationStorePath(base, teamName);
  if (!(await exists(path))) return emptyStore();
  try {
    return await readJson<ReservationStore>(path);
  } catch {
    return emptyStore();
  }
}

async function saveStore(base: string, teamName: string, store: ReservationStore): Promise<void> {
  store.updatedAt = new Date().toISOString();
  await writeJsonAtomic(reservationStorePath(base, teamName), store);
}

// ─── Path helpers ────────────────────────────────────────────────────

export function normalizeRepoPath(input: string): string {
  let p = input.replace(/\\/g, "/");
  if (p.startsWith("./")) p = p.slice(2);
  if (p.startsWith("/")) throw new Error(`Absolute paths not allowed: ${input}`);
  if (p.includes("..")) throw new Error(`Path traversal not allowed: ${input}`);
  return p;
}

/**
 * Only accept `dir/**` globs. Returns the prefix (dir part).
 */
export function globToPrefix(glob: string): string {
  const normalized = glob.replace(/\\/g, "/");
  if (!normalized.endsWith("/**")) {
    throw new Error(`Only dir/** globs are supported, got: "${glob}"`);
  }
  const prefix = normalized.slice(0, -3); // strip /**
  if (!prefix || prefix.includes("*")) {
    throw new Error(`Invalid glob pattern: "${glob}"`);
  }
  return normalizeRepoPath(prefix);
}

export function isPathInsidePrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(prefix + "/");
}

// ─── Prune expired ──────────────────────────────────────────────────

export function pruneExpired(store: ReservationStore, now = Date.now()): boolean {
  const before = store.reservations.length;
  store.reservations = store.reservations.filter(
    (r) => new Date(r.expiresAt).getTime() > now,
  );
  return store.reservations.length !== before;
}

// ─── Conflict detection ─────────────────────────────────────────────

export function findConflicts(
  req: { files: string[]; prefixes: string[]; agentId: string },
  active: FileReservation[],
): ReserveConflict[] {
  const conflicts: ReserveConflict[] = [];

  for (const r of active) {
    if (r.agentId === req.agentId) continue;

    // Check new exact files against existing
    for (const f of req.files) {
      if (r.files.includes(f)) {
        conflicts.push({
          reservationId: r.id,
          agentId: r.agentId,
          taskId: r.taskId,
          reason: r.reason,
          matchedFile: f,
          expiresAt: r.expiresAt,
        });
      }
      for (const p of r.prefixes) {
        if (isPathInsidePrefix(f, p)) {
          conflicts.push({
            reservationId: r.id,
            agentId: r.agentId,
            taskId: r.taskId,
            reason: r.reason,
            matchedPrefix: p,
            expiresAt: r.expiresAt,
          });
        }
      }
    }

    // Check new prefixes against existing
    for (const newP of req.prefixes) {
      for (const existFile of r.files) {
        if (isPathInsidePrefix(existFile, newP)) {
          conflicts.push({
            reservationId: r.id,
            agentId: r.agentId,
            taskId: r.taskId,
            reason: r.reason,
            matchedFile: existFile,
            expiresAt: r.expiresAt,
          });
        }
      }
      for (const existP of r.prefixes) {
        // Overlap: ancestor, descendant, or same
        if (isPathInsidePrefix(newP, existP) || isPathInsidePrefix(existP, newP)) {
          conflicts.push({
            reservationId: r.id,
            agentId: r.agentId,
            taskId: r.taskId,
            reason: r.reason,
            matchedPrefix: existP,
            expiresAt: r.expiresAt,
          });
        }
      }
    }
  }

  return conflicts;
}

// ─── Public API (called inside withTeamLock) ────────────────────────

export async function reserveFiles(
  base: string,
  teamName: string,
  opts: {
    agentId: string;
    taskId?: string;
    reason?: string;
    files?: string[];
    globs?: string[];
    ttlSeconds?: number;
  },
): Promise<ReserveResult> {
  const normalizedFiles = (opts.files || []).map(normalizeRepoPath);
  const prefixes = (opts.globs || []).map(globToPrefix);

  if (normalizedFiles.length === 0 && prefixes.length === 0) {
    return { ok: true };
  }

  const ttl = Math.min(opts.ttlSeconds || DEFAULT_TTL_SECONDS, MAX_TTL_SECONDS);
  const store = await loadStore(base, teamName);
  pruneExpired(store);

  const conflicts = findConflicts(
    { files: normalizedFiles, prefixes, agentId: opts.agentId },
    store.reservations,
  );

  if (conflicts.length > 0) {
    return { ok: false, conflicts };
  }

  // Upsert by (agentId, taskId)
  const existingIdx = opts.taskId
    ? store.reservations.findIndex(
        (r) => r.agentId === opts.agentId && r.taskId === opts.taskId,
      )
    : -1;

  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttl * 1000).toISOString();

  if (existingIdx >= 0) {
    const existing = store.reservations[existingIdx];
    // Merge files/prefixes and refresh TTL
    for (const f of normalizedFiles) {
      if (!existing.files.includes(f)) existing.files.push(f);
    }
    for (const p of prefixes) {
      if (!existing.prefixes.includes(p)) existing.prefixes.push(p);
    }
    existing.expiresAt = expiresAt;
    await saveStore(base, teamName, store);
    return { ok: true, reservationId: existing.id, expiresAt };
  }

  const reservation: FileReservation = {
    id: `resv_${randomUUID().slice(0, 8)}`,
    agentId: opts.agentId,
    ...(opts.taskId && { taskId: opts.taskId }),
    ...(opts.reason && { reason: opts.reason }),
    files: normalizedFiles,
    prefixes,
    createdAt: now.toISOString(),
    expiresAt,
  };

  store.reservations.push(reservation);
  await saveStore(base, teamName, store);
  return { ok: true, reservationId: reservation.id, expiresAt };
}

export async function releaseByTask(
  base: string,
  teamName: string,
  agentId: string,
  taskId: string,
): Promise<string[]> {
  const store = await loadStore(base, teamName);
  const released: string[] = [];
  store.reservations = store.reservations.filter((r) => {
    if (r.agentId === agentId && r.taskId === taskId) {
      released.push(r.id);
      return false;
    }
    return true;
  });
  if (released.length > 0) {
    await saveStore(base, teamName, store);
  }
  return released;
}

export async function releaseByAgent(
  base: string,
  teamName: string,
  agentId: string,
): Promise<string[]> {
  const store = await loadStore(base, teamName);
  const released: string[] = [];
  store.reservations = store.reservations.filter((r) => {
    if (r.agentId === agentId) {
      released.push(r.id);
      return false;
    }
    return true;
  });
  if (released.length > 0) {
    await saveStore(base, teamName, store);
  }
  return released;
}

export async function releaseById(
  base: string,
  teamName: string,
  agentId: string,
  reservationId: string,
): Promise<boolean> {
  const store = await loadStore(base, teamName);
  const idx = store.reservations.findIndex(
    (r) => r.id === reservationId && r.agentId === agentId,
  );
  if (idx < 0) return false;
  store.reservations.splice(idx, 1);
  await saveStore(base, teamName, store);
  return true;
}

export async function checkFile(
  base: string,
  teamName: string,
  path: string,
  agentId?: string,
): Promise<FileCheckResult> {
  const normalized = normalizeRepoPath(path);
  const store = await loadStore(base, teamName);
  pruneExpired(store);

  const holders: FileCheckResult["holders"] = [];

  for (const r of store.reservations) {
    // Check exact file match
    if (r.files.includes(normalized)) {
      holders.push({
        reservationId: r.id,
        agentId: r.agentId,
        taskId: r.taskId,
        reason: r.reason,
        expiresAt: r.expiresAt,
        matchedBy: "file",
        value: normalized,
      });
      continue;
    }
    // Check prefix match
    for (const p of r.prefixes) {
      if (isPathInsidePrefix(normalized, p)) {
        holders.push({
          reservationId: r.id,
          agentId: r.agentId,
          taskId: r.taskId,
          reason: r.reason,
          expiresAt: r.expiresAt,
          matchedBy: "prefix",
          value: p,
        });
        break;
      }
    }
  }

  const reserved = holders.length > 0;
  const canEdit = !reserved || (!!agentId && holders.every((h) => h.agentId === agentId));

  return { reserved, canEdit, holders };
}

/**
 * Check a file across ALL active teams. Used by tool.execute.before hook
 * to auto-block edits on reserved files without knowing which team.
 * Returns the first blocking holder found, or null if file is free.
 */
export async function checkFileAcrossTeams(
  base: string,
  filePath: string,
  sessionId?: string,
): Promise<{ teamName: string; holder: FileCheckResult["holders"][0] } | null> {
  const root = join(base, TEAM_ROOT);
  if (!(await exists(root))) return null;

  let normalized: string;
  try {
    normalized = normalizeRepoPath(filePath);
  } catch {
    return null;
  }

  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return null;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const storePath = reservationStorePath(base, entry.name);
    if (!(await exists(storePath))) continue;

    let store: ReservationStore;
    try {
      store = await readJson<ReservationStore>(storePath);
    } catch {
      continue;
    }
    pruneExpired(store);

    for (const r of store.reservations) {
      if (r.files.includes(normalized)) {
        return {
          teamName: entry.name,
          holder: {
            reservationId: r.id,
            agentId: r.agentId,
            taskId: r.taskId,
            reason: r.reason,
            expiresAt: r.expiresAt,
            matchedBy: "file",
            value: normalized,
          },
        };
      }
      for (const p of r.prefixes) {
        if (isPathInsidePrefix(normalized, p)) {
          return {
            teamName: entry.name,
            holder: {
              reservationId: r.id,
              agentId: r.agentId,
              taskId: r.taskId,
              reason: r.reason,
              expiresAt: r.expiresAt,
              matchedBy: "prefix",
              value: p,
            },
          };
        }
      }
    }
  }

  return null;
}
