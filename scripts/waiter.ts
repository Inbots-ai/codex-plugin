// The mail waiter: one process per Codex thread, started by the hooks and detached, because Codex ends everything a hook
// leaves running when its background server restarts, and it restarts for every update. When the folder's agent has
// new events, the waiter puts one line with counts into the session with `codex queue`, which starts a turn.
//
// With several sessions on one agent, only the listener takes events and rings. The others stand by.
import { readFileSync } from "node:fs";
import { anythingWaiting } from "./anything-waiting.ts";
import { hasCurrentKey } from "./chat-key.ts";
import { readFolderAgent, type FolderAgent } from "./folder-agent.ts";
import { keySavedAt } from "./key-file.ts";
import { readProcess, sameProcess, type ProcessId, type ReadProcess } from "./process-info.ts";
import { runProgram } from "./run-program.ts";
import {
  addPending, claimListener, claimThreadLock, clearError, isMe, isSafeId, readError, readListener, readMark, readPending, releaseListener,
  releaseThreadLock, removeMark, removePending, restoreMark, signOfLife, takeListener, writeError, type EventKind, type Mark, type Pending,
} from "./waiter-files.ts";

export const TICK_MS = 1000;
export const CHECK_MS = 5000; // the sign of life, the folder's agent, and whether the listener is gone
export const WAIT_S = 600; // one `inbots agent events --wait`: how long a CLI that hangs can go unnoticed
export const RECHECK_S = 5; // the same after it hung, to see soon whether it works again
export const ANSWER_MS = 60_000; // how much later than its wait it may answer
export const STOP_LIMIT_MS = 5000; // for a stopped CLI to end. One stuck on a disk can outlive even a forced stop.
export const RETRY_MS = 60_000; // after a command fails
export const HOLD_MS = 10 * 60_000; // no second ring before the turn ends, or this long: Stop doesn't run after an interrupted turn
export const QUEUE_LIMIT_MS = 60_000;
export const CLOSE_MS = 5 * 60_000; // the longest Codex's server takes to shut down
export const GIVE_WAY_MS = 15_000; // after a restart, open sessions go first
export const SELF_LIMIT_MS = 60_000; // PowerShell's first start on Windows can take over 5 s, and nobody waits for us
export const REPLACE_MS = 15_000; // for a waiter of another plugin version to stop

export type WaiterDeps = {
  pid: number;
  env: NodeJS.ProcessEnv;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  run: typeof runProgram;
  anythingWaiting: typeof anythingWaiting;
  readAgent: (cwd: string) => FolderAgent;
  keySavedAt: typeof keySavedAt;
  read: ReadProcess;
  kill: (pid: number) => void;
  stop: AbortSignal;
};
// newest: a session that just started, was reopened or was cleared started this waiter.
export type WaiterArgs = { agentId: string; thread: string; cwd: string; newest: boolean; pluginVersion: string };

export async function runWaiter({ agentId, thread, cwd, newest, pluginVersion }: WaiterArgs, d: WaiterDeps): Promise<void> {
  const self = d.read(d.pid, SELF_LIMIT_MS);
  if (typeof self === "string") return writeError(agentId, "the waiter couldn't read its own start time, so it can't run here");
  const me: ProcessId = { pid: d.pid, startedAt: self.startedAt };

  let agent = d.readAgent(cwd);
  const markBefore = readMark(agentId, thread);
  if (!isOurs(agent) || !(await lockThread(agent.folder))) return;
  restoreMark(agentId, thread, markBefore);
  let key = agent.kind === "ok" ? agent.key : undefined;

  // What `inbots agent events` is doing. It takes events off the disk, so nothing it prints may be lost.
  let events: { since: number; stop: AbortController; done: Promise<void>; checksLeft: number; stoppedAt?: number } | undefined;
  let hung = false; // the last call never answered
  let eventsRetryAt = 0;
  let queueRetryAt = 0;
  let heldUntil = 0;
  let heldBack = false; // events came during the turn of our notice, so the agent may have handled them in it
  let lastMark: string | undefined;
  // The newest session becomes the listener: when it starts this waiter, or later starts again under it.
  let takesOver = newest;
  let lastStart = readMark(agentId, thread)?.start;
  let ended: { since: number; server?: ProcessId; goneAt?: number; rungFor?: Pending[] } | undefined;
  let checkedAt = -Infinity;
  const errors = new Map<"agent" | "events" | "delivery" | "queue", { why: string; since: Date }>();

  try {
    while (!d.stop.aborted) {
      const checks = d.now() - checkedAt >= CHECK_MS;
      if (checks) {
        checkedAt = d.now();
        signOfLife(agentId, thread);
        if (!(await checkAgent())) return;
        // Counted in checks, not by the clock: while the computer sleeps, the CLI can't answer either.
        if (events !== undefined && --events.checksLeft === 0) {
          noAnswer();
          events.stop.abort();
        }
        if (events !== undefined && !hung && d.now() - events.since >= CHECK_MS) works("events"); // still waiting
        else showError(false);
      }
      // Before the mark, because Stop ends the hold: an event can come just before it, after our last look.
      // An ended session keeps the events it already rang for, so there they say nothing.
      if (ended === undefined && d.now() < heldUntil && readPending(agentId).length > 0) heldBack = true;
      const mark = readMark(agentId, thread);
      onMark(mark);
      if (ended !== undefined ? await sessionIsOver(ended, checks) : false) return;
      if (ended === undefined && agent.kind === "ok") {
        // Without working tools the chat could do nothing with the mail. It stays on disk for the next chat. After a Codex
        // restart (`ended`) the tools are loaded anew, and no hook has said so yet.
        if (hasCurrentKey(mark, thread, d.keySavedAt(agent.folder)) === false) releaseListener(agentId, me);
        else becomeListener(checks);
      }
      if (isListener() && agent.kind === "ok") {
        // After the one notice of an ended session, events stay on disk for the next one.
        if (events === undefined && ended?.rungFor === undefined && d.now() >= eventsRetryAt) startEvents(agent.key);
        else if (events?.stop.signal.aborted) noAnswer(); // it was stopped, and is still there
        await ring();
      } else {
        await stopEvents();
        for (const source of ["events", "delivery", "queue"] as const) setError(source, undefined); // the listener's concern
      }
      await d.sleep(TICK_MS);
    }
  } finally {
    await stopEvents();
    releaseListener(agentId, me);
    removeMark(agentId, thread);
    errors.clear();
    showError(false);
    releaseThreadLock(agentId, thread, me);
  }

  // One waiter per thread. One from another plugin version is replaced, so an update doesn't leave old code running.
  async function lockThread(folder: string): Promise<boolean> {
    const deadline = d.now() + REPLACE_MS;
    let asked = false;
    for (;;) {
      const held = claimThreadLock(agentId, thread, { ...me, folder, pluginVersion }, d.read);
      if (held === undefined) return true;
      if (held.pluginVersion === pluginVersion || d.now() >= deadline || d.stop.aborted) return false;
      if (!asked && sameProcess(held, d.read) === "same") d.kill(held.pid);
      asked = true;
      await d.sleep(TICK_MS);
    }
  }

  // The folder can be disconnected, or get another agent or a new key, while we run. False: it's no longer our agent's.
  async function checkAgent(): Promise<boolean> {
    agent = d.readAgent(cwd);
    if (agent.kind === "unreadable") setError("agent", `${agent.path}: ${agent.why}`);
    else if (!isOurs(agent)) return false;
    else setError("agent", agent.kind === "ok" ? undefined : "the Inbots entry in .codex/config.toml is missing or was changed, so this session has no Inbots tools");
    if (agent.kind !== "ok") {
      await stopEvents();
      releaseListener(agentId, me);
    } else if (agent.key !== key) {
      key = agent.key;
      await stopEvents();
      setError("delivery", undefined); // it was about the old key
    }
    return true;
  }

  function isOurs(found: FolderAgent): found is Extract<FolderAgent, { agentId: string }> {
    return (found.kind === "ok" || found.kind === "no-mcp-entry") && found.agentId === agentId;
  }

  function onMark(mark: Mark | undefined): void {
    if (mark === undefined || mark.id === lastMark) return;
    lastMark = mark.id;
    if (mark.event === "SessionEnd") {
      const { server, before } = mark;
      // Another server than the last hook's: Codex restarted. The new server opens its sessions by itself, and closes and
      // opens each one again when its terminal reconnects. So this SessionEnd doesn't mean that the session is over.
      const restarted = server !== undefined && before !== undefined && (server.pid !== before.pid || server.startedAt !== before.startedAt);
      const by = server ?? before; // the hook has little time to look up its server; it's nearly always the last hook's
      ended = { since: d.now(), ...(by && { server: by }), ...(restarted && { goneAt: d.now() }) };
      heldUntil = 0; // the turn is over too, and its Stop may never come
      releaseListener(agentId, me);
      return;
    }
    if (ended !== undefined) {
      // The session is back, and its turn is the one our notice started or came after it.
      removePending(agentId, ended.rungFor ?? []);
      ended = undefined;
      heldUntil = 0;
    }
    if (mark.event === "Stop") heldUntil = 0;
    if (mark.start !== lastStart) takesOver = true;
    lastStart = mark.start;
  }

  // SessionEnd looks the same for a closed session and for a Codex restart. After a restart the server that ran the
  // hook is gone, the session is loaded again without any hook running, and we are all it has. True: we can exit.
  async function sessionIsOver(end: NonNullable<typeof ended>, checks: boolean): Promise<boolean> {
    if (end.goneAt === undefined) {
      const over = d.now() - end.since >= CLOSE_MS;
      if (!(checks || over) || end.server === undefined || !["gone", "other"].includes(sameProcess(end.server, d.read))) return over;
      end.goneAt = d.now(); // however late: the computer may have slept
    }
    if (d.now() - end.goneAt < GIVE_WAY_MS || agent.kind !== "ok" || isListener()) return false;
    return claimListener(agentId, { ...me, thread }, d.read) !== undefined;
  }

  function isListener(): boolean {
    return isMe(readListener(agentId), me);
  }

  function becomeListener(checks: boolean): void {
    if (takesOver) {
      if (!isListener()) takeListener(agentId, { ...me, thread });
      takesOver = false;
    } else if (checks) claimListener(agentId, { ...me, thread }, d.read);
  }

  function startEvents(key: string): void {
    const stop = new AbortController();
    const wait = hung ? RECHECK_S : WAIT_S;
    const checksLeft = (wait * 1000 + ANSWER_MS) / CHECK_MS;
    let rest = "";
    const onStdout = (chunk: string) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop()!;
      for (const line of lines) if (line.trim() !== "") addPending(agentId, eventKind(line));
    };
    const args = ["agent", "events", "--agent", agentId, "--wait", String(wait), "--while-pid", String(d.pid)];
    const done = d.run("inbots", args, { env: { ...d.env, INBOTS_AGENT_KEY: key }, signal: stop.signal, onStdout })
      .then((result) => {
        if (rest.trim() !== "") addPending(agentId, eventKind(rest));
        if (result.kind === "stopped") return;
        hung = false;
        if (result.kind === "missing") return failed("the inbots command isn't on PATH");
        const said = firstLine(result.stderr);
        if (result.code !== 0) return failed(said ?? `inbots agent events exited with code ${result.code}`);
        works("events");
        // It took events but couldn't mark them delivered. That stays until it can.
        if (result.stdout.trim() !== "") setError("delivery", said);
      })
      .catch((error: unknown) => failed(cause(error)))
      .finally(() => (events = undefined));
    events = { since: d.now(), stop, done, checksLeft };

    function failed(why: string): void {
      setError("events", why);
      eventsRetryAt = d.now() + RETRY_MS;
    }
  }

  // Waits until it has ended, so that what it printed is kept, but not for one that can't end. That one stays in
  // `events`: until it's gone, another would only get stuck as well.
  async function stopEvents(): Promise<void> {
    if (events === undefined) return;
    events.stop.abort();
    events.stoppedAt ??= d.now();
    const left = events.stoppedAt + STOP_LIMIT_MS - d.now();
    if (left > 0) await Promise.race([events.done, d.sleep(left)]);
  }

  function noAnswer(): void {
    hung = true;
    setError("events", "inbots agent events didn't answer in time");
    eventsRetryAt = d.now() + RETRY_MS;
  }

  async function ring(): Promise<void> {
    if (ended?.rungFor !== undefined || d.now() < queueRetryAt || d.now() < heldUntil) return;
    const pending = readPending(agentId);
    if (pending.length === 0) return;
    // The folder may have changed since the last check.
    // ponytail: a takeover while codex queue runs (0.2 s) gives both sessions a notice. Harmless, so there is no lock for it.
    const now = d.readAgent(cwd);
    if (now.kind !== "ok" || now.agentId !== agentId) return;
    // Only then: each question counts as activity of the agent on Inbots, and would hide that its session is dead.
    if (heldBack && pending.every(({ kind }) => kind !== "other")) {
      const waiting = await d.anythingWaiting(now.key, d.stop);
      if (d.stop.aborted || !isListener()) return;
      if (!waiting) {
        heldBack = false;
        return removePending(agentId, pending);
      }
    }
    const why = await queueNotice(notice(pending));
    if (why === undefined) works("queue");
    else {
      setError("queue", why);
      queueRetryAt = d.now() + RETRY_MS;
      return;
    }
    heldUntil = d.now() + HOLD_MS;
    heldBack = false;
    // In an ended session nobody may ever see the notice, so its events also ring in the next session.
    if (ended !== undefined) {
      ended.rungFor = pending;
      await stopEvents();
    } else removePending(agentId, pending);
  }

  // Undefined when it worked.
  async function queueNotice(text: string): Promise<string | undefined> {
    const { INBOTS_AGENT_KEY: _, ...env } = d.env;
    const limit = new AbortController();
    // run() ends when the output closes, which a process that codex leaves behind could prevent. So don't rely on it.
    const late = d.sleep(QUEUE_LIMIT_MS).then(() => {
      limit.abort();
      return "late" as const;
    });
    try {
      const result = await Promise.race([d.run("codex", ["queue", "--thread", thread, "--message", text], { env, signal: limit.signal }), late]);
      if (result === "late" || result.kind === "stopped") return `codex queue didn't finish within ${QUEUE_LIMIT_MS / 1000} s`;
      if (result.kind === "missing") return "the codex command isn't on PATH";
      return result.code === 0 ? undefined : (firstLine(result.stderr) ?? `codex queue exited with code ${result.code}`);
    } catch (error) {
      return cause(error);
    }
  }

  // Keeps the time of the first failure while the cause stays the same.
  function setError(source: Parameters<typeof errors.get>[0], why: string | undefined): void {
    if (errors.get(source)?.why === why) return;
    if (why === undefined) errors.delete(source);
    else errors.set(source, { why, since: new Date(d.now()) });
    showError(false);
  }

  function works(source: "events" | "queue"): void {
    errors.delete(source);
    showError(true);
  }

  // The agent's waiters share one error file. The error of another live waiter stays. One whose waiter is gone, or that
  // came from a failed start, goes when this waiter has an error of its own, or when mail works here.
  function showError(working: boolean): void {
    const mine = [...errors.values()][0];
    const shown = readError(agentId);
    const ours = isMe(shown?.by, me);
    if (shown?.by !== undefined && !ours && ["same", "cant-read"].includes(sameProcess(shown.by, d.read))) return;
    if (mine === undefined) {
      if (shown !== undefined && (ours || working)) clearError(agentId);
    } else if (!ours || shown?.since !== mine.since.toISOString()) writeError(agentId, mine.why, mine.since, me);
  }
}

// Counts only: nothing a sender wrote may reach the session as if the user had typed it.
export function notice(pending: Pending[]): string {
  const count = (kind: EventKind, noun: string) => {
    const n = pending.filter((event) => event.kind === kind).length;
    return n === 0 ? [] : [`${n} ${noun}${n === 1 ? "" : "s"}`];
  };
  const counts = [...count("message", "message"), ...count("task", "task update"), ...count("other", "other update")];
  return `[Inbots plugin] New mail: ${counts.join(", ")}. Call check_inbox and list_task.`;
}

function eventKind(line: string): EventKind {
  try {
    const event = (JSON.parse(line) as { event?: unknown } | null)?.event;
    if (event === "message.created") return "message";
    return typeof event === "string" && event.startsWith("task.") ? "task" : "other";
  } catch {
    return "other";
  }
}

function firstLine(text: string): string | undefined {
  return text.split("\n").find((line) => line.trim() !== "")?.trim();
}

function cause(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function pluginVersion(): string {
  return (JSON.parse(readFileSync(new URL("../.codex-plugin/plugin.json", import.meta.url), "utf8")) as { version: string }).version;
}

export async function main([agentId, thread, cwd, startedBy]: string[]): Promise<void> {
  if (!isSafeId(agentId) || !isSafeId(thread) || cwd === undefined) return;
  const stop = new AbortController();
  process.on("SIGTERM", () => stop.abort());
  process.on("SIGINT", () => stop.abort());
  try {
    await runWaiter({ agentId, thread, cwd, newest: startedBy === "newest", pluginVersion: pluginVersion() }, {
      pid: process.pid,
      env: process.env,
      now: Date.now,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      run: runProgram,
      anythingWaiting,
      readAgent: readFolderAgent,
      keySavedAt,
      read: readProcess,
      kill: (pid) => void process.kill(pid, "SIGTERM"),
      stop: stop.signal,
    });
  } catch (error) {
    writeError(agentId, cause(error)); // the next hook starts another waiter
  }
  process.exit(); // the time limit of a finished `codex queue` may still be running
}
