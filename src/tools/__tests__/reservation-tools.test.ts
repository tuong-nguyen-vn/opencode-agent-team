import { describe, test, expect } from "bun:test";
import { setupTools, parse, ctx, createTeam, createTask, updateTask, taskTools, resvTools } from "./helpers";

setupTools();

// ─── file_reserve ───────────────────────────────────────────────────
describe("file_reserve", () => {
  test("reserves exact files", async () => {
    await createTeam();
    const result = parse(
      await resvTools.file_reserve.execute(
        {
          teamName: "alpha",
          agentId: "worker-1",
          files: '["src/auth.ts","src/api/users.ts"]',
        },
        ctx,
      ),
    );
    expect(result.ok).toBe(true);
    expect(result.reservationId).toBeDefined();
    expect(result.expiresAt).toBeDefined();
  });

  test("reserves dir/** globs", async () => {
    await createTeam();
    const result = parse(
      await resvTools.file_reserve.execute(
        {
          teamName: "alpha",
          agentId: "worker-1",
          globs: '["src/api/**"]',
        },
        ctx,
      ),
    );
    expect(result.ok).toBe(true);
    expect(result.reservationId).toBeDefined();
  });

  test("detects conflict — exact file vs exact file", async () => {
    await createTeam();
    await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        files: '["src/auth.ts"]',
      },
      ctx,
    );
    const result = parse(
      await resvTools.file_reserve.execute(
        {
          teamName: "alpha",
          agentId: "worker-2",
          files: '["src/auth.ts"]',
        },
        ctx,
      ),
    );
    expect(result.ok).toBe(false);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].agentId).toBe("worker-1");
    expect(result.conflicts[0].matchedFile).toBe("src/auth.ts");
  });

  test("detects conflict — exact file inside reserved prefix", async () => {
    await createTeam();
    await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        globs: '["src/api/**"]',
      },
      ctx,
    );
    const result = parse(
      await resvTools.file_reserve.execute(
        {
          teamName: "alpha",
          agentId: "worker-2",
          files: '["src/api/users.ts"]',
        },
        ctx,
      ),
    );
    expect(result.ok).toBe(false);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].matchedPrefix).toBe("src/api");
  });

  test("detects conflict — overlapping prefixes", async () => {
    await createTeam();
    await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        globs: '["src/**"]',
      },
      ctx,
    );
    const result = parse(
      await resvTools.file_reserve.execute(
        {
          teamName: "alpha",
          agentId: "worker-2",
          globs: '["src/api/**"]',
        },
        ctx,
      ),
    );
    expect(result.ok).toBe(false);
    expect(result.conflicts.length).toBeGreaterThan(0);
  });

  test("same agent can re-reserve (upsert/refresh TTL)", async () => {
    await createTeam();
    const r1 = parse(
      await resvTools.file_reserve.execute(
        {
          teamName: "alpha",
          agentId: "worker-1",
          taskId: "1",
          files: '["src/auth.ts"]',
        },
        ctx,
      ),
    );
    const r2 = parse(
      await resvTools.file_reserve.execute(
        {
          teamName: "alpha",
          agentId: "worker-1",
          taskId: "1",
          files: '["src/api.ts"]',
        },
        ctx,
      ),
    );
    expect(r2.ok).toBe(true);
    expect(r2.reservationId).toBe(r1.reservationId);
  });

  test("no conflict between same agent's reservations", async () => {
    await createTeam();
    await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        files: '["src/auth.ts"]',
      },
      ctx,
    );
    const result = parse(
      await resvTools.file_reserve.execute(
        {
          teamName: "alpha",
          agentId: "worker-1",
          files: '["src/auth.ts"]',
        },
        ctx,
      ),
    );
    expect(result.ok).toBe(true);
  });

  test("no conflict for non-overlapping files", async () => {
    await createTeam();
    await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        files: '["src/auth.ts"]',
      },
      ctx,
    );
    const result = parse(
      await resvTools.file_reserve.execute(
        {
          teamName: "alpha",
          agentId: "worker-2",
          files: '["src/users.ts"]',
        },
        ctx,
      ),
    );
    expect(result.ok).toBe(true);
  });

  test("rejects invalid globs (not dir/**)", async () => {
    await createTeam();
    const result = await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        globs: '["*.ts"]',
      },
      ctx,
    );
    expect(result).toContain("Error");
  });

  test("rejects absolute paths", async () => {
    await createTeam();
    const result = await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        files: '["/etc/passwd"]',
      },
      ctx,
    );
    expect(result).toContain("Error");
  });

  test("rejects path traversal", async () => {
    await createTeam();
    const result = await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        files: '["../secret.txt"]',
      },
      ctx,
    );
    expect(result).toContain("Error");
  });

  test("errors for unknown team", async () => {
    const result = await resvTools.file_reserve.execute(
      {
        teamName: "nope",
        agentId: "worker-1",
        files: '["src/auth.ts"]',
      },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("not found");
  });
});

// ─── file_release ───────────────────────────────────────────────────
describe("file_release", () => {
  test("releases by reservation ID", async () => {
    await createTeam();
    const reserved = parse(
      await resvTools.file_reserve.execute(
        {
          teamName: "alpha",
          agentId: "worker-1",
          files: '["src/auth.ts"]',
        },
        ctx,
      ),
    );

    const result = parse(
      await resvTools.file_release.execute(
        {
          teamName: "alpha",
          agentId: "worker-1",
          reservationId: reserved.reservationId,
        },
        ctx,
      ),
    );
    expect(result.ok).toBe(true);
    expect(result.releasedReservationIds).toContain(reserved.reservationId);

    const check = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/auth.ts" },
        ctx,
      ),
    );
    expect(check.reserved).toBe(false);
  });

  test("releases by task ID", async () => {
    await createTeam();
    await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        taskId: "42",
        files: '["src/a.ts","src/b.ts"]',
      },
      ctx,
    );

    const result = parse(
      await resvTools.file_release.execute(
        {
          teamName: "alpha",
          agentId: "worker-1",
          taskId: "42",
        },
        ctx,
      ),
    );
    expect(result.ok).toBe(true);
    expect(result.releasedReservationIds).toHaveLength(1);
  });

  test("releases all for agent", async () => {
    await createTeam();
    await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        taskId: "1",
        files: '["src/a.ts"]',
      },
      ctx,
    );
    await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        taskId: "2",
        files: '["src/b.ts"]',
      },
      ctx,
    );

    const result = parse(
      await resvTools.file_release.execute(
        {
          teamName: "alpha",
          agentId: "worker-1",
        },
        ctx,
      ),
    );
    expect(result.ok).toBe(true);
    expect(result.releasedReservationIds).toHaveLength(2);
  });

  test("cannot release another agent's reservation", async () => {
    await createTeam();
    const reserved = parse(
      await resvTools.file_reserve.execute(
        {
          teamName: "alpha",
          agentId: "worker-1",
          files: '["src/auth.ts"]',
        },
        ctx,
      ),
    );

    const result = await resvTools.file_release.execute(
      {
        teamName: "alpha",
        agentId: "worker-2",
        reservationId: reserved.reservationId,
      },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("not found");
  });
});

// ─── file_check ─────────────────────────────────────────────────────
describe("file_check", () => {
  test("returns not reserved when no reservations", async () => {
    await createTeam();
    const result = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/auth.ts" },
        ctx,
      ),
    );
    expect(result.reserved).toBe(false);
    expect(result.canEdit).toBe(true);
    expect(result.holders).toHaveLength(0);
  });

  test("detects reserved exact file", async () => {
    await createTeam();
    await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        files: '["src/auth.ts"]',
      },
      ctx,
    );

    const result = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/auth.ts" },
        ctx,
      ),
    );
    expect(result.reserved).toBe(true);
    expect(result.canEdit).toBe(false);
    expect(result.holders).toHaveLength(1);
    expect(result.holders[0].agentId).toBe("worker-1");
    expect(result.holders[0].matchedBy).toBe("file");
  });

  test("detects reserved file via prefix", async () => {
    await createTeam();
    await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        globs: '["src/api/**"]',
      },
      ctx,
    );

    const result = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/api/users.ts" },
        ctx,
      ),
    );
    expect(result.reserved).toBe(true);
    expect(result.holders[0].matchedBy).toBe("prefix");
    expect(result.holders[0].value).toBe("src/api");
  });

  test("canEdit is true for the owning agent", async () => {
    await createTeam();
    await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        files: '["src/auth.ts"]',
      },
      ctx,
    );

    const result = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/auth.ts", agentId: "worker-1" },
        ctx,
      ),
    );
    expect(result.reserved).toBe(true);
    expect(result.canEdit).toBe(true);
  });

  test("canEdit is false for different agent", async () => {
    await createTeam();
    await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        files: '["src/auth.ts"]',
      },
      ctx,
    );

    const result = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/auth.ts", agentId: "worker-2" },
        ctx,
      ),
    );
    expect(result.reserved).toBe(true);
    expect(result.canEdit).toBe(false);
  });

  test("file outside reserved prefix is not reserved", async () => {
    await createTeam();
    await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        globs: '["src/api/**"]',
      },
      ctx,
    );

    const result = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/lib/utils.ts" },
        ctx,
      ),
    );
    expect(result.reserved).toBe(false);
  });
});

// ─── TTL expiry ─────────────────────────────────────────────────────
describe("file_reserve — TTL expiry", () => {
  test("expired reservations do not block", async () => {
    await createTeam();
    await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        files: '["src/auth.ts"]',
        ttlSeconds: 1,
      },
      ctx,
    );

    await Bun.sleep(1100);

    const result = parse(
      await resvTools.file_reserve.execute(
        {
          teamName: "alpha",
          agentId: "worker-2",
          files: '["src/auth.ts"]',
        },
        ctx,
      ),
    );
    expect(result.ok).toBe(true);
  });

  test("expired reservations not shown in file_check", async () => {
    await createTeam();
    await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        files: '["src/auth.ts"]',
        ttlSeconds: 1,
      },
      ctx,
    );

    await Bun.sleep(1100);

    const result = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/auth.ts" },
        ctx,
      ),
    );
    expect(result.reserved).toBe(false);
  });
});

// ─── Task + Reservation integration ─────────────────────────────────
describe("task_update — file reservation integration", () => {
  test("auto-reserves files when task moves to in_progress with fileScope", async () => {
    await createTeam();
    await taskTools.task_create.execute(
      {
        teamName: "alpha",
        subject: "Auth feature",
        description: "implement auth",
        metadata: JSON.stringify({
          fileScope: { files: ["src/auth.ts"], globs: ["src/api/**"] },
        }),
      },
      ctx,
    );

    await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "1", status: "in_progress", owner: "worker-1" },
      ctx,
    );

    const check = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/auth.ts" },
        ctx,
      ),
    );
    expect(check.reserved).toBe(true);
    expect(check.holders[0].agentId).toBe("worker-1");

    const check2 = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/api/routes.ts" },
        ctx,
      ),
    );
    expect(check2.reserved).toBe(true);
  });

  test("auto-releases files when task completed", async () => {
    await createTeam();
    await taskTools.task_create.execute(
      {
        teamName: "alpha",
        subject: "Auth feature",
        description: "implement auth",
        metadata: JSON.stringify({
          fileScope: { files: ["src/auth.ts"] },
        }),
      },
      ctx,
    );

    await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "1", status: "in_progress", owner: "worker-1" },
      ctx,
    );

    let check = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/auth.ts" },
        ctx,
      ),
    );
    expect(check.reserved).toBe(true);

    await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "1", status: "completed" },
      ctx,
    );

    check = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/auth.ts" },
        ctx,
      ),
    );
    expect(check.reserved).toBe(false);
  });

  test("rejects in_progress when fileScope conflicts with another agent", async () => {
    await createTeam();

    await resvTools.file_reserve.execute(
      {
        teamName: "alpha",
        agentId: "worker-1",
        files: '["src/auth.ts"]',
      },
      ctx,
    );

    await taskTools.task_create.execute(
      {
        teamName: "alpha",
        subject: "Conflicting task",
        description: "also touches auth",
        metadata: JSON.stringify({
          fileScope: { files: ["src/auth.ts"] },
        }),
      },
      ctx,
    );

    const result = await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "1", status: "in_progress", owner: "worker-2" },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("file reservation conflict");
  });

  test("auto-releases files when task deleted", async () => {
    await createTeam();
    await taskTools.task_create.execute(
      {
        teamName: "alpha",
        subject: "Auth feature",
        description: "implement auth",
        metadata: JSON.stringify({
          fileScope: { files: ["src/auth.ts"] },
        }),
      },
      ctx,
    );

    await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "1", status: "in_progress", owner: "worker-1" },
      ctx,
    );

    await taskTools.task_delete.execute(
      { teamName: "alpha", taskId: "1" },
      ctx,
    );

    const check = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/auth.ts" },
        ctx,
      ),
    );
    expect(check.reserved).toBe(false);
  });

  test("task without fileScope starts normally (no reservation)", async () => {
    await createTeam();
    await createTask("alpha", "Simple task");

    const { task } = await updateTask("alpha", "1", { status: "in_progress" });
    expect(task.status).toBe("in_progress");

    const check = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/anything.ts" },
        ctx,
      ),
    );
    expect(check.reserved).toBe(false);
  });
});

// ─── Bug fix: complete with wrong args.owner still releases (C) ─────
describe("reservation release — owner mismatch fix", () => {
  test("complete with different args.owner still releases reservation", async () => {
    await createTeam();
    await taskTools.task_create.execute(
      {
        teamName: "alpha",
        subject: "Auth feature",
        description: "implement auth",
        metadata: JSON.stringify({
          fileScope: { files: ["src/auth.ts"] },
        }),
      },
      ctx,
    );

    // Start with worker-1 as owner
    await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "1", status: "in_progress", owner: "worker-1" },
      ctx,
    );

    // Verify reserved by worker-1
    let check = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/auth.ts" },
        ctx,
      ),
    );
    expect(check.reserved).toBe(true);
    expect(check.holders[0].agentId).toBe("worker-1");

    // Complete but pass a DIFFERENT owner in args — should still release worker-1's reservation
    await taskTools.task_update.execute(
      { teamName: "alpha", taskId: "1", status: "completed", owner: "worker-999" },
      ctx,
    );

    // Must be released (using task.owner=worker-1, not args.owner=worker-999)
    check = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/auth.ts" },
        ctx,
      ),
    );
    expect(check.reserved).toBe(false);
  });
});

// ─── Bug fix: status + metadata in same request auto-reserves (E1) ──
describe("reservation — status + metadata in same request", () => {
  test("in_progress + fileScope metadata in same call auto-reserves", async () => {
    await createTeam();
    // Create task WITHOUT fileScope
    await taskTools.task_create.execute(
      {
        teamName: "alpha",
        subject: "Feature X",
        description: "some work",
      },
      ctx,
    );

    // Set status=in_progress AND metadata.fileScope in the SAME call
    await taskTools.task_update.execute(
      {
        teamName: "alpha",
        taskId: "1",
        status: "in_progress",
        owner: "worker-1",
        metadata: JSON.stringify({
          fileScope: { files: ["src/feature-x.ts"] },
        }),
      },
      ctx,
    );

    // File should be reserved — metadata was merged BEFORE reservation check
    const check = parse(
      await resvTools.file_check.execute(
        { teamName: "alpha", path: "src/feature-x.ts" },
        ctx,
      ),
    );
    expect(check.reserved).toBe(true);
    expect(check.holders[0].agentId).toBe("worker-1");
  });
});
