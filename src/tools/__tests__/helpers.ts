import { beforeEach, afterAll } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { ToolContext } from "@opencode-ai/plugin";
import { createTeamTools } from "../team-tools";
import { createTaskTools } from "../task-tools";
import { createMessageTools } from "../message-tools";
import { createReservationTools } from "../reservation-tools";

export const TEST_DIR = join(import.meta.dir, "..", "..", "..", "tmp", "test-run");

export const ctx: ToolContext = {
  sessionID: "test-session",
  messageID: "test-msg",
  agent: "test-agent",
  abort: new AbortController().signal,
};

export function parse(result: string) {
  return JSON.parse(result);
}

export let teamTools: ReturnType<typeof createTeamTools>;
export let taskTools: ReturnType<typeof createTaskTools>;
export let msgTools: ReturnType<typeof createMessageTools>;
export let resvTools: ReturnType<typeof createReservationTools>;

export function setupTools() {
  beforeEach(async () => {
    await rm(join(TEST_DIR, ".team"), { recursive: true, force: true });
    teamTools = createTeamTools(TEST_DIR);
    taskTools = createTaskTools(TEST_DIR);
    msgTools = createMessageTools(TEST_DIR);
    resvTools = createReservationTools(TEST_DIR);
  });

  afterAll(async () => {
    await rm(TEST_DIR, { recursive: true, force: true });
  });
}

export async function createTeam(name = "alpha") {
  return parse(
    await teamTools.team_create.execute(
      { teamName: name, description: "test team" },
      ctx,
    ),
  );
}

export async function createTask(
  teamName: string,
  subject: string,
  opts: { addBlockedBy?: string; addBlocks?: string } = {},
) {
  return parse(
    await taskTools.task_create.execute(
      { teamName, subject, description: `desc for ${subject}`, ...opts },
      ctx,
    ),
  );
}

export async function updateTask(
  teamName: string,
  taskId: string,
  fields: Record<string, string>,
) {
  return parse(
    await taskTools.task_update.execute({ teamName, taskId, ...fields }, ctx),
  );
}
