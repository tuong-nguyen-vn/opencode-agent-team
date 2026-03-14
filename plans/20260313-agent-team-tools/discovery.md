# Discovery Report: Agent Team Tools — Claude Code Parity

## Architecture Snapshot

- **Plugin file**: `plugins/hd-team-tools.ts` (778 lines)
- **Agent defs**: `agent/team-lead.md`, `agent/worker.md`
- **Skill**: `skills/hd-team/SKILL.md` + 5 reference templates
- **Storage**: `.team/{team-name}/` with `tasks/`, `messages/`, `reports/`
- **Runtime**: Bun.js, `@opencode-ai/plugin`

## Claude Code Agent Team Tools (observed from live test v2.1.74)

| # | Tool | Parameters | Behavior |
|---|------|-----------|----------|
| 1 | **TeamCreate** | team_name, description, agent_type | Creates `~/.claude/teams/{name}/config.json` + `inboxes/` |
| 2 | **TeamDelete** | (uses session context) | Removes `teams/{name}/` and `tasks/{name}/` |
| 3 | **SendMessage** | type (message/broadcast/shutdown_request/shutdown_response/plan_approval_response), recipient, content, summary, request_id, approve | Writes to recipient's inbox JSON file |
| 4 | **Agent** | prompt, description, name, team_name, subagent_type, run_in_background, isolation, mode, model, resume | Spawns teammate as separate process |
| 5 | **TaskCreate** | subject, description, activeForm, metadata | Creates `tasks/{name}/{id}.json` |
| 6 | **TaskUpdate** | taskId, status, subject, description, activeForm, owner, addBlocks, addBlockedBy, metadata | Updates task, manages dependencies |
| 7 | **TaskGet** | taskId | Returns single task |
| 8 | **TaskList** | (none) | Returns all tasks with status/owner/deps |
| 9 | **TaskOutput** | task_id, block, timeout | Reads background agent result |

### Claude Code File Structure (observed)

```
~/.claude/teams/{team-name}/
├── config.json          # {name, description, createdAt, leadAgentId, leadSessionId, members[]}
└── inboxes/
    ├── team-lead.json   # [{from, text, summary, timestamp, color, read}]
    ├── agent-1.json
    └── agent-2.json

~/.claude/tasks/{team-name}/
├── .lock                # File locking for task claiming
├── 1.json               # {id, subject, description, activeForm, status, blocks[], blockedBy[]}
└── 2.json
```

### Claude Code Task JSON Schema

```json
{
  "id": "1",
  "subject": "Investigate project structure",
  "description": "Explore the codebase...",
  "activeForm": "Investigating project structure",   // spinner text
  "status": "completed",                             // pending|in_progress|completed
  "blocks": ["3", "4"],                              // task IDs this blocks
  "blockedBy": ["1"],                                // task IDs blocking this
  "owner": "structure-scout"                         // agent that claimed
}
```

### Claude Code Inbox Message Schema

```json
{
  "from": "structure-scout",
  "text": "## Findings...",
  "summary": "Project structure investigation complete",  // 5-10 word preview
  "timestamp": "2026-03-12T17:49:19.156Z",
  "color": "green",
  "read": true
}
```

### Claude Code Config.json Schema

```json
{
  "name": "codebase-research",
  "description": "Quick codebase exploration",
  "createdAt": 1773337716922,
  "leadAgentId": "team-lead@codebase-research",
  "leadSessionId": "b3395283-...",
  "members": [
    {
      "agentId": "team-lead@codebase-research",
      "name": "team-lead",
      "agentType": "team-lead",
      "model": "claude-opus-4-6",
      "tmuxPaneId": "",
      "cwd": "/path/to/project",
      "subscriptions": []
    },
    {
      "agentId": "conventions-reader@codebase-research",
      "name": "conventions-reader",
      "agentType": "Explore",
      "model": "haiku",
      "prompt": "You are conventions-reader...",
      "color": "blue",
      "planModeRequired": false,
      "tmuxPaneId": "%1",
      "backendType": "tmux",
      "isActive": true
    }
  ]
}
```

## Current Plugin Gap Analysis

### What Already Exists (✅)

| Feature | Current | Notes |
|---------|---------|-------|
| Team creation | `team_create`, `team_spawn` | Different schema from CC |
| Team deletion | `team_delete` | Works |
| Task CRUD | `task_create/update/get/list` | Different schema |
| Dependency tracking | `blockedBy[]` + cycle detection | ✅ Solid |
| Auto-unblock | `unblockDependents()` | ✅ Works |
| Messaging | `message_send`, `message_fetch` | Flat files in messages/ |
| Compaction hook | `session.compacting` | ✅ Preserves team state |
| Atomic writes | `writeJsonAtomic()` | ✅ tmp + rename |
| Compound tools | `team_spawn`, `team_complete` | OpenCode-specific shortcuts |

### What Needs to Change (❌ / ⚠️)

| # | Gap | Claude Code Has | Current Plugin | Change Needed |
|---|-----|----------------|---------------|---------------|
| 1 | **TeamCreate schema** | name, description, leadAgentId, leadSessionId, members[] | team_name, template, agents[] | Align to CC schema |
| 2 | **Config has members[]** | Full member info: agentId, model, prompt, color, planModeRequired, backendType, isActive | Just name/role/status | Add full member tracking |
| 3 | **Inbox system** | Per-agent inbox files in `inboxes/` dir, structured messages with summary, color, read flag | Flat message files in `messages/` dir | Switch to per-agent inboxes |
| 4 | **Task schema** | id (integer), subject, description, activeForm, status (pending/in_progress/completed), blocks[], blockedBy[], owner | Generated ID, different status set (pending/blocked/in_progress/completed/cancelled), no blocks[], no activeForm | Align schema: add blocks[], activeForm, use integer IDs |
| 5 | **SendMessage types** | message, broadcast, shutdown_request, shutdown_response, plan_approval_response | message, broadcast, finding, blocker, complete | Align message types |
| 6 | **Task claiming** | File locking (.lock) for race-safe claiming | No explicit claiming mechanism | Add .lock + claim logic |
| 7 | **blocks[] vs blockedBy[]** | Both directions tracked | Only blockedBy[] | Add forward blocks[] tracking |
| 8 | **Team-scoped tasks** | Tasks dir keyed by team-name | Tasks have teamName field but stored in same dir | Already team-scoped (`.team/{name}/tasks/`) ✅ |
| 9 | **No TaskOutput** | Reads background agent result with block/timeout | N/A (workers return via Task tool) | Not needed — OpenCode Task returns directly |
| 10 | **No Agent tool** | Spawns separate processes with full CLI flags | OpenCode Task tool = built-in subagent spawner | Not needed — use built-in Task tool |

## OpenCode Constraints

- Subagents via Task tool = hub-and-spoke (return to parent only)
- Subagents CAN use bash → can read/write files in `.team/`
- Plugin tools only available to primary agents (lead), NOT subagents
- Task tool supports persistent `task_id` for session continuity
- Max practical concurrency: ~4 parallel Task calls
