# Approach: Agent Team Tools — Claude Code Parity

## Strategy

**Rewrite `hd-team-tools.ts` to align tool interfaces, data schemas, and file structures with Claude Code Agent Teams**, while adapting for OpenCode's hub-and-spoke subagent model.

### Key Decisions

1. **Drop compound tools** (`team_spawn`, `team_complete`) — replace with CC-aligned individual tools
2. **Align all schemas** to match observed Claude Code JSON structures  
3. **Per-agent inbox system** instead of flat message files
4. **Integer task IDs** (auto-incrementing) instead of generated hash IDs
5. **Bidirectional dependency tracking**: both `blocks[]` and `blockedBy[]`
6. **File locking** for task claiming
7. **Keep `team_status` and `team_list`** — useful additions even if CC doesn't expose them as explicit tools
8. **No Agent tool needed** — OpenCode's built-in Task tool handles subagent spawning
9. **No TaskOutput needed** — OpenCode's Task tool returns results directly

## Tool Mapping: 9 CC Tools → OpenCode Plugin

| # | CC Tool | OpenCode Plugin Tool | Notes |
|---|---------|---------------------|-------|
| 1 | TeamCreate | `team_create` | Rewrite: CC-aligned config schema |
| 2 | TeamDelete | `team_delete` | Minor: clean both teams/ and tasks/ paths |
| 3 | SendMessage | `message_send` | Rewrite: per-agent inboxes, CC message types |
| 4 | Agent | *(built-in Task tool)* | No plugin needed — skill guides lead to use Task |
| 5 | TaskCreate | `task_create` | Rewrite: integer IDs, blocks[], activeForm |
| 6 | TaskUpdate | `task_update` | Rewrite: addBlocks/addBlockedBy, activeForm, metadata |
| 7 | TaskGet | `task_get` | Minor alignment |
| 8 | TaskList | `task_list` | Minor alignment |
| 9 | TaskOutput | *(built-in Task return)* | No plugin needed |

**Bonus tools to keep**: `team_status`, `team_list` (useful for lead orchestration)

## File Structure Change

### Before (current)
```
.team/{team-name}/
├── config.json
├── tasks/{hash-id}.json
├── messages/{hash-id}.json
└── reports/{name}-report.md
```

### After (CC-aligned)
```
.team/{team-name}/
├── config.json              # CC-aligned: name, description, createdAt, leadAgentId, members[]
├── tasks/
│   ├── .lock                # File locking for claiming
│   ├── .counter             # Auto-increment counter for integer IDs
│   ├── 1.json               # CC-aligned task schema
│   └── 2.json
├── inboxes/
│   ├── team-lead.json       # [{from, text, summary, timestamp, color, read}]
│   ├── agent-1.json
│   └── agent-2.json
└── reports/
    └── {owner}-{taskId}-report.md
```

## Schema Changes

### config.json
```typescript
interface TeamConfig {
  name: string;
  description: string;
  createdAt: number;              // epoch ms
  leadAgentId: string;            // "team-lead@{team-name}"
  members: TeamMember[];
}

interface TeamMember {
  agentId: string;                // "{name}@{team-name}"
  name: string;
  agentType: string;              // "team-lead" | "Explore" | "general" | custom
  model: string;
  prompt?: string;                // spawn prompt (for teammates, not lead)
  color?: string;
  planModeRequired: boolean;
  joinedAt: number;               // epoch ms
  cwd: string;
  isActive: boolean;
  taskSessionId?: string;         // OpenCode Task tool session ID for resume
}
```

### Task JSON
```typescript
interface Task {
  id: string;                     // integer as string: "1", "2", "3"
  subject: string;
  description: string;
  activeForm?: string;            // spinner text when in_progress
  status: "pending" | "in_progress" | "completed";
  blocks: string[];               // forward: task IDs this task blocks
  blockedBy: string[];            // backward: task IDs blocking this
  owner?: string;                 // agent name that claimed
  metadata?: Record<string, unknown>;
}
```

### Inbox Message
```typescript
interface InboxMessage {
  from: string;
  text: string;
  summary?: string;               // 5-10 word preview
  timestamp: string;              // ISO
  color?: string;
  read: boolean;
}
```

### SendMessage Types
```typescript
type MessageType = 
  | "message"                     // direct message to one agent
  | "broadcast"                   // to all agents
  | "shutdown_request"            // ask agent to shut down
  | "shutdown_response"           // agent responds to shutdown
  | "plan_approval_response";     // lead approves/rejects plan
```

## Risk Assessment

| Component | Risk | Reason |
|-----------|------|--------|
| Schema migration | LOW | Clean rewrite, no backward compat needed |
| Per-agent inbox | LOW | Simple JSON array per file |
| Integer ID generation | LOW | Counter file + atomic increment |
| Bidirectional deps | MEDIUM | Must keep blocks[] and blockedBy[] in sync |
| File locking | MEDIUM | Need to handle concurrent claims correctly |
| SendMessage types | LOW | Enum change, straightforward |
| Compaction hook | LOW | Already exists, just update team summary format |

## Implementation Approach

Single-file rewrite of `plugins/hd-team-tools.ts`:

1. **Types section**: New interfaces aligned to CC
2. **Helpers section**: Updated helpers for new file structure, integer IDs, inbox I/O, file locking
3. **Tools section**: 8 tools (team_create, team_delete, message_send, message_fetch, task_create, task_update, task_get, task_list) + 2 bonus (team_status, team_list)
4. **Hooks section**: Updated compaction hook
