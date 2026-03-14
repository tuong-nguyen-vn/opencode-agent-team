import { describe, test, expect } from "bun:test";
import { setupTools, parse, ctx, createTeam, createTask, updateTask, taskTools } from "./helpers";

setupTools();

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

    await updateTask("alpha", "1", { status: "in_progress" });
    const r1 = await updateTask("alpha", "1", { status: "completed" });
    expect(r1.unblocked).toEqual([]);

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

// ─── Circular Dependency ────────────────────────────────────────────
describe("circular dependency detection", () => {
  test("detects cycle via addBlocks on task_create", async () => {
    await createTeam();
    await createTask("alpha", "A");
    await createTask("alpha", "B", { addBlockedBy: '["1"]' });
    await createTask("alpha", "C", { addBlockedBy: '["2"]' });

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
    await createTask("alpha", "A");
    await createTask("alpha", "B", { addBlocks: '["1"]' });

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
    await createTask("alpha", "A");
    await createTask("alpha", "B", { addBlockedBy: '["1"]' });
    await createTask("alpha", "C", { addBlockedBy: '["2"]' });

    const result = await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "3", addBlocks: '["1"]' },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("Circular dependency");
  });

  test("detects cycle via addBlockedBy on task_update", async () => {
    await createTeam();
    await createTask("alpha", "A");
    await createTask("alpha", "B", { addBlockedBy: '["1"]' });
    await createTask("alpha", "C", { addBlockedBy: '["2"]' });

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

// ─── Bug fix: task_update dependency to non-existent task (B) ───────
describe("task_update — dependency validation", () => {
  test("rejects addBlocks with non-existent task ID", async () => {
    await createTeam();
    await createTask("alpha", "A");

    const result = await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "1", addBlocks: '["999"]' },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("999");
    expect(result).toContain("not found");
  });

  test("rejects addBlockedBy with non-existent task ID", async () => {
    await createTeam();
    await createTask("alpha", "A");

    const result = await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "1", addBlockedBy: '["888"]' },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("888");
    expect(result).toContain("not found");
  });

  test("rejects addBlocks with mix of valid and invalid IDs", async () => {
    await createTeam();
    await createTask("alpha", "A");
    await createTask("alpha", "B");

    const result = await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "1", addBlocks: '["2","777"]' },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("777");
  });
});
