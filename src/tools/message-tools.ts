import { join } from "node:path";
import { tool } from "@opencode-ai/plugin";
import type { TeamConfig, InboxMessage, MessageType } from "../types";
import { teamDir, exists, readJson, writeJsonAtomic, ensureDir, withTeamLock } from "../utils";
import { readInbox, appendToInbox } from "../messages";

export function createMessageTools(directory: string) {
  return {
    message_send: tool({
      description:
        "Send a message to a recipient's inbox or broadcast to all agents. Types: message, broadcast, shutdown_request, shutdown_response, plan_approval_response. Returns {sent: true, recipients: [...]}.",
      args: {
        teamName: tool.schema.string().describe("Team name"),
        type: tool.schema
          .enum([
            "message",
            "broadcast",
            "shutdown_request",
            "shutdown_response",
            "plan_approval_response",
          ])
          .describe("Message type"),
        recipient: tool.schema
          .string()
          .optional()
          .describe("Recipient agent name (required for non-broadcast types)"),
        content: tool.schema.string().describe("Message content (markdown)"),
        summary: tool.schema.string().optional().describe("5-10 word preview"),
        from: tool.schema.string().optional().describe("Sender name (defaults to team-lead)"),
      },
      async execute(args) {
        const dir = teamDir(directory, args.teamName);
        const configPath = join(dir, "config.json");
        if (!(await exists(configPath))) {
          return `Error: Team "${args.teamName}" not found`;
        }

        const sender = args.from || "team-lead";
        const inboxesDir = join(dir, "inboxes");
        await ensureDir(inboxesDir);

        const message: InboxMessage = {
          type: args.type as MessageType,
          from: sender,
          text: args.content,
          ...(args.summary && { summary: args.summary }),
          timestamp: new Date().toISOString(),
          read: false,
        };

        const config = await readJson<TeamConfig>(configPath);

        if (args.type === "broadcast") {
          const recipients: string[] = [];

          return withTeamLock(directory, args.teamName, async () => {
            for (const member of config.members) {
              if (member.name === sender) continue;
              const inboxPath = join(inboxesDir, `${member.name}.json`);
              await appendToInbox(inboxPath, message);
              recipients.push(member.name);
            }
            return JSON.stringify({ sent: true, recipients }, null, 2);
          });
        } else {
          if (!args.recipient) {
            return "Error: recipient is required for non-broadcast messages";
          }

          // Normalize recipient to member.name (strip @team suffix)
          const recipientName = args.recipient.includes("@")
            ? args.recipient.split("@")[0]
            : args.recipient;
          const member = config.members.find(
            (m) => m.name === recipientName || m.agentId === args.recipient,
          );
          if (!member) {
            return `Error: Recipient "${args.recipient}" not found in team "${args.teamName}"`;
          }

          return withTeamLock(directory, args.teamName, async () => {
            const inboxPath = join(inboxesDir, `${member.name}.json`);
            await appendToInbox(inboxPath, message);
            return JSON.stringify({ sent: true, recipients: [member.name] }, null, 2);
          });
        }
      },
    }),

    message_fetch: tool({
      description:
        "Fetch messages from an agent's inbox. Optionally filter by timestamp and mark as read.",
      args: {
        teamName: tool.schema.string().describe("Team name"),
        agent: tool.schema.string().describe("Agent name whose inbox to read"),
        since: tool.schema
          .string()
          .optional()
          .describe("ISO timestamp — return only messages after this time"),
        markRead: tool.schema
          .boolean()
          .optional()
          .describe("Mark fetched messages as read (default false)"),
      },
      async execute(args) {
        const dir = teamDir(directory, args.teamName);
        const configPath = join(dir, "config.json");
        if (!(await exists(configPath))) {
          return `Error: Team "${args.teamName}" not found`;
        }

        // Normalize agent name (strip @team suffix)
        const agentName = args.agent.includes("@")
          ? args.agent.split("@")[0]
          : args.agent;

        // Validate agent is a real team member — prevents path traversal
        const config = await readJson<TeamConfig>(configPath);
        const member = config.members.find(
          (m) => m.name === agentName || m.agentId === args.agent,
        );
        if (!member) {
          return `Error: Agent "${args.agent}" not found in team "${args.teamName}"`;
        }

        const inboxPath = join(dir, "inboxes", `${member.name}.json`);

        if (args.markRead) {
          // markRead is a write operation — must use team lock
          return withTeamLock(directory, args.teamName, async () => {
            const allMessages = await readInbox(inboxPath);
            const sinceDate = args.since ? new Date(args.since) : null;

            let changed = false;
            for (const m of allMessages) {
              if (sinceDate && new Date(m.timestamp) <= sinceDate) continue;
              if (!m.read) {
                m.read = true;
                changed = true;
              }
            }
            if (changed) {
              await writeJsonAtomic(inboxPath, allMessages);
            }

            let filtered = allMessages;
            if (sinceDate) {
              filtered = allMessages.filter((m) => new Date(m.timestamp) > sinceDate);
            }
            filtered.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
            return filtered.length > 0 ? JSON.stringify(filtered, null, 2) : "No messages found";
          });
        }

        // Read-only — no lock needed
        let messages = await readInbox(inboxPath);

        if (args.since) {
          const sinceDate = new Date(args.since);
          messages = messages.filter((m) => new Date(m.timestamp) > sinceDate);
        }

        messages.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
        return messages.length > 0 ? JSON.stringify(messages, null, 2) : "No messages found";
      },
    }),
  };
}
