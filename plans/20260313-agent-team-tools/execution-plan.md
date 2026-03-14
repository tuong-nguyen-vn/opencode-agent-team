# Execution Plan: Agent Team Tools — Claude Code Parity

## Scope

Single file rewrite: `plugins/hd-team-tools.ts`
All work in one track — sequential beads in the same file.

## Beads (in order)

### Bead 1: Types & Helpers Foundation
**File scope**: `plugins/hd-team-tools.ts` (lines 1-190 approx)

Rewrite the entire types and helpers section:
- New interfaces: `TeamConfig`, `TeamMember`, `Task`, `InboxMessage`, `MessageType`
- Aligned to Claude Code observed schemas
- Helper functions: `exists()`, `writeJsonAtomic()`, `readJson()`, `listJsonFiles()`, `ensureDir()`
- New helpers: `nextTaskId()` (integer auto-increment via `.counter` file)
- Inbox helpers: `readInbox()`, `appendToInbox()` (read/append per-agent inbox arrays)
- Dependency helpers: `hasCycle()`, `unblockDependents()` (updated for bidirectional blocks[]/blockedBy[])
- `getActiveTeamsSummary()` updated for new schema

#### File Locking: `withLock()`

Cơ chế lock file để chống concurrent writes (2 lead sessions cùng project, hoặc Phase 2 multi-process sau này).

**Thiết kế**: wrapper function `withLock(lockPath, fn)` — acquire lock trước, chạy `fn()`, release lock sau.

```typescript
const LOCK_TIMEOUT_MS = 10_000;  // 10s — lock cũ hơn 10s coi như stale
const LOCK_RETRY_MS = 50;        // retry mỗi 50ms
const LOCK_MAX_RETRIES = 100;    // tối đa 5s chờ (50ms × 100)

async function withLock<T>(lockPath: string, fn: () => Promise<T>): Promise<T> {
  // 1. Acquire: tạo .lock file với timestamp
  //    - Nếu .lock tồn tại VÀ < LOCK_TIMEOUT_MS → retry sau LOCK_RETRY_MS
  //    - Nếu .lock tồn tại VÀ > LOCK_TIMEOUT_MS → coi như stale, overwrite
  //    - Nếu .lock không tồn tại → tạo mới
  //    - Nếu hết LOCK_MAX_RETRIES → throw error
  //
  // 2. Execute: chạy fn()
  //
  // 3. Release: xóa .lock file (trong finally block — luôn release dù fn() throw)
}
```

**Lock file format**: plain text chứa epoch timestamp (`Date.now().toString()`)

**Nơi dùng lock**:
- `nextTaskId()` — lock `.team/{name}/tasks/.lock` khi đọc/ghi `.counter`
- `task_update` khi thay đổi `owner` (claiming) — lock `.team/{name}/tasks/.lock`
- `appendToInbox()` — lock `.team/{name}/inboxes/.lock` khi ghi vào inbox

**Nơi KHÔNG cần lock** (đã có `writeJsonAtomic`):
- `team_create` — tạo mới, không concurrent
- `team_delete` — xóa recursive, không cần lock
- `task_get` / `task_list` — read-only
- `message_fetch` — read-only

### Bead 2: team_create
**Behavior**: Creates team directory structure + config.json with lead as first member
- Params: `teamName`, `description`
- Creates: `.team/{name}/config.json`, `.team/{name}/tasks/`, `.team/{name}/inboxes/team-lead.json`, `.team/{name}/reports/`
- Config schema: `{name, description, createdAt, leadAgentId, members: [{team-lead}]}`
- Returns: config JSON

### Bead 3: team_delete
**Behavior**: Remove team directory entirely
- Params: `teamName`
- Removes: `.team/{name}/` recursively
- Returns: success message

### Bead 4: task_create
**Behavior**: Create task with integer auto-increment ID, optional deps ngay khi tạo
- Params: `teamName`, `subject`, `description`, `activeForm?`, `addBlocks?`, `addBlockedBy?`, `metadata?`
- **Wrap trong `withLock(tasksLockPath, ...)`** — lock khi đọc `.counter` → increment → ghi task file + sync deps
- Auto-generates integer ID from `.counter` file
- Nếu `addBlockedBy` có giá trị → set `blockedBy[]` + sync ngược `blocks[]` vào target tasks. Nếu có blocker chưa completed → status = `pending` (task chưa thể claim)
- Nếu `addBlocks` có giá trị → set `blocks[]` + sync ngược `blockedBy[]` vào target tasks
- Nếu không có deps → status = `pending`
- Returns: task JSON

### Bead 5: task_update
**Behavior**: Update task fields, manage dependencies, auto-unblock
- Params: `teamName`, `taskId`, `status?`, `subject?`, `description?`, `activeForm?`, `owner?`, `addBlocks?`, `addBlockedBy?`, `metadata?`
- Status transitions: pending→in_progress, pending→completed, in_progress→completed
- On completion: auto-unblock dependents (remove from blockedBy[], if empty → pending)
- addBlocks: adds to this task's blocks[] AND adds this task to target's blockedBy[]
- addBlockedBy: adds to this task's blockedBy[] AND adds this task to target's blocks[]
- **Toàn bộ logic wrap trong `withLock(tasksLockPath, ...)`** — đảm bảo read-modify-write atomic cho task files + dependency sync
- Returns: `{task, unblocked[]}`

### Bead 6: task_get
**Behavior**: Read single task by ID
- Params: `teamName`, `taskId`
- Returns: task JSON

### Bead 7: task_list
**Behavior**: List all tasks with full details
- Params: `teamName`
- Returns: all tasks sorted by ID (integer sort)

### Bead 8: message_send
**Behavior**: Write to recipient's inbox file (per-agent inbox system)
- Params: `teamName`, `type` (message/broadcast/shutdown_request/shutdown_response/plan_approval_response), `recipient?`, `content`, `summary?`, `requestId?`, `approve?`
- For `message`/`shutdown_request`/`shutdown_response`/`plan_approval_response`: write to `inboxes/{recipient}.json`
- For `broadcast`: write to ALL agent inboxes (from config.members)
- Message schema: `{from, text, summary?, timestamp, color?, read: false}`
- Sender determined from context or explicit param
- **`appendToInbox()` bên trong wrap `withLock(inboxesLockPath, ...)`** — chống 2 writers ghi cùng inbox đồng thời
- Creates inbox file if not exists
- Returns: `{sent: true, recipients: [...]}`

### Bead 9: message_fetch
**Behavior**: Read messages from an agent's inbox
- Params: `teamName`, `agent`, `since?`, `markRead?`
- Reads from `inboxes/{agent}.json`
- Filter by since timestamp if provided
- Optionally mark messages as read
- Returns: messages array

### Bead 10: team_status & team_list + Compaction Hook
- `team_status(teamName)`: config + task summary + message count + reports + isComplete flag
- `team_list()`: all teams with basic info
- Updated compaction hook for new schema
- Plugin export wiring all tools together

## Dependencies

```
Bead 1 (Types/Helpers)
  ├→ Bead 2 (team_create)
  ├→ Bead 3 (team_delete)
  ├→ Bead 4 (task_create) → Bead 5 (task_update)
  ├→ Bead 6 (task_get)
  ├→ Bead 7 (task_list)
  ├→ Bead 8 (message_send)
  ├→ Bead 9 (message_fetch)
  └→ Bead 10 (team_status/team_list/hook/export)
```

Bead 1 is foundation. Beads 2-9 depend on Bead 1 but are independent of each other. Bead 10 depends on all.

## Implementation Strategy

Since all beads are in a single file, execute sequentially top-to-bottom:
1. Write Types & Helpers (clear the file, start fresh)
2. Add tools one by one
3. Wire up plugin export + hook at the end
4. Verify no syntax errors
