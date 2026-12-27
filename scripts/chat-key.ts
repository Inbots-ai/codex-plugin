// Whether a chat's Inbots tools work. Codex gives them the folder's key when it loads the chat, so a chat from before the
// folder was connected, or got a new key, needs a new chat. Status says that, and the waiter doesn't wake such a chat.
import type { Mark } from "./waiter-files.ts";

// Undefined when it can't be told.
export function hasCurrentKey(mark: Mark | undefined, thread: string, keySavedAt: number): boolean | undefined {
  // The mark of a session start without a time is from version 0.1.0. That chat may have been opened again since.
  const loadedAt = mark?.loadedAt ?? (mark?.start === undefined ? startedAt(thread) : undefined);
  return loadedAt === undefined ? undefined : loadedAt >= keySavedAt;
}

// When Codex loaded the chat, seen from its SessionStart hook.
// ponytail: for a chat that is opened again, Codex runs the hook only at the next prompt. A new key in between looks fine
// here; the time at which Codex opened the chat would tell.
export const loadedAt = (thread: string, source: string | undefined): number | undefined => (source === "resume" ? Date.now() : startedAt(thread));

// Codex's thread ids are UUIDs of version 7, which begin with the time.
function startedAt(thread: string): number | undefined {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-7/.test(thread) ? Number.parseInt(thread.slice(0, 13).replace("-", ""), 16) : undefined;
}
