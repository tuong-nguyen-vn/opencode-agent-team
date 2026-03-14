import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { TeamConfig } from "./types";
import { TEAM_ROOT, exists, readJson } from "./utils";
import { loadAllTasks } from "./tasks";

export async function getActiveTeamsSummary(base: string): Promise<string | null> {
  const root = join(base, TEAM_ROOT);
  if (!(await exists(root))) return null;

  const entries = await readdir(root, { withFileTypes: true });
  const summaries: string[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const configPath = join(root, entry.name, "config.json");
    if (!(await exists(configPath))) continue;

    try {
      const config = await readJson<TeamConfig>(configPath);
      const tasks = await loadAllTasks(base, entry.name);

      const pending = tasks.filter((t) => t.status === "pending").length;
      const inProgress = tasks.filter((t) => t.status === "in_progress").length;
      const completed = tasks.filter((t) => t.status === "completed").length;
      const members = config.members.filter((m) => m.isActive).length;

      if (pending > 0 || inProgress > 0) {
        summaries.push(
          `- Team "${config.name}" (${config.description}): ${members} active members, ${inProgress} in_progress, ${pending} pending, ${completed} completed`,
        );
      }
    } catch {
      // Skip teams with corrupted/deleted data
    }
  }

  return summaries.length > 0 ? summaries.join("\n") : null;
}
