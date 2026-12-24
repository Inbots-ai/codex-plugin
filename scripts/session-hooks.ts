// The Stop and SessionEnd hooks. They leave a mark for the thread's waiter and print nothing. They never fail: an
// error here must not disturb the session, and the next hook gets another chance.
import { readFolderAgent } from "./folder-agent.ts";
import { findCodex } from "./process-info.ts";
import { isOneShot, readHookInput, startWaiter } from "./start-waiter.ts";
import { readThreadLock, writeMark } from "./waiter-files.ts";

const CODEX_LIMIT_MS = 1500; // Codex gives SessionEnd 3 s in all

export function turnEnded(): void {
  quietly(() => {
    const input = readHookInput();
    if (input === undefined) return;
    const agent = readFolderAgent(input.cwd);
    if (agent.kind !== "ok" && agent.kind !== "no-mcp-entry") return;
    if (isOneShot(findCodex(process.ppid, CODEX_LIMIT_MS), input.transcript)) return;
    writeMark(agent.agentId, input.thread, "Stop");
    startWaiter(agent.agentId, input, false);
  });
}

export function sessionEnded(): void {
  quietly(() => {
    const input = readHookInput();
    if (input === undefined) return;
    const agent = readFolderAgent(input.cwd);
    if (agent.kind !== "ok" && agent.kind !== "no-mcp-entry") return;
    if (readThreadLock(agent.agentId, input.thread) === undefined) return; // nobody to tell
    const codex = findCodex(process.ppid, CODEX_LIMIT_MS);
    if (isOneShot(codex, input.transcript)) return;
    writeMark(agent.agentId, input.thread, "SessionEnd", codex && { server: { pid: codex.pid, startedAt: codex.startedAt } });
  });
}

function quietly(hook: () => void): void {
  try {
    hook();
  } catch {
    // ponytail: nobody reads a hook's error here. If this ever hides something, write it where status can show it.
  }
}
