import type { InboxMessage } from "./types";
import { exists, readJson, writeJsonAtomic } from "./utils";

export async function readInbox(inboxPath: string): Promise<InboxMessage[]> {
  if (!(await exists(inboxPath))) return [];
  return readJson<InboxMessage[]>(inboxPath);
}

export async function appendToInbox(inboxPath: string, message: InboxMessage): Promise<void> {
  const messages = await readInbox(inboxPath);
  messages.push(message);
  await writeJsonAtomic(inboxPath, messages);
}
