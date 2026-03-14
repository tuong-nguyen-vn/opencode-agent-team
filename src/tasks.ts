import { join } from "node:path";
import type { Task } from "./types";
import { exists, readJson, writeJsonAtomic, listJsonFiles, teamDir } from "./utils";

export function taskFilePath(base: string, teamName: string, taskId: string): string {
  return join(teamDir(base, teamName), "tasks", `${taskId}.json`);
}

export async function nextTaskId(tasksDir: string): Promise<string> {
  const counterPath = join(tasksDir, ".counter");
  let counter = 0;
  if (await exists(counterPath)) {
    const content = await Bun.file(counterPath).text();
    counter = parseInt(content, 10) || 0;
  }
  counter++;
  await Bun.write(counterPath, counter.toString());
  return counter.toString();
}

export async function loadAllTasks(base: string, teamName: string): Promise<Task[]> {
  const dir = join(teamDir(base, teamName), "tasks");
  const files = await listJsonFiles(dir);
  const tasks: Task[] = [];
  for (const f of files) {
    tasks.push(await readJson<Task>(f));
  }
  return tasks;
}

export function hasCycle(taskId: string, blockedBy: string[], allTasks: Map<string, Task>): boolean {
  const visited = new Set<string>();
  const queue = [...blockedBy];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current === taskId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    const task = allTasks.get(current);
    if (task) queue.push(...task.blockedBy);
  }
  return false;
}

export async function unblockDependents(
  base: string,
  teamName: string,
  completedTaskId: string,
): Promise<string[]> {
  const unblocked: string[] = [];
  const allTasks = await loadAllTasks(base, teamName);

  for (const t of allTasks) {
    if (t.id === completedTaskId) continue;
    if (!t.blockedBy.includes(completedTaskId)) continue;

    t.blockedBy = t.blockedBy.filter((bid) => bid !== completedTaskId);
    if (t.blockedBy.length === 0 && t.status === "pending") {
      unblocked.push(t.id);
    }
    await writeJsonAtomic(taskFilePath(base, teamName, t.id), t);
  }

  return unblocked;
}
