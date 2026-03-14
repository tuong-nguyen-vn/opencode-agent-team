/**
 * hdcode-agent-team — OpenCode plugin for multi-agent team coordination.
 *
 * Per-agent inboxes, integer task IDs, bidirectional dependency tracking
 * (blocks[] + blockedBy[]), and file locking.
 *
 * Hooks:
 * - session.compacting: Injects active team state into compaction context
 */
import type { Plugin } from "@opencode-ai/plugin";
import { getActiveTeamsSummary } from "./teams";
import { createTeamTools } from "./tools/team-tools";
import { createTaskTools } from "./tools/task-tools";
import { createMessageTools } from "./tools/message-tools";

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

    tool: {
      ...createTeamTools(directory),
      ...createTaskTools(directory),
      ...createMessageTools(directory),
    },
  };
};
