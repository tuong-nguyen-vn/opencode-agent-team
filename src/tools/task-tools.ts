import { join } from "node:path";
import { unlink } from "node:fs/promises";
import { tool } from "@opencode-ai/plugin";
import type { Task, TaskStatus } from "../types";
import { teamDir, exists, readJson, writeJsonAtomic, ensureDir, withTeamLock } from "../utils";
import { taskFilePath, nextTaskId, loadAllTasks, hasCycle, hasCycleViaBlocks, unblockDependents } from "../tasks";
import { reserveFiles, releaseByTask } from "../reservations";

function parseStringArray(raw: string, label: string): string[] | string {
  if (!raw.trimStart().startsWith("[")) {
    return raw.split(",").map((s) => s.trim()).filter(Boolean);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return `Error: Invalid ${label} — use comma-separated IDs (e.g. "1,2") or JSON array (e.g. ["1","2"])`;
  }
  if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === "string" || typeof v === "number")) {
    return `Error: ${label} must be comma-separated IDs (e.g. "1,2") or a JSON array (e.g. ["1","2"])`;
  }
  return parsed.map((v) => String(v));
}

export function createTaskTools(directory: string) {
  return {
    task_create: tool({
      description:
        "Create a task with auto-increment integer ID. Supports optional dependencies (addBlocks/addBlockedBy) at creation. If blockedBy tasks are not completed, status stays pending. Returns created task.",
      args: {
        teamName: tool.schema.string().describe("Team name"),
        subject: tool.schema.string().describe("Task subject, <60 chars, imperative"),
        description: tool.schema.string().describe("Task description"),
        activeForm: tool.schema.string().optional().describe("Spinner text when in_progress"),
        addBlocks: tool.schema
          .string()
          .optional()
          .describe('JSON array of task IDs this task blocks, e.g. ["3","4"]'),
        addBlockedBy: tool.schema
          .string()
          .optional()
          .describe('JSON array of task IDs that block this task, e.g. ["1"]'),
        metadata: tool.schema.string().optional().describe("JSON object of arbitrary metadata (use fileScope key for file reservation: {\"fileScope\": {\"files\": [...], \"globs\": [...]}})"),
      },
      async execute(args) {
        const dir = teamDir(directory, args.teamName);
        if (!(await exists(join(dir, "config.json")))) {
          return `Error: Team "${args.teamName}" not found`;
        }

        const tasksDir = join(dir, "tasks");
        await ensureDir(tasksDir);

        return withTeamLock(directory, args.teamName, async () => {
          let addBlocks: string[] = [];
          let addBlockedBy: string[] = [];
          let metadata: Record<string, unknown> | undefined;

          if (args.addBlocks) {
            const result = parseStringArray(args.addBlocks, "addBlocks");
            if (typeof result === "string") return result;
            addBlocks = result;
          }
          if (args.addBlockedBy) {
            const result = parseStringArray(args.addBlockedBy, "addBlockedBy");
            if (typeof result === "string") return result;
            addBlockedBy = result;
          }
          if (args.metadata) {
            try {
              metadata = JSON.parse(args.metadata);
            } catch {
              return "Error: Invalid metadata JSON";
            }
          }

          const allTasks = await loadAllTasks(directory, args.teamName);
          const taskMap = new Map(allTasks.map((t) => [t.id, t]));

          for (const bid of addBlockedBy) {
            if (!taskMap.has(bid)) return `Error: Blocker task "${bid}" not found`;
          }
          for (const bid of addBlocks) {
            if (!taskMap.has(bid)) return `Error: Blocked task "${bid}" not found`;
          }

          const id = await nextTaskId(tasksDir);

          if (addBlockedBy.length > 0 && hasCycle(id, addBlockedBy, taskMap)) {
            return `Error: Circular dependency detected for task ${id}`;
          }

          if (addBlocks.length > 0 && hasCycleViaBlocks(id, addBlocks, addBlockedBy, taskMap)) {
            return `Error: Circular dependency detected for task ${id}`;
          }

          const task: Task = {
            id,
            subject: args.subject,
            description: args.description,
            ...(args.activeForm && { activeForm: args.activeForm }),
            status: "pending",
            blocks: addBlocks,
            blockedBy: addBlockedBy,
            ...(metadata && { metadata }),
          };

          await writeJsonAtomic(join(tasksDir, `${id}.json`), task);

          for (const targetId of addBlockedBy) {
            const targetPath = taskFilePath(directory, args.teamName, targetId);
            const target = await readJson<Task>(targetPath);
            if (!target.blocks.includes(id)) {
              target.blocks.push(id);
              await writeJsonAtomic(targetPath, target);
            }
          }

          for (const targetId of addBlocks) {
            const targetPath = taskFilePath(directory, args.teamName, targetId);
            const target = await readJson<Task>(targetPath);
            if (!target.blockedBy.includes(id)) {
              target.blockedBy.push(id);
              await writeJsonAtomic(targetPath, target);
            }
          }

          return JSON.stringify(task, null, 2);
        });
      },
    }),

    task_update: tool({
      description:
        "Update task fields, manage dependencies, auto-unblock. Status transitions: pending→in_progress, in_progress→completed. On in_progress with fileScope metadata: auto-reserves files. On completed: auto-releases. Returns {task, unblocked[]}.",
      args: {
        teamName: tool.schema.string().describe("Team name"),
        taskId: tool.schema.string().describe("Task ID (integer string)"),
        status: tool.schema
          .enum(["pending", "in_progress", "completed"])
          .optional()
          .describe("New status"),
        subject: tool.schema.string().optional().describe("New subject"),
        description: tool.schema.string().optional().describe("New description"),
        activeForm: tool.schema.string().optional().describe("Spinner text when in_progress"),
        owner: tool.schema.string().optional().describe("Agent name claiming this task"),
        addBlocks: tool.schema
          .string()
          .optional()
          .describe('JSON array of task IDs to add to blocks[]'),
        addBlockedBy: tool.schema
          .string()
          .optional()
          .describe('JSON array of task IDs to add to blockedBy[]'),
        metadata: tool.schema
          .string()
          .optional()
          .describe("JSON object to merge into metadata"),
      },
      async execute(args) {
        const dir = teamDir(directory, args.teamName);
        if (!(await exists(join(dir, "config.json")))) {
          return `Error: Team "${args.teamName}" not found`;
        }

        return withTeamLock(directory, args.teamName, async () => {
          const tPath = taskFilePath(directory, args.teamName, args.taskId);
          if (!(await exists(tPath))) {
            return `Error: Task "${args.taskId}" not found in team "${args.teamName}"`;
          }

          const task = await readJson<Task>(tPath);

          // Capture original owner before field updates — needed for reservation release
          const originalOwner = task.owner;

          // Apply field updates BEFORE status transition so fileScope is available
          if (args.subject !== undefined) task.subject = args.subject;
          if (args.description !== undefined) task.description = args.description;
          if (args.activeForm !== undefined) task.activeForm = args.activeForm;
          if (args.owner !== undefined) task.owner = args.owner;

          if (args.metadata) {
            let newMeta: Record<string, unknown>;
            try {
              newMeta = JSON.parse(args.metadata);
            } catch {
              return "Error: Invalid metadata JSON";
            }
            task.metadata = { ...task.metadata, ...newMeta };
          }

          if (args.status) {
            const validTransitions: Record<string, TaskStatus[]> = {
              pending: ["in_progress"],
              in_progress: ["completed"],
              completed: [],
            };
            const allowed = validTransitions[task.status];
            if (!allowed || !allowed.includes(args.status as TaskStatus)) {
              return `Error: Invalid transition ${task.status} → ${args.status}`;
            }

            if (args.status === "in_progress" && task.blockedBy.length > 0) {
              const activeBlockers: string[] = [];
              for (const bid of task.blockedBy) {
                const blockerPath = taskFilePath(directory, args.teamName, bid);
                if (await exists(blockerPath)) {
                  const blocker = await readJson<Task>(blockerPath);
                  if (blocker.status !== "completed") {
                    activeBlockers.push(bid);
                  }
                }
              }
              if (activeBlockers.length > 0) {
                return `Error: Cannot start task with unresolved blockers: ${activeBlockers.join(", ")}`;
              }
            }

            // Auto file reservation on in_progress
            if (args.status === "in_progress") {
              const fileScope = task.metadata?.fileScope as { files?: string[]; globs?: string[] } | undefined;
              if (fileScope) {
                const agentId = task.owner || "unknown";
                const reserveResult = await reserveFiles(directory, args.teamName, {
                  agentId,
                  taskId: task.id,
                  files: fileScope.files,
                  globs: fileScope.globs,
                });
                if (!reserveResult.ok) {
                  return `Error: Cannot start task — file reservation conflict: ${JSON.stringify(reserveResult.conflicts)}`;
                }
              }
            }

            // Auto release on completed — always use original owner
            if (args.status === "completed") {
              if (originalOwner) {
                await releaseByTask(directory, args.teamName, originalOwner, task.id);
              }
            }

            task.status = args.status as TaskStatus;
          }

          if (args.addBlocks) {
            const result = parseStringArray(args.addBlocks, "addBlocks");
            if (typeof result === "string") return result;

            const allTasks = await loadAllTasks(directory, args.teamName);
            const taskMap = new Map(allTasks.map((t) => [t.id, t]));

            for (const targetId of result) {
              if (!taskMap.has(targetId)) return `Error: Task "${targetId}" not found — cannot add to blocks`;
            }

            if (hasCycleViaBlocks(task.id, result, task.blockedBy, taskMap)) {
              return `Error: Circular dependency detected — cannot add blocks`;
            }

            for (const targetId of result) {
              if (!task.blocks.includes(targetId)) {
                task.blocks.push(targetId);
              }
              const targetPath = taskFilePath(directory, args.teamName, targetId);
              const target = await readJson<Task>(targetPath);
              if (!target.blockedBy.includes(task.id)) {
                target.blockedBy.push(task.id);
                await writeJsonAtomic(targetPath, target);
              }
            }
          }

          if (args.addBlockedBy) {
            const result = parseStringArray(args.addBlockedBy, "addBlockedBy");
            if (typeof result === "string") return result;

            const allTasks = await loadAllTasks(directory, args.teamName);
            const taskMap = new Map(allTasks.map((t) => [t.id, t]));

            for (const targetId of result) {
              if (!taskMap.has(targetId)) return `Error: Task "${targetId}" not found — cannot add to blockedBy`;
            }

            if (hasCycle(task.id, result, taskMap)) {
              return `Error: Circular dependency detected — cannot add blockedBy`;
            }

            for (const targetId of result) {
              if (!task.blockedBy.includes(targetId)) {
                task.blockedBy.push(targetId);
              }
              const targetPath = taskFilePath(directory, args.teamName, targetId);
              const target = await readJson<Task>(targetPath);
              if (!target.blocks.includes(task.id)) {
                target.blocks.push(task.id);
                await writeJsonAtomic(targetPath, target);
              }
            }
          }

          await writeJsonAtomic(tPath, task);

          let unblocked: string[] = [];
          if (task.status === "completed") {
            unblocked = await unblockDependents(directory, args.teamName, task.id);
          }

          return JSON.stringify({ task, unblocked }, null, 2);
        });
      },
    }),

    task_delete: tool({
      description:
        "Delete a task and clean up all bidirectional dependency links. Removes this task from blocks[] and blockedBy[] of all related tasks. Auto-releases file reservations.",
      args: {
        teamName: tool.schema.string().describe("Team name"),
        taskId: tool.schema.string().describe("Task ID to delete"),
      },
      async execute(args) {
        const dir = teamDir(directory, args.teamName);
        if (!(await exists(join(dir, "config.json")))) {
          return `Error: Team "${args.teamName}" not found`;
        }

        return withTeamLock(directory, args.teamName, async () => {
          const tPath = taskFilePath(directory, args.teamName, args.taskId);
          if (!(await exists(tPath))) {
            return `Error: Task "${args.taskId}" not found in team "${args.teamName}"`;
          }

          const task = await readJson<Task>(tPath);

          // Auto release file reservations
          if (task.owner) {
            await releaseByTask(directory, args.teamName, task.owner, task.id);
          }

          for (const blockerId of task.blockedBy) {
            const blockerPath = taskFilePath(directory, args.teamName, blockerId);
            if (await exists(blockerPath)) {
              const blocker = await readJson<Task>(blockerPath);
              blocker.blocks = blocker.blocks.filter((id) => id !== args.taskId);
              await writeJsonAtomic(blockerPath, blocker);
            }
          }

          for (const blockedId of task.blocks) {
            const blockedPath = taskFilePath(directory, args.teamName, blockedId);
            if (await exists(blockedPath)) {
              const blocked = await readJson<Task>(blockedPath);
              blocked.blockedBy = blocked.blockedBy.filter((id) => id !== args.taskId);
              await writeJsonAtomic(blockedPath, blocked);
            }
          }

          await unlink(tPath);
          return `Task "${args.taskId}" deleted and all dependency links cleaned up`;
        });
      },
    }),

    task_get: tool({
      description: "Get a single task by ID.",
      args: {
        teamName: tool.schema.string().describe("Team name"),
        taskId: tool.schema.string().describe("Task ID (integer string)"),
      },
      async execute(args) {
        const tPath = taskFilePath(directory, args.teamName, args.taskId);
        if (!(await exists(tPath))) {
          return `Error: Task "${args.taskId}" not found in team "${args.teamName}"`;
        }
        return JSON.stringify(await readJson<Task>(tPath), null, 2);
      },
    }),

    task_list: tool({
      description: "List all tasks in a team with full details, sorted by integer ID.",
      args: {
        teamName: tool.schema.string().describe("Team name"),
      },
      async execute(args) {
        const dir = teamDir(directory, args.teamName);
        if (!(await exists(join(dir, "config.json")))) {
          return `Error: Team "${args.teamName}" not found`;
        }

        const tasks = await loadAllTasks(directory, args.teamName);
        tasks.sort((a, b) => parseInt(a.id, 10) - parseInt(b.id, 10));
        return tasks.length > 0 ? JSON.stringify(tasks, null, 2) : "No tasks found";
      },
    }),
  };
}
