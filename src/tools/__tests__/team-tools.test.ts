import { describe, test, expect } from "bun:test";
import { setupTools, parse, ctx, createTeam, createTask, updateTask, teamTools, taskTools, msgTools } from "./helpers";

setupTools();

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
    expect(status.messageCounts["team-lead"]).toBeDefined();
    expect(status.messageCounts["team-lead"].total).toBe(2);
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
