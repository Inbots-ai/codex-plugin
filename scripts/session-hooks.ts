// The Stop and SessionEnd hooks. They leave a mark for the thread's waiter and print nothing. They never fail: an
// error here must not disturb the session, and the next hook gets another chance.
import { readFolderAgent } from "./folder-agent.ts";
import { findCodex } from "./process-info.ts";
import { isOneShot, readHookInput, startWaiter } from "./start-waiter.ts";
import { readMark, readThreadLock, writeMark } from "./waiter-files.ts";

// Codex gives Stop 10 s in all, and SessionEnd 3 s.
const STOP_LIMIT_MS = 3000;
const END_LIMIT_MS = 1500;

export function turnEnded(): void {
  quietly(() => {
    const input = readHookInput();
    if (input === undefined) return;
    const agent = readFolderAgent(input.cwd);
    if (agent.kind !== "ok" && agent.kind !== "no-mcp-entry") return;
    const codex = findCodex(process.ppid, STOP_LIMIT_MS);
    if (isOneShot(codex, input.transcript)) return;
    writeMark(agent.agentId, input.thread, "Stop", { server: codex });
    startWaiter(agent.agentId, input, false);
  });
}

export function sessionEnded(): void {
  quietly(() => {
    const input = readHookInput();
    if (input === undefined) return;
    const agent = readFolderAgent(input.cwd);
    if (agent.kind !== "ok" && agent.kind !== "no-mcp-entry") return;
    const last = readMark(agent.agentId, input.thread);
    if (last === undefined && readThreadLock(agent.agentId, input.thread) === undefined) return; // nobody to tell, or about to start
    const codex = findCodex(process.ppid, END_LIMIT_MS);
    if (codex !== undefined && isOneShot(codex, input.transcript)) { // if unsure, tell the waiter
      // An earlier hook of this run that couldn't look up Codex took it for the session, and left a mark without a server.
      // Codex runs no thread twice at a time, so the session is closed. Not with this run's process: a new one would
      // look like a restart of Codex.
      if (last !== undefined && last.event !== "SessionEnd" && last.server === undefined) writeMark(agent.agentId, input.thread, "SessionEnd");
      return;
    }
    writeMark(agent.agentId, input.thread, "SessionEnd", { server: codex });
  });
}

function quietly(hook: () => void): void {
  try {
    hook();
  } catch {
    // ponytail: nobody reads a hook's error here. If this ever hides something, write it where status can show it.
  }
}
