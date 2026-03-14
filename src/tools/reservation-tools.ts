import { join } from "node:path";
import { tool } from "@opencode-ai/plugin";
import { teamDir, exists, withTeamLock } from "../utils";
import { reserveFiles, releaseByTask, releaseByAgent, releaseById, checkFile } from "../reservations";

export function createReservationTools(directory: string) {
  return {
    file_reserve: tool({
      description:
        "Reserve file paths or directory globs (dir/**) before editing code. Prevents other agents from editing the same files. Returns reservation ID or conflict details. Reservations auto-expire after TTL.",
      args: {
        teamName: tool.schema.string().describe("Team name"),
        agentId: tool.schema.string().describe("Agent name reserving the files"),
        taskId: tool.schema.string().optional().describe("Task ID (for auto-release on task completion)"),
        reason: tool.schema.string().optional().describe("Why these files are being reserved"),
        files: tool.schema.string().optional().describe('JSON array of exact file paths, e.g. ["src/auth.ts","src/api/users.ts"]'),
        globs: tool.schema.string().optional().describe('JSON array of dir/** globs, e.g. ["src/api/**","src/lib/**"]'),
        ttlSeconds: tool.schema.number().optional().describe("TTL in seconds (default 1800, max 14400)"),
      },
      async execute(args) {
        const dir = teamDir(directory, args.teamName);
        if (!(await exists(join(dir, "config.json")))) {
          return `Error: Team "${args.teamName}" not found`;
        }

        let files: string[] | undefined;
        let globs: string[] | undefined;

        if (args.files) {
          try {
            files = JSON.parse(args.files);
            if (!Array.isArray(files)) return "Error: files must be a JSON array";
          } catch {
            return "Error: Invalid files JSON";
          }
        }
        if (args.globs) {
          try {
            globs = JSON.parse(args.globs);
            if (!Array.isArray(globs)) return "Error: globs must be a JSON array";
          } catch {
            return "Error: Invalid globs JSON";
          }
        }

        return withTeamLock(directory, args.teamName, async () => {
          try {
            const result = await reserveFiles(directory, args.teamName, {
              agentId: args.agentId,
              taskId: args.taskId,
              reason: args.reason,
              files,
              globs,
              ttlSeconds: args.ttlSeconds,
            });
            return JSON.stringify(result, null, 2);
          } catch (err: unknown) {
            return `Error: ${(err as Error).message}`;
          }
        });
      },
    }),

    file_release: tool({
      description:
        "Release file reservations. Can release by reservation ID, by task ID, or release all reservations for an agent.",
      args: {
        teamName: tool.schema.string().describe("Team name"),
        agentId: tool.schema.string().describe("Agent name releasing the reservation"),
        reservationId: tool.schema.string().optional().describe("Specific reservation ID to release"),
        taskId: tool.schema.string().optional().describe("Release all reservations for this task"),
      },
      async execute(args) {
        const dir = teamDir(directory, args.teamName);
        if (!(await exists(join(dir, "config.json")))) {
          return `Error: Team "${args.teamName}" not found`;
        }

        return withTeamLock(directory, args.teamName, async () => {
          if (args.reservationId) {
            const ok = await releaseById(directory, args.teamName, args.agentId, args.reservationId);
            return ok
              ? JSON.stringify({ ok: true, releasedReservationIds: [args.reservationId] }, null, 2)
              : `Error: Reservation "${args.reservationId}" not found or not owned by "${args.agentId}"`;
          }

          if (args.taskId) {
            const released = await releaseByTask(directory, args.teamName, args.agentId, args.taskId);
            return JSON.stringify({ ok: true, releasedReservationIds: released }, null, 2);
          }

          // Release all for agent
          const released = await releaseByAgent(directory, args.teamName, args.agentId);
          return JSON.stringify({ ok: true, releasedReservationIds: released }, null, 2);
        });
      },
    }),

    file_check: tool({
      description:
        "Check if a file is reserved by another agent before editing. Returns reservation status and whether the caller can edit. Lock-free read — safe to call frequently.",
      args: {
        teamName: tool.schema.string().describe("Team name"),
        path: tool.schema.string().describe("File path to check (repo-relative, e.g. src/auth.ts)"),
        agentId: tool.schema.string().optional().describe("Caller's agent name (to determine canEdit)"),
      },
      async execute(args) {
        const dir = teamDir(directory, args.teamName);
        if (!(await exists(join(dir, "config.json")))) {
          return `Error: Team "${args.teamName}" not found`;
        }

        try {
          const result = await checkFile(directory, args.teamName, args.path, args.agentId);
          return JSON.stringify(result, null, 2);
        } catch (err: unknown) {
          return `Error: ${(err as Error).message}`;
        }
      },
    }),
  };
}
