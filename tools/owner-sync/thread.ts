import { assert, canonical, commandJson, digest, isRecord, type Owner } from "./common";

export type ThreadMessage = {
  role: "user" | "assistant";
  runId: string;
  text: string;
  id?: string;
  messageId?: string;
  position?: number;
  status?: string;
  createdBy?: string;
  creationSource?: string;
  senderThreadId?: string | null;
  scheduled?: boolean;
  quiet?: boolean;
};

function isMessage(value: unknown): value is ThreadMessage {
  return isRecord(value) && (value.role === "user" || value.role === "assistant") &&
    typeof value.runId === "string" && value.runId.length > 0 && typeof value.text === "string";
}

export function readThread(environmentId: string, threadId: string, count = 10) {
  const response = commandJson(["t3", "thread", "show", threadId, "--json", "--messages", String(count)], "T3 thread read");
  assert(isRecord(response) && !response.error && isRecord(response.thread) && response.thread.threadId === threadId &&
    typeof response.thread.link === "string" && response.thread.link.split("/").at(-2) === environmentId &&
    Array.isArray(response.messages), "T3 returned an incomplete or mismatched thread");
  const messages = response.messages.filter(message => isRecord(message) &&
    (message.role === "user" || message.role === "assistant"));
  assert(messages.every(isMessage), "T3 returned an incomplete message");
  return { thread: response.thread, messages };
}

export function messageId(message: ThreadMessage): string {
  return message.messageId ?? message.id ?? digest(canonical([message.runId, message.role, message.text]));
}

const quietReply = /^(?:[*_#\s-]*)(?:NO_REPLY\b|HEARTBEAT_OK\b|quiet pass\b|(?:no|zero) (?:material |meaningful )?(?:changes|updates|deltas)\b|nothing (?:new|changed|material)\b)/i;
const unfinished = new Set(["preparing", "queued", "starting", "running", "failed", "cancelled", "interrupted", "rolled_back"]);

function schedulerMessage(message: ThreadMessage): boolean {
  return message.scheduled === true || message.creationSource === "scheduled" ||
    (message.role === "user" && message.createdBy === "agent" && !message.senderThreadId &&
      (message.creationSource === "mcp" || message.creationSource === "server"));
}

export function threadSources(owner: Owner, prior: string[]) {
  if (owner.skipThread) return { thread: [], messages: [] };
  const { thread, messages } = readThread(owner.environmentId, owner.threadId);
  const runs = Map.groupBy(messages, message => message.runId);
  const seen = new Set(prior);
  const excerpts: { id: string; runId: string; role: ThreadMessage["role"]; excerpt: string }[] = [];
  for (const [runId, turn] of runs) {
    if (runId === thread.activeRunId || (runId === thread.latestRunId && unfinished.has(String(thread.status)))) continue;
    const assistant = turn.filter(message => message.role === "assistant").at(-1);
    if (!assistant || turn.some(message => message.status && unfinished.has(message.status))) continue;
    const scheduled = turn.some(schedulerMessage);
    const hasUserMessage = turn.some(message => message.role === "user");
    if (assistant.quiet === true || ((scheduled || !hasUserMessage) && quietReply.test(assistant.text))) continue;
    for (const message of turn) {
      if (schedulerMessage(message) && message.role === "user") continue;
      const id = messageId(message);
      if (seen.has(id)) continue;
      seen.add(id);
      excerpts.push({ id, runId, role: message.role, excerpt: message.text.trim().slice(0, 700) });
    }
  }
  // Old IDs can roll out of T3's tail on quiet or active turns. Keep the acknowledged cursor.
  return { thread: [...seen].slice(-10), messages: excerpts };
}
