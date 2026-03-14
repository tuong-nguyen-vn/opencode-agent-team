import { join } from "node:path";
import { tool } from "@opencode-ai/plugin";
import type { TeamConfig, InboxMessage } from "../types";
import { teamDir, exists, readJson, writeJsonAtomic, ensureDir, withLock } from "../utils";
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
        const inboxesLockPath = join(inboxesDir, ".lock");

        const message: InboxMessage = {
          from: sender,
          text: args.content,
          ...(args.summary && { summary: args.summary }),
          timestamp: new Date().toISOString(),
          read: false,
        };

        if (args.type === "broadcast") {
          const config = await readJson<TeamConfig>(configPath);
          const recipients: string[] = [];

          return withLock(inboxesLockPath, async () => {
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

          return withLock(inboxesLockPath, async () => {
            const inboxPath = join(inboxesDir, `${args.recipient}.json`);
            await appendToInbox(inboxPath, message);
            return JSON.stringify({ sent: true, recipients: [args.recipient] }, null, 2);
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
        if (!(await exists(join(dir, "config.json")))) {
          return `Error: Team "${args.teamName}" not found`;
        }

        const inboxPath = join(dir, "inboxes", `${args.agent}.json`);
        let messages = await readInbox(inboxPath);

        if (args.since) {
          const sinceDate = new Date(args.since);
          messages = messages.filter((m) => new Date(m.timestamp) > sinceDate);
        }

        if (args.markRead && messages.length > 0) {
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
        }

        messages.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
        return messages.length > 0 ? JSON.stringify(messages, null, 2) : "No messages found";
      },
    }),
  };
}
