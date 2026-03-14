import { describe, test, expect, beforeEach, afterAll } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { ToolContext } from "@opencode-ai/plugin";
import { createTeamTools } from "../team-tools";
import { createTaskTools } from "../task-tools";
import { createMessageTools } from "../message-tools";

const TEST_DIR = join(import.meta.dir, "..", "..", "..", "tmp", "test-run");

const ctx: ToolContext = {
  sessionID: "test-session",
  messageID: "test-msg",
  agent: "test-agent",
  abort: new AbortController().signal,
};

function parse(result: string) {
  return JSON.parse(result);
}

let teamTools: ReturnType<typeof createTeamTools>;
let taskTools: ReturnType<typeof createTaskTools>;
let msgTools: ReturnType<typeof createMessageTools>;

beforeEach(async () => {
  await rm(join(TEST_DIR, ".team"), { recursive: true, force: true });
  teamTools = createTeamTools(TEST_DIR);
  taskTools = createTaskTools(TEST_DIR);
  msgTools = createMessageTools(TEST_DIR);
});

afterAll(async () => {
  await rm(TEST_DIR, { recursive: true, force: true });
});

// ─── helpers ────────────────────────────────────────────────────────
async function createTeam(name = "alpha") {
  return parse(
    await teamTools.team_create.execute(
      { teamName: name, description: "test team" },
      ctx,
    ),
  );
}

async function createTask(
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

async function updateTask(
  teamName: string,
  taskId: string,
  fields: Record<string, string>,
) {
  return parse(
    await taskTools.task_update.execute({ teamName, taskId, ...fields }, ctx),
  );
}

// ─── Team Management ────────────────────────────────────────────────
describe("team_create", () => {
  test("creates a team with lead member", async () => {
    const team = await createTeam();
    expect(team.name).toBe("alpha");
    expect(team.members).toHaveLength(1);
    expect(team.members[0].name).toBe("team-lead");
    expect(team.leadAgentId).toBe("team-lead@alpha");
  });

  test("rejects duplicate team name", async () => {
    await createTeam();
    const result = await teamTools.team_create.execute(
      { teamName: "alpha", description: "dup" },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("already exists");
  });
});

describe("team_list", () => {
  test("returns empty when no teams", async () => {
    const result = await teamTools.team_list.execute({} as never, ctx);
    expect(result).toBe("No teams found");
  });

  test("lists created teams", async () => {
    await createTeam("alpha");
    await createTeam("beta");
    const teams = parse(await teamTools.team_list.execute({} as never, ctx));
    expect(teams).toHaveLength(2);
    const names = teams.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual(["alpha", "beta"]);
  });
});

describe("team_status", () => {
  test("returns status with zero tasks", async () => {
    await createTeam();
    const status = parse(
      await teamTools.team_status.execute({ teamName: "alpha" }, ctx),
    );
    expect(status.taskSummary).toEqual({
      pending: 0,
      in_progress: 0,
      completed: 0,
    });
    expect(status.isComplete).toBe(false);
  });

  test("errors for unknown team", async () => {
    const result = await teamTools.team_status.execute(
      { teamName: "nope" },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("not found");
  });
});

describe("team_delete", () => {
  test("deletes a team", async () => {
    await createTeam();
    const result = await teamTools.team_delete.execute(
      { teamName: "alpha" },
      ctx,
    );
    expect(result).toContain("deleted successfully");

    const list = await teamTools.team_list.execute({} as never, ctx);
    expect(list).toBe("No teams found");
  });

  test("errors for unknown team", async () => {
    const result = await teamTools.team_delete.execute(
      { teamName: "nope" },
      ctx,
    );
    expect(result).toContain("Error");
  });
});

// ─── Task Management ────────────────────────────────────────────────
describe("task_create", () => {
  test("creates tasks with auto-increment IDs", async () => {
    await createTeam();
    const t1 = await createTask("alpha", "Task A");
    const t2 = await createTask("alpha", "Task B");
    expect(t1.id).toBe("1");
    expect(t2.id).toBe("2");
    expect(t1.status).toBe("pending");
  });

  test("accepts addBlockedBy as JSON array", async () => {
    await createTeam();
    await createTask("alpha", "A");
    await createTask("alpha", "B");
    const t3 = await createTask("alpha", "C", {
      addBlockedBy: '["1","2"]',
    });
    expect(t3.blockedBy).toEqual(["1", "2"]);
  });

  test("accepts addBlockedBy as comma-separated string", async () => {
    await createTeam();
    await createTask("alpha", "A");
    await createTask("alpha", "B");
    const t3 = await createTask("alpha", "C", { addBlockedBy: "1,2" });
    expect(t3.blockedBy).toEqual(["1", "2"]);
  });

  test("accepts addBlockedBy as JSON array of numbers", async () => {
    await createTeam();
    await createTask("alpha", "A");
    await createTask("alpha", "B");
    const t3 = await createTask("alpha", "C", { addBlockedBy: "[1,2]" });
    expect(t3.blockedBy).toEqual(["1", "2"]);
  });

  test("syncs bidirectional blocks", async () => {
    await createTeam();
    await createTask("alpha", "A");
    const t2 = await createTask("alpha", "B", { addBlockedBy: '["1"]' });
    expect(t2.blockedBy).toEqual(["1"]);

    const t1 = parse(
      await taskTools.task_get.execute(
        { teamName: "alpha", taskId: "1" },
        ctx,
      ),
    );
    expect(t1.blocks).toContain("2");
  });

  test("addBlocks creates reverse dependency", async () => {
    await createTeam();
    await createTask("alpha", "A");
    await createTask("alpha", "B");
    const t3 = await createTask("alpha", "C", { addBlocks: '["1","2"]' });
    expect(t3.blocks).toEqual(["1", "2"]);

    const t1 = parse(
      await taskTools.task_get.execute(
        { teamName: "alpha", taskId: "1" },
        ctx,
      ),
    );
    expect(t1.blockedBy).toContain("3");
  });

  test("errors for non-existent team", async () => {
    const result = await taskTools.task_create.execute(
      { teamName: "nope", subject: "X", description: "x" },
      ctx,
    );
    expect(result).toContain("Error");
  });
});

describe("task_get", () => {
  test("returns task by ID", async () => {
    await createTeam();
    await createTask("alpha", "A");
    const task = parse(
      await taskTools.task_get.execute(
        { teamName: "alpha", taskId: "1" },
        ctx,
      ),
    );
    expect(task.subject).toBe("A");
  });

  test("errors for unknown task", async () => {
    await createTeam();
    const result = await taskTools.task_get.execute(
      { teamName: "alpha", taskId: "999" },
      ctx,
    );
    expect(result).toContain("Error");
  });
});

describe("task_list", () => {
  test("lists all tasks sorted by ID", async () => {
    await createTeam();
    await createTask("alpha", "B");
    await createTask("alpha", "A");
    const tasks = parse(
      await taskTools.task_list.execute({ teamName: "alpha" }, ctx),
    );
    expect(tasks).toHaveLength(2);
    expect(tasks[0].id).toBe("1");
    expect(tasks[1].id).toBe("2");
  });
});

// ─── Task Status Transitions ────────────────────────────────────────
describe("task_update — status transitions", () => {
  test("pending → in_progress is allowed", async () => {
    await createTeam();
    await createTask("alpha", "A");
    const { task } = await updateTask("alpha", "1", {
      status: "in_progress",
    });
    expect(task.status).toBe("in_progress");
  });

  test("in_progress → completed is allowed", async () => {
    await createTeam();
    await createTask("alpha", "A");
    await updateTask("alpha", "1", { status: "in_progress" });
    const { task } = await updateTask("alpha", "1", { status: "completed" });
    expect(task.status).toBe("completed");
  });

  test("pending → completed is BLOCKED", async () => {
    await createTeam();
    await createTask("alpha", "A");
    const result = await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "1", status: "completed" },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("Invalid transition");
  });

  test("completed → in_progress is BLOCKED", async () => {
    await createTeam();
    await createTask("alpha", "A");
    await updateTask("alpha", "1", { status: "in_progress" });
    await updateTask("alpha", "1", { status: "completed" });
    const result = await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "1", status: "in_progress" },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("Invalid transition");
  });

  test("completed → pending is BLOCKED", async () => {
    await createTeam();
    await createTask("alpha", "A");
    await updateTask("alpha", "1", { status: "in_progress" });
    await updateTask("alpha", "1", { status: "completed" });
    const result = await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "1", status: "pending" },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("Invalid transition");
  });
});

// ─── Dependency Auto-Unblock ────────────────────────────────────────
describe("task_update — auto-unblock", () => {
  test("unblocks dependent when all blockers complete", async () => {
    await createTeam();
    await createTask("alpha", "A");
    await createTask("alpha", "B");
    await createTask("alpha", "C", { addBlockedBy: "1,2" });

    // Complete A — C still blocked by B
    await updateTask("alpha", "1", { status: "in_progress" });
    const r1 = await updateTask("alpha", "1", { status: "completed" });
    expect(r1.unblocked).toEqual([]);

    // Complete B — C now unblocked
    await updateTask("alpha", "2", { status: "in_progress" });
    const r2 = await updateTask("alpha", "2", { status: "completed" });
    expect(r2.unblocked).toContain("3");

    const t3 = parse(
      await taskTools.task_get.execute(
        { teamName: "alpha", taskId: "3" },
        ctx,
      ),
    );
    expect(t3.blockedBy).toEqual([]);
  });

  test("cannot start task with active blockers", async () => {
    await createTeam();
    await createTask("alpha", "A");
    await createTask("alpha", "B", { addBlockedBy: '["1"]' });

    const result = await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "2", status: "in_progress" },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("unresolved blockers");
  });
});

// ─── Task Update Fields ─────────────────────────────────────────────
describe("task_update — field updates", () => {
  test("updates subject and description", async () => {
    await createTeam();
    await createTask("alpha", "Old");
    const { task } = await updateTask("alpha", "1", {
      subject: "New",
      description: "updated desc",
    });
    expect(task.subject).toBe("New");
    expect(task.description).toBe("updated desc");
  });

  test("sets owner", async () => {
    await createTeam();
    await createTask("alpha", "A");
    const { task } = await updateTask("alpha", "1", {
      owner: "worker-1",
    });
    expect(task.owner).toBe("worker-1");
  });
});

// ─── Messaging ──────────────────────────────────────────────────────
describe("message_send", () => {
  test("sends direct message", async () => {
    await createTeam();
    const result = parse(
      await msgTools.message_send.execute(
        {
          teamName: "alpha",
          type: "message",
          recipient: "team-lead@alpha",
          content: "hello",
          from: "worker-1",
        },
        ctx,
      ),
    );
    expect(result.sent).toBe(true);
    expect(result.recipients).toEqual(["team-lead"]);
  });

  test("normalizes recipient with @ suffix to member name", async () => {
    await createTeam();
    await msgTools.message_send.execute(
      {
        teamName: "alpha",
        type: "message",
        recipient: "team-lead@alpha",
        content: "msg1",
        from: "worker",
      },
      ctx,
    );
    await msgTools.message_send.execute(
      {
        teamName: "alpha",
        type: "message",
        recipient: "team-lead",
        content: "msg2",
        from: "worker",
      },
      ctx,
    );

    // Both messages should be in the same inbox
    const msgs = parse(
      await msgTools.message_fetch.execute(
        { teamName: "alpha", agent: "team-lead" },
        ctx,
      ),
    );
    expect(msgs).toHaveLength(2);
  });

  test("broadcast sends to all except sender", async () => {
    await createTeam();
    const result = parse(
      await msgTools.message_send.execute(
        {
          teamName: "alpha",
          type: "broadcast",
          content: "announcement",
          from: "external",
        },
        ctx,
      ),
    );
    expect(result.sent).toBe(true);
    expect(result.recipients).toContain("team-lead");
  });

  test("broadcast skips sender", async () => {
    await createTeam();
    const result = parse(
      await msgTools.message_send.execute(
        {
          teamName: "alpha",
          type: "broadcast",
          content: "self broadcast",
          from: "team-lead",
        },
        ctx,
      ),
    );
    // team-lead is the only member and is the sender → no recipients
    expect(result.recipients).toEqual([]);
  });

  test("requires recipient for non-broadcast types", async () => {
    await createTeam();
    const result = await msgTools.message_send.execute(
      { teamName: "alpha", type: "message", content: "no recipient" },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("recipient is required");
  });

  test("errors for unknown recipient", async () => {
    await createTeam();
    const result = await msgTools.message_send.execute(
      {
        teamName: "alpha",
        type: "message",
        recipient: "ghost",
        content: "hi",
      },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("not found");
  });

  test("all message types work", async () => {
    await createTeam();
    for (const type of [
      "shutdown_request",
      "shutdown_response",
      "plan_approval_response",
    ] as const) {
      const result = parse(
        await msgTools.message_send.execute(
          {
            teamName: "alpha",
            type,
            recipient: "team-lead",
            content: `${type} content`,
          },
          ctx,
        ),
      );
      expect(result.sent).toBe(true);
    }
  });
});

describe("message_fetch", () => {
  test("fetches messages in chronological order", async () => {
    await createTeam();
    await msgTools.message_send.execute(
      {
        teamName: "alpha",
        type: "message",
        recipient: "team-lead",
        content: "first",
        from: "w1",
      },
      ctx,
    );
    await msgTools.message_send.execute(
      {
        teamName: "alpha",
        type: "message",
        recipient: "team-lead",
        content: "second",
        from: "w2",
      },
      ctx,
    );

    const msgs = parse(
      await msgTools.message_fetch.execute(
        { teamName: "alpha", agent: "team-lead" },
        ctx,
      ),
    );
    expect(msgs).toHaveLength(2);
    expect(msgs[0].text).toBe("first");
    expect(msgs[1].text).toBe("second");
  });

  test("markRead marks messages as read", async () => {
    await createTeam();
    await msgTools.message_send.execute(
      {
        teamName: "alpha",
        type: "message",
        recipient: "team-lead",
        content: "unread",
        from: "w1",
      },
      ctx,
    );

    // Fetch with markRead
    const msgs1 = parse(
      await msgTools.message_fetch.execute(
        { teamName: "alpha", agent: "team-lead", markRead: true },
        ctx,
      ),
    );
    expect(msgs1[0].read).toBe(false); // returned before marking

    // Re-fetch — should be read now
    const msgs2 = parse(
      await msgTools.message_fetch.execute(
        { teamName: "alpha", agent: "team-lead" },
        ctx,
      ),
    );
    expect(msgs2[0].read).toBe(true);
  });

  test("since filter works", async () => {
    await createTeam();
    await msgTools.message_send.execute(
      {
        teamName: "alpha",
        type: "message",
        recipient: "team-lead",
        content: "old",
        from: "w1",
      },
      ctx,
    );

    const futureDate = new Date(Date.now() + 60000).toISOString();
    const result = await msgTools.message_fetch.execute(
      { teamName: "alpha", agent: "team-lead", since: futureDate },
      ctx,
    );
    expect(result).toBe("No messages found");
  });

  test("normalizes agent name with @ suffix", async () => {
    await createTeam();
    await msgTools.message_send.execute(
      {
        teamName: "alpha",
        type: "message",
        recipient: "team-lead",
        content: "hello",
        from: "w1",
      },
      ctx,
    );

    // Fetch using full agentId format
    const msgs = parse(
      await msgTools.message_fetch.execute(
        { teamName: "alpha", agent: "team-lead@alpha" },
        ctx,
      ),
    );
    expect(msgs).toHaveLength(1);
    expect(msgs[0].text).toBe("hello");
  });
});

// ─── Team Status with tasks ─────────────────────────────────────────
describe("team_status — with tasks", () => {
  test("reflects task counts and completion", async () => {
    await createTeam();
    await createTask("alpha", "A");
    await createTask("alpha", "B");

    await updateTask("alpha", "1", { status: "in_progress" });
    await updateTask("alpha", "1", { status: "completed" });

    const status = parse(
      await teamTools.team_status.execute({ teamName: "alpha" }, ctx),
    );
    expect(status.taskSummary.completed).toBe(1);
    expect(status.taskSummary.pending).toBe(1);
    expect(status.isComplete).toBe(false);
  });

  test("isComplete when all tasks completed", async () => {
    await createTeam();
    await createTask("alpha", "A");

    await updateTask("alpha", "1", { status: "in_progress" });
    await updateTask("alpha", "1", { status: "completed" });

    const status = parse(
      await teamTools.team_status.execute({ teamName: "alpha" }, ctx),
    );
    expect(status.isComplete).toBe(true);
  });

  test("messageCounts uses normalized keys", async () => {
    await createTeam();
    await msgTools.message_send.execute(
      {
        teamName: "alpha",
        type: "message",
        recipient: "team-lead@alpha",
        content: "direct",
        from: "w1",
      },
      ctx,
    );
    await msgTools.message_send.execute(
      {
        teamName: "alpha",
        type: "message",
        recipient: "team-lead",
        content: "short name",
        from: "w2",
      },
      ctx,
    );

    const status = parse(
      await teamTools.team_status.execute({ teamName: "alpha" }, ctx),
    );
    // Both messages should be under single "team-lead" key
    expect(status.messageCounts["team-lead"]).toBeDefined();
    expect(status.messageCounts["team-lead"].total).toBe(2);
    // Should NOT have a separate "team-lead@alpha" key
    expect(status.messageCounts["team-lead@alpha"]).toBeUndefined();
  });
});

// ─── Edge Cases ─────────────────────────────────────────────────────
describe("edge cases", () => {
  test("operations on deleted team return error", async () => {
    await createTeam();
    await teamTools.team_delete.execute({ teamName: "alpha" }, ctx);

    const r1 = await taskTools.task_create.execute(
      { teamName: "alpha", subject: "X", description: "x" },
      ctx,
    );
    expect(r1).toContain("Error");

    const r2 = await msgTools.message_send.execute(
      {
        teamName: "alpha",
        type: "message",
        recipient: "team-lead",
        content: "hi",
      },
      ctx,
    );
    expect(r2).toContain("Error");
  });
});

// ─── Circular Dependency via addBlocks ──────────────────────────────
describe("circular dependency detection", () => {
  test("detects cycle via addBlocks on task_create", async () => {
    await createTeam();
    // A → B → C (A blocks B, B blocks C)
    await createTask("alpha", "A");
    await createTask("alpha", "B", { addBlockedBy: '["1"]' });
    await createTask("alpha", "C", { addBlockedBy: '["2"]' });

    // Try to create D: blockedBy C, blocks A → cycle: A→B→C→D→A
    const result = await taskTools.task_create.execute(
      {
        teamName: "alpha",
        subject: "D",
        description: "cycle",
        addBlockedBy: '["3"]',
        addBlocks: '["1"]',
      },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("Circular dependency");
  });

  test("detects cycle via addBlocks alone on task_create", async () => {
    await createTeam();
    // A blockedBy B
    await createTask("alpha", "A");
    await createTask("alpha", "B", { addBlocks: '["1"]' });

    // Try to create C: blocks B → C blocks B, B blocks A... but no cycle yet
    // Try: C blocks B, C blockedBy A → cycle: A←B←C←A
    const result = await taskTools.task_create.execute(
      {
        teamName: "alpha",
        subject: "C",
        description: "cycle",
        addBlockedBy: '["1"]',
        addBlocks: '["2"]',
      },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("Circular dependency");
  });

  test("detects cycle via addBlocks on task_update", async () => {
    await createTeam();
    // A → B → C
    await createTask("alpha", "A");
    await createTask("alpha", "B", { addBlockedBy: '["1"]' });
    await createTask("alpha", "C", { addBlockedBy: '["2"]' });

    // Try to make C block A → cycle: A→B→C→A
    const result = await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "3", addBlocks: '["1"]' },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("Circular dependency");
  });

  test("detects cycle via addBlockedBy on task_update", async () => {
    await createTeam();
    // A → B → C
    await createTask("alpha", "A");
    await createTask("alpha", "B", { addBlockedBy: '["1"]' });
    await createTask("alpha", "C", { addBlockedBy: '["2"]' });

    // Try to make A blockedBy C → cycle: A→B→C→A
    const result = await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "1", addBlockedBy: '["3"]' },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("Circular dependency");
  });

  test("allows valid non-cyclic addBlocks", async () => {
    await createTeam();
    await createTask("alpha", "A");
    await createTask("alpha", "B");
    // C blocks A — no cycle since A doesn't depend on C
    const t3 = await createTask("alpha", "C", { addBlocks: '["1"]' });
    expect(t3.blocks).toEqual(["1"]);
  });
});

// ─── Task Delete ────────────────────────────────────────────────────
describe("task_delete", () => {
  test("deletes a task", async () => {
    await createTeam();
    await createTask("alpha", "A");
    const result = await taskTools.task_delete.execute(
      { teamName: "alpha", taskId: "1" },
      ctx,
    );
    expect(result).toContain("deleted");

    const get = await taskTools.task_get.execute(
      { teamName: "alpha", taskId: "1" },
      ctx,
    );
    expect(get).toContain("Error");
  });

  test("cleans up bidirectional links on delete", async () => {
    await createTeam();
    await createTask("alpha", "A");
    await createTask("alpha", "B", { addBlockedBy: '["1"]' });
    await createTask("alpha", "C", { addBlockedBy: '["2"]' });

    // Delete B — should remove B from A.blocks and C.blockedBy
    await taskTools.task_delete.execute(
      { teamName: "alpha", taskId: "2" },
      ctx,
    );

    const a = parse(
      await taskTools.task_get.execute(
        { teamName: "alpha", taskId: "1" },
        ctx,
      ),
    );
    expect(a.blocks).toEqual([]);

    const c = parse(
      await taskTools.task_get.execute(
        { teamName: "alpha", taskId: "3" },
        ctx,
      ),
    );
    expect(c.blockedBy).toEqual([]);
  });

  test("errors for non-existent task", async () => {
    await createTeam();
    const result = await taskTools.task_delete.execute(
      { teamName: "alpha", taskId: "999" },
      ctx,
    );
    expect(result).toContain("Error");
  });

  test("errors for non-existent team", async () => {
    const result = await taskTools.task_delete.execute(
      { teamName: "nope", taskId: "1" },
      ctx,
    );
    expect(result).toContain("Error");
  });

  test("task count updates after delete", async () => {
    await createTeam();
    await createTask("alpha", "A");
    await createTask("alpha", "B");

    await taskTools.task_delete.execute(
      { teamName: "alpha", taskId: "1" },
      ctx,
    );

    const tasks = parse(
      await taskTools.task_list.execute({ teamName: "alpha" }, ctx),
    );
    expect(tasks).toHaveLength(1);
    expect(tasks[0].id).toBe("2");
  });
});
