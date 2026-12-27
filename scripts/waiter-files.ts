// Everything the waiters and hooks keep on disk, in ~/.inbots/codex/waiters/. Only this file knows the layout:
//   <agent>.<thread>.lock  one waiter per Codex thread; its modification time is the waiter's sign of life
//   <agent>.lock           the one waiter that listens for the agent's events and rings: the listener
//   <agent>.<thread>.mark  the last hook that ran in the thread
//   <agent>.pending/       one empty file per event that was taken and not yet rung for
//   <agent>.error          the last error
// None of them holds a key, a message, or anything a sender wrote.
import { randomBytes } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sameProcess, type ProcessId, type ReadProcess } from "./process-info.ts";
import { stateDir } from "./state-dir.ts";

export type ThreadLock = ProcessId & { folder: string; pluginVersion: string };
export type ListenerLock = ProcessId & { thread: string };
// The last hook in a thread. `start` is the id of the last SessionStart that made its session the newest one; later
// marks carry it along, so a waiter also learns of a start whose own mark was replaced a moment later.
// `loadedAt`: when Codex loaded the session, with its tools, in ms. That SessionStart saves it.
// `server`: the Codex process that ran the hook, if it could be read. `before`: the one that ran the hook before it.
export type Mark = { id: string; event: "SessionStart" | "Stop" | "SessionEnd"; start?: string; loadedAt?: number; server?: ProcessId; before?: ProcessId };
export type EventKind = "message" | "task" | "other";
export type Pending = { file: string; kind: EventKind };

const dir = () => join(stateDir(), "waiters");
const threadLockPath = (agent: string, thread: string) => join(dir(), `${agent}.${thread}.lock`);
const listenerPath = (agent: string) => join(dir(), `${agent}.lock`);
const markPath = (agent: string, thread: string) => join(dir(), `${agent}.${thread}.mark`);
const pendingDir = (agent: string) => join(dir(), `${agent}.pending`);
const errorPath = (agent: string) => join(dir(), `${agent}.error`);

// Agent and thread ids become file names. No dots, so a name always splits back into its two ids.
export function isSafeId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

// Locks

export function readThreadLock(agent: string, thread: string): ThreadLock | undefined {
  const lock = readJson(threadLockPath(agent, thread));
  return isProcessId(lock) && typeof lock.folder === "string" ? { ...(lock as ThreadLock), pluginVersion: String(lock.pluginVersion) } : undefined;
}

export function readListener(agent: string): ListenerLock | undefined {
  const lock = readJson(listenerPath(agent));
  return isProcessId(lock) && typeof lock.thread === "string" ? (lock as ListenerLock) : undefined;
}

// Undefined when it's ours now, otherwise the waiter that holds it.
export function claimThreadLock(agent: string, thread: string, me: ThreadLock, read?: ReadProcess): ThreadLock | undefined {
  return claim(threadLockPath(agent, thread), me, () => readThreadLock(agent, thread), read);
}

// Only takes a free or stale lock.
export function claimListener(agent: string, me: ListenerLock, read?: ReadProcess): ListenerLock | undefined {
  return claim(listenerPath(agent), me, () => readListener(agent), read);
}

// Takes it from a live listener too, which notices within a second. When two do this at once, the last one wins.
export function takeListener(agent: string, me: ListenerLock): void {
  writeWhole(listenerPath(agent), JSON.stringify(me));
}

export function releaseThreadLock(agent: string, thread: string, me: ProcessId): void {
  if (isMe(readThreadLock(agent, thread), me)) rmSync(threadLockPath(agent, thread), { force: true });
}

export function releaseListener(agent: string, me: ProcessId): void {
  if (isMe(readListener(agent), me)) rmSync(listenerPath(agent), { force: true });
}

export function isMe(lock: ProcessId | undefined, me: ProcessId): boolean {
  return lock !== undefined && lock.pid === me.pid && lock.startedAt === me.startedAt;
}

export function signOfLife(agent: string, thread: string): void {
  try {
    const now = new Date();
    utimesSync(threadLockPath(agent, thread), now, now);
  } catch {
    // Someone removed the lock. Status then shows no waiter, which is all this is for.
  }
}

// When the waiter last gave a sign of life, in ms. Undefined when the lock is gone.
export function lastSignOfLife(agent: string, thread: string): number | undefined {
  return statSync(threadLockPath(agent, thread), { throwIfNoEntry: false })?.mtimeMs;
}

export function lockedThreads(agent: string): string[] {
  return list(dir()).map((name) => name.split(".")).filter((parts) => parts.length === 3 && parts[0] === agent && parts[2] === "lock").map((parts) => parts[1]!);
}

// The lock is written to its own file and linked into place, so nobody reads half of it and two can't both create it.
// ponytail: two waiters that find the same stale lock at once can both remove it. Then both hold it for a moment; the
// listener rechecks its lock every second, and a second waiter for one thread only waits.
function claim<T extends ProcessId>(path: string, me: T, holder: () => T | undefined, read?: ReadProcess): T | undefined {
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${me.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(me));
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        linkSync(tmp, path);
        return undefined;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const held = holder();
      if (held !== undefined) {
        if (isMe(held, me)) return undefined;
        const state = sameProcess(held, read);
        // "cant-read" isn't stale: it may well be running.
        if (state === "same" || state === "cant-read") return held;
      }
      if (attempt === 2) return held ?? me; // others keep creating it: the next try decides
      rmSync(path, { force: true });
    }
  } finally {
    rmSync(tmp, { force: true });
  }
}

// Marks

export function writeMark(agent: string, thread: string, event: Mark["event"], more: { newest?: boolean; loadedAt?: number | undefined; server?: ProcessId | undefined } = {}): void {
  const id = randomBytes(8).toString("hex");
  const last = readMark(agent, thread);
  // Only these two fields: a caller may pass more, such as the command line.
  const server = more.server && { pid: more.server.pid, startedAt: more.server.startedAt };
  const start = more.newest === true ? id : last?.start;
  const loadedAt = more.newest === true ? more.loadedAt : last?.loadedAt;
  writeWhole(markPath(agent, thread), JSON.stringify({ id, event, start, loadedAt, server, before: last?.server ?? last?.before } satisfies { [K in keyof Mark]: Mark[K] | undefined }));
}

export function readMark(agent: string, thread: string): Mark | undefined {
  const mark = readJson(markPath(agent, thread));
  if (typeof mark?.id !== "string" || !["SessionStart", "Stop", "SessionEnd"].includes(mark.event as string)) return undefined;
  return {
    id: mark.id,
    event: mark.event as Mark["event"],
    ...(typeof mark.start === "string" && { start: mark.start }),
    ...(typeof mark.loadedAt === "number" && { loadedAt: mark.loadedAt }),
    ...(isProcessId(mark.server) && { server: mark.server }),
    ...(isProcessId(mark.before) && { before: mark.before }),
  };
}

// After another waiter of the thread stopped and removed the mark. A hook may have written the next one meanwhile.
export function restoreMark(agent: string, thread: string, before: Mark | undefined): void {
  const now = readMark(agent, thread);
  if (before === undefined || now?.start !== undefined) return;
  const { start, loadedAt } = before;
  writeWhole(markPath(agent, thread), JSON.stringify(now === undefined ? before : { ...now, start, loadedAt }));
}

export function removeMark(agent: string, thread: string): void {
  rmSync(markPath(agent, thread), { force: true });
}

// Events waiting for a ring

export function addPending(agent: string, kind: EventKind): void {
  mkdirSync(pendingDir(agent), { recursive: true, mode: 0o700 });
  writeFileSync(join(pendingDir(agent), `${randomBytes(8).toString("hex")}.${kind}`), "");
}

export function readPending(agent: string): Pending[] {
  return list(pendingDir(agent)).map((file) => {
    const kind = file.split(".")[1];
    return { file, kind: kind === "message" || kind === "task" ? kind : "other" };
  });
}

export function removePending(agent: string, pending: Pending[]): void {
  for (const { file } of pending) rmSync(join(pendingDir(agent), file), { force: true });
}

// The last error, and the waiter that has it. Writing it never throws: a full disk must not stop the waiter.

export function writeError(agent: string, cause: string, since = new Date(), by?: ProcessId): void {
  try {
    writeWhole(errorPath(agent), JSON.stringify({ since: since.toISOString(), cause: cause.replace(/\s+/g, " ").trim().slice(0, 200) || "unknown error", by }));
  } catch {
    // Nowhere left to report it.
  }
}

export function readError(agent: string): { since: string; cause: string; by?: ProcessId } | undefined {
  const error = readJson(errorPath(agent));
  if (typeof error?.since !== "string" || typeof error.cause !== "string") return undefined;
  return { since: error.since, cause: error.cause, ...(isProcessId(error.by) && { by: error.by }) };
}

export function clearError(agent: string): void {
  try {
    rmSync(errorPath(agent), { force: true });
  } catch {
    // It stays until the next clear.
  }
}

function writeWhole(path: string, text: string): void {
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function isProcessId(value: unknown): value is ProcessId & Record<string, unknown> {
  const { pid, startedAt } = (value ?? {}) as Record<string, unknown>;
  return Number.isInteger(pid) && (pid as number) > 0 && typeof startedAt === "string";
}

function list(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}
