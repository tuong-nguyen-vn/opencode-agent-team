import { describe, test, expect } from "bun:test";
import { setupTools, parse, ctx, createTeam, msgTools } from "./helpers";

setupTools();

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

    // Fetch with markRead — messages are marked and returned atomically
    const msgs1 = parse(
      await msgTools.message_fetch.execute(
        { teamName: "alpha", agent: "team-lead", markRead: true },
        ctx,
      ),
    );
    expect(msgs1[0].read).toBe(true);

    // Re-fetch — should still be read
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

// ─── Bug fix: message type preserved (A) ────────────────────────────
describe("message type preservation", () => {
  test("message_send stores type and fetch returns it", async () => {
    await createTeam();
    await msgTools.message_send.execute(
      {
        teamName: "alpha",
        type: "shutdown_request",
        recipient: "team-lead",
        content: "shutting down",
        from: "w1",
      },
      ctx,
    );

    const msgs = parse(
      await msgTools.message_fetch.execute(
        { teamName: "alpha", agent: "team-lead" },
        ctx,
      ),
    );
    expect(msgs[0].type).toBe("shutdown_request");
  });

  test("broadcast messages have type broadcast", async () => {
    await createTeam();
    await msgTools.message_send.execute(
      {
        teamName: "alpha",
        type: "broadcast",
        content: "announcement",
        from: "external",
      },
      ctx,
    );

    const msgs = parse(
      await msgTools.message_fetch.execute(
        { teamName: "alpha", agent: "team-lead" },
        ctx,
      ),
    );
    expect(msgs[0].type).toBe("broadcast");
  });

  test("each message type is preserved correctly", async () => {
    await createTeam();
    const types = ["message", "shutdown_request", "shutdown_response", "plan_approval_response"] as const;
    for (const type of types) {
      await msgTools.message_send.execute(
        {
          teamName: "alpha",
          type,
          recipient: "team-lead",
          content: `${type} content`,
          from: "w1",
        },
        ctx,
      );
    }

    const msgs = parse(
      await msgTools.message_fetch.execute(
        { teamName: "alpha", agent: "team-lead" },
        ctx,
      ),
    );
    expect(msgs).toHaveLength(4);
    for (let i = 0; i < types.length; i++) {
      expect(msgs[i].type).toBe(types[i]);
    }
  });
});

// ─── Bug fix: message_fetch path traversal (D) ─────────────────────
describe("message_fetch — path traversal prevention", () => {
  test("rejects agent name with path traversal", async () => {
    await createTeam();
    const result = await msgTools.message_fetch.execute(
      { teamName: "alpha", agent: "../config" },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("not found");
  });

  test("rejects unknown agent name", async () => {
    await createTeam();
    const result = await msgTools.message_fetch.execute(
      { teamName: "alpha", agent: "nonexistent-agent" },
      ctx,
    );
    expect(result).toContain("Error");
    expect(result).toContain("not found");
  });
});
