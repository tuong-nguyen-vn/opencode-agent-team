import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tool } from "@opencode-ai/plugin";
import type { TeamConfig } from "../types";
import { TEAM_ROOT, teamDir, exists, readJson, writeJsonAtomic, ensureDir, listJsonFiles, withTeamLock } from "../utils";
import { loadAllTasks } from "../tasks";
import { readInbox } from "../messages";

export function createTeamTools(directory: string) {
  return {
    team_create: tool({
      description:
        "Create a new agent team with directory structure and CC-aligned config. Lead is automatically added as first member. Returns the team config.",
      args: {
        teamName: tool.schema
          .string()
          .regex(/^[a-z0-9-]+$/)
          .describe("Team name in kebab-case"),
        description: tool.schema.string().describe("Team description"),
      },
      async execute(args) {
        return withTeamLock(directory, args.teamName, async () => {
          const dir = teamDir(directory, args.teamName);
          if (await exists(join(dir, "config.json"))) {
            return `Error: Team "${args.teamName}" already exists`;
          }

          await ensureDir(join(dir, "tasks"));
          await ensureDir(join(dir, "inboxes"));
          await ensureDir(join(dir, "reports"));

          const now = Date.now();
          const leadId = `team-lead@${args.teamName}`;

          const config: TeamConfig = {
            name: args.teamName,
            description: args.description,
            createdAt: now,
            leadAgentId: leadId,
            members: [
              {
                agentId: leadId,
                name: "team-lead",
                agentType: "team-lead",
                model: "unknown",
                planModeRequired: false,
                joinedAt: now,
                cwd: directory,
                isActive: true,
              },
            ],
          };

          await writeJsonAtomic(join(dir, "config.json"), config);
          await writeJsonAtomic(join(dir, "inboxes", "team-lead.json"), []);

          return JSON.stringify(config, null, 2);
        });
      },
    }),

    team_delete: tool({
      description: "Delete a team and all its data (tasks, inboxes, reports).",
      args: {
        teamName: tool.schema.string().describe("Team name to delete"),
      },
      async execute(args) {
        return withTeamLock(directory, args.teamName, async () => {
          const dir = teamDir(directory, args.teamName);
          if (!(await exists(join(dir, "config.json")))) {
            return `Error: Team "${args.teamName}" not found`;
          }
          await rm(dir, { recursive: true, force: true });
          return `Team "${args.teamName}" deleted successfully`;
        });
      },
    }),

    team_status: tool({
      description:
        "Get team status: config, task summary by status, message counts per agent, reports, completion flag.",
      args: {
        teamName: tool.schema.string().describe("Team name"),
      },
      async execute(args) {
        const dir = teamDir(directory, args.teamName);
        if (!(await exists(join(dir, "config.json")))) {
          return `Error: Team "${args.teamName}" not found`;
        }

        const config = await readJson<TeamConfig>(join(dir, "config.json"));
        const tasks = await loadAllTasks(directory, args.teamName);

        const summary = { pending: 0, in_progress: 0, completed: 0 };
        for (const t of tasks) {
          if (t.status in summary) {
            summary[t.status as keyof typeof summary]++;
          }
        }

        const inboxesDir = join(dir, "inboxes");
        const messageCounts: Record<string, { total: number; unread: number }> = {};
        if (await exists(inboxesDir)) {
          const inboxFiles = await listJsonFiles(inboxesDir);
          for (const f of inboxFiles) {
            const agentName = f.split("/").pop()!.replace(".json", "");
            const messages = await readInbox(f);
            messageCounts[agentName] = {
              total: messages.length,
              unread: messages.filter((m) => !m.read).length,
            };
          }
        }

        const reportDir = join(dir, "reports");
        const reports = (await exists(reportDir))
          ? (await readdir(reportDir)).filter((f) => !f.startsWith("."))
          : [];

        const total = Object.values(summary).reduce((a, b) => a + b, 0);
        const isComplete =
          total > 0 && summary.pending === 0 && summary.in_progress === 0;

        return JSON.stringify(
          { config, taskSummary: summary, messageCounts, reports, isComplete },
          null,
          2,
        );
      },
    }),

    team_list: tool({
      description: "List all teams with basic info.",
      args: {},
      async execute() {
        const root = join(directory, TEAM_ROOT);
        if (!(await exists(root))) return "No teams found";

        const entries = await readdir(root, { withFileTypes: true });
        const teams = [];

        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          const configPath = join(root, entry.name, "config.json");
          if (!(await exists(configPath))) continue;

          const config = await readJson<TeamConfig>(configPath);
          const tasks = await loadAllTasks(directory, entry.name);

          const pending = tasks.filter((t) => t.status === "pending").length;
          const inProgress = tasks.filter((t) => t.status === "in_progress").length;
          const completed = tasks.filter((t) => t.status === "completed").length;
          const isComplete = tasks.length > 0 && pending === 0 && inProgress === 0;

          teams.push({
            name: config.name,
            description: config.description,
            createdAt: config.createdAt,
            memberCount: config.members.length,
            taskSummary: { pending, in_progress: inProgress, completed },
            isComplete,
          });
        }

        return teams.length > 0 ? JSON.stringify(teams, null, 2) : "No teams found";
      },
    }),
  };
}
