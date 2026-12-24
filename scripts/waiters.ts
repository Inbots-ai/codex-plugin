// The waiters of an agent, for status and disconnect. Both may run in Codex's sandbox, which hides other processes or
// blocks reading them, so the sign of life in the lock counts more than what the process list says.
import { sameProcess } from "./process-info.ts";
import { lastSignOfLife, lockedThreads, readListener, readMark, readThreadLock, releaseListener, releaseThreadLock, removeMark, isMe, type ThreadLock } from "./waiter-files.ts";

const ALIVE_MS = 15_000; // three signs of life
const QUIET_MS = 6_000; // longer than the time between two signs of life
const STOP_MS = 13_000;

export type WaiterStatus = {
  thread: string;
  folder: string;
  pid: number;
  state: "running" | "not-running" | "cant-check";
  listening: boolean;
  pluginVersion: string;
  // Its session has ended. It stops by itself after a close, and stays after Codex quits.
  leftBehind: boolean;
};

export function listWaiters(agentId: string, now = Date.now()): WaiterStatus[] {
  return locks(agentId).map(({ thread, lock }) => ({
    thread,
    folder: lock.folder,
    pid: lock.pid,
    state: stateOf(agentId, thread, lock, now),
    listening: isMe(readListener(agentId), lock),
    pluginVersion: lock.pluginVersion,
    leftBehind: readMark(agentId, thread)?.event === "SessionEnd",
  }));
}

function stateOf(agentId: string, thread: string, lock: ThreadLock, now: number): WaiterStatus["state"] {
  if (now - (lastSignOfLife(agentId, thread) ?? 0) < ALIVE_MS) return "running";
  const found = sameProcess(lock);
  if (found === "cant-read") return "cant-check";
  return found === "same" ? "running" : "not-running";
}

// Stops the waiters of one connected folder; another folder may use the same agent. Only a process whose start time
// matches too is stopped. Returns those that may still run.
export async function stopWaiters(agentId: string, folder: string): Promise<{ thread: string; pid: number }[]> {
  const results = await Promise.all(locks(agentId).filter(({ lock }) => lock.folder === folder).map(async ({ thread, lock }) => {
    let life = lastSignOfLife(agentId, thread) ?? 0;
    let changedAt = life; // when the lock was last seen to change
    if (sameProcess(lock) === "same") {
      try {
        process.kill(lock.pid, "SIGTERM");
      } catch {
        // It just ended, or we may not stop it: the loop below finds out.
      }
    }
    for (const deadline = Date.now() + STOP_MS; ; await new Promise((resolve) => setTimeout(resolve, 500))) {
      if (!isMe(readThreadLock(agentId, thread), lock)) return []; // it cleaned up after itself
      const now = Date.now();
      const latest = lastSignOfLife(agentId, thread) ?? 0;
      if (latest !== life) [life, changedAt] = [latest, now];
      const found = sameProcess(lock);
      // "Gone" is only believed once the signs of life have stopped too.
      if ((found === "gone" || found === "other") && now - changedAt >= QUIET_MS) {
        releaseListener(agentId, lock);
        removeMark(agentId, thread);
        releaseThreadLock(agentId, thread, lock);
        return [];
      }
      if (now >= deadline) return [{ thread, pid: lock.pid }];
    }
  }));
  return results.flat();
}

function locks(agentId: string): { thread: string; lock: ThreadLock }[] {
  return lockedThreads(agentId).flatMap((thread) => {
    const lock = readThreadLock(agentId, thread);
    return lock === undefined ? [] : [{ thread, lock }];
  });
}
