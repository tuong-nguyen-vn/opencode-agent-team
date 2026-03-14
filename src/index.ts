/**
 * hdcode-agent-team — OpenCode plugin for multi-agent team coordination.
 *
 * Per-agent inboxes, integer task IDs, bidirectional dependency tracking
 * (blocks[] + blockedBy[]), file reservation/locking, and auto-enforcement.
 *
 * Hooks:
 * - session.compacting: Injects active team state into compaction context
 * - tool.execute.before: Auto-blocks edit/write on reserved files
 */
import { relative, isAbsolute } from "node:path";
import type { Plugin } from "@opencode-ai/plugin";
import { getActiveTeamsSummary } from "./teams";
import { createTeamTools } from "./tools/team-tools";
import { createTaskTools } from "./tools/task-tools";
import { createMessageTools } from "./tools/message-tools";
import { createReservationTools } from "./tools/reservation-tools";
import { checkFileAcrossTeams } from "./reservations";

const WRITE_TOOLS = new Set(["edit", "write", "create"]);

export const HDTeamPlugin: Plugin = async ({ directory }) => {
  return {
    "experimental.session.compacting": async (_input: unknown, output: { context: string[] }) => {
      const teamSummary = await getActiveTeamsSummary(directory);
      if (teamSummary) {
        output.context.push(`
## Active Agent Teams

The following teams are currently active with pending work:

${teamSummary}

Use team_status(teamName) to get full details. Continue any in-progress tasks.
`);
      }
    },

    "tool.execute.before": async (
      input: { tool: string; sessionID: string; callID: string },
      output: { args: Record<string, unknown> },
    ) => {
      if (!WRITE_TOOLS.has(input.tool)) return;

      const filePath = output.args.filePath as string | undefined;
      if (!filePath) return;

      // Convert absolute path to repo-relative
      let repoPath = filePath;
      if (isAbsolute(filePath)) {
        repoPath = relative(directory, filePath);
        // Skip files outside the project directory
        if (repoPath.startsWith("..")) return;
      }

      const match = await checkFileAcrossTeams(directory, repoPath);
      if (match) {
        const h = match.holder;
        const who = h.taskId ? `${h.agentId} (task ${h.taskId})` : h.agentId;
        const reason = h.reason ? ` — ${h.reason}` : "";
        throw new Error(
          `🔒 File "${repoPath}" is reserved by ${who} in team "${match.teamName}"${reason}. ` +
          `Use file_check to see details or wait for the reservation to expire (${h.expiresAt}).`,
        );
      }
    },

    tool: {
      ...createTeamTools(directory),
      ...createTaskTools(directory),
      ...createMessageTools(directory),
      ...createReservationTools(directory),
    },
  };
};
