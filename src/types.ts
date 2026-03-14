export type TaskStatus = "pending" | "in_progress" | "completed";

export type MessageType =
  | "message"
  | "broadcast"
  | "shutdown_request"
  | "shutdown_response"
  | "plan_approval_response";

export interface TeamConfig {
  name: string;
  description: string;
  createdAt: number;
  leadAgentId: string;
  members: TeamMember[];
}

export interface TeamMember {
  agentId: string;
  name: string;
  agentType: string;
  model: string;
  prompt?: string;
  color?: string;
  planModeRequired: boolean;
  joinedAt: number;
  cwd: string;
  isActive: boolean;
  taskSessionId?: string;
}

export interface Task {
  id: string;
  subject: string;
  description: string;
  activeForm?: string;
  status: TaskStatus;
  blocks: string[];
  blockedBy: string[];
  owner?: string;
  metadata?: Record<string, unknown>;
}

export interface InboxMessage {
  type: MessageType;
  from: string;
  text: string;
  summary?: string;
  timestamp: string;
  color?: string;
  read: boolean;
}

export interface FileReservation {
  id: string;
  agentId: string;
  taskId?: string;
  reason?: string;
  files: string[];
  prefixes: string[];
  createdAt: string;
  expiresAt: string;
}

export interface ReservationStore {
  version: 1;
  updatedAt: string;
  reservations: FileReservation[];
}

export interface ReserveConflict {
  reservationId: string;
  agentId: string;
  taskId?: string;
  reason?: string;
  matchedFile?: string;
  matchedPrefix?: string;
  expiresAt: string;
}

export interface ReserveResult {
  ok: boolean;
  reservationId?: string;
  expiresAt?: string;
  conflicts?: ReserveConflict[];
}

export interface FileCheckResult {
  reserved: boolean;
  canEdit: boolean;
  holders: Array<{
    reservationId: string;
    agentId: string;
    taskId?: string;
    reason?: string;
    expiresAt: string;
    matchedBy: "file" | "prefix";
    value: string;
  }>;
}
