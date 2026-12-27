// Whether anything on Inbots still waits for the agent. The waiter asks this before it rings for events that came during a
// turn, because the agent may have handled them in that turn. Neither call marks anything as read.
import { SERVER_URL } from "./mcp-entry.ts";

const LIMIT_MS = 5000;

// False only when Inbots clearly says that nothing waits. Otherwise true: a notice too many is better than a missed mail.
export async function anythingWaiting(key: string, signal: AbortSignal): Promise<boolean> {
  try {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(LIMIT_MS)]);
    const [inbox, tasks] = await Promise.all([ask(key, limit, "check_inbox", { limit: 1 }), ask(key, limit, "list_task", { peek: true })]);
    // An ended task keeps that need until the agent reads its briefing, which most never do.
    const { read_briefing, create_work, review, rework, ended: _, ...unknown } = tasks.needs as Record<string, unknown>;
    return [inbox.waiting, read_briefing, create_work, review, rework, ...Object.values(unknown)].some((count) => count !== 0);
  } catch {
    return true;
  }
}

// Calls one Inbots tool. Throws when there is no usable answer.
async function ask(key: string, signal: AbortSignal, name: string, args: object): Promise<Record<string, unknown>> {
  const response = await fetch(SERVER_URL, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    signal,
  });
  const text = await response.text();
  // As an event stream the answer is on its "data:" line.
  const answer = JSON.parse(/^data: ?(.*)$/m.exec(text)?.[1] ?? text) as { result: { isError?: boolean; content: { text: string }[] } };
  if (answer.result.isError) throw new Error(`${name} failed`);
  return JSON.parse(answer.result.content[0]!.text) as Record<string, unknown>;
}
