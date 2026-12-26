// main.mjs status: this folder's connection, line by line. It changes nothing. In Codex's sandbox the network and other
// processes are hidden, so what can't be seen there is "couldn't check", never "not running".
import { join } from "node:path";
import { readAgentState, type AgentState } from "./agent-state.ts";
import { runCommand, terminalCommand } from "./command.ts";
import { codexLoadsEntry, refuseUnreadable } from "./connect-folder.ts";
import { readFolderAgent } from "./folder-agent.ts";
import { readHookTrust, type HookTrust } from "./hook-trust.ts";
import { cliProblem, cliVersion, programVersion, type Version } from "./inbots-cli.ts";
import { keySavedAt, type Marker } from "./key-file.ts";
import { findLeftovers } from "./leftovers.ts";
import { reachesListener } from "./listener-address.ts";
import { ENTRY } from "./mcp-entry.ts";
import { findCodexApp } from "./process-info.ts";
import { readiness, type Facts } from "./readiness.ts";
import { helperIsCurrent } from "./refresh-helper.ts";
import { readError, readMark, readPending } from "./waiter-files.ts";
import { pluginVersion } from "./waiter.ts";
import { listWaiters, type WaiterStatus } from "./waiters.ts";

const OLDEST_CODEX = "0.180.0"; // the version CI tests
const NO_CHECK = "couldn't check";

export function main(args: string[]): Promise<number> {
  return runCommand("status", args, [], async (_flags, folder) => {
    const agent = readFolderAgent(folder);
    refuseUnreadable(agent);
    if (agent.kind === "none") return console.log(notConnected(folder, agent.connectedAbove));

    const { agentId } = agent;
    const [state, key, loaded, hooks, cli, codex] = await Promise.all([
      readAgentState(agentId, 10_000),
      checkKey(agent.key),
      codexLoadsEntry(folder),
      readHookTrust(folder),
      cliVersion(),
      programVersion("codex", OLDEST_CODEX),
    ]);
    const sandboxed = inSandbox(key !== "unknown");
    const listener = state.kind !== "ok" ? "unknown" : state.listener ? "running" : sandboxed ? "unknown" : "stopped";
    // Without an answer from Inbots this computer may be offline, which says nothing about the address.
    const address = state.kind !== "ok" || state.address === undefined ? "unknown" : (await reachesListener(state.address.url, agentId)) ? "works" : key === "unknown" ? "unknown" : "dead";
    const thread = process.env.CODEX_THREAD_ID;
    const left = findLeftovers(folder); // may be nearer than the connected folder
    const lines: [string, string][] = [
      ["Folder", agent.folder],
      ...(left?.marker === undefined ? [] : [["Unfinished", `in ${left.folder}: ${halfway(left.marker)}`] as [string, string]]),
      ["Agent", agentLine(agentId, state)],
      ["Key", KEY_LINES[key](agentId)],
      ["Tools", agent.kind === "no-mcp-entry" ? `not loaded: the Inbots entry in .codex/config.toml is missing or was changed. Delete what is left of it, then type $inbots:connect ${agentId}.` : toolsLine(loaded)],
      ["Listener", listenerLine(state, sandboxed)],
      ...(listener === "running" ? [["Address", ADDRESS_LINES[address]] as [string, string]] : []),
      ["Waiting", waitingLine(agentId, state)],
      ["Hooks", HOOK_LINES[hooks]],
      ...waiterLines(agentId, agent.folder, sandboxed),
      ["Inbots CLI", cliLine(cli)],
      ["Codex", codexLine(codex)],
      ...(helperIsCurrent() ? [] : [["Helper", "an older copy is in use, or none. It's replaced at the next session's first prompt."] as [string, string]]),
    ];
    const end = readiness({
      agentId,
      config: join(agent.folder, ".codex", "config.toml"),
      app: findCodexApp(),
      cliProblem: cliProblem(cli),
      key,
      tools: agent.kind === "no-mcp-entry" ? "no-entry" : loaded === undefined ? "unknown" : loaded ? "loaded" : "not-loaded",
      agent: state.kind,
      listener,
      address,
      listensOn: state.kind === "ok" ? state.address : undefined,
      hooks,
      currentKey: hasCurrentKey(agentId, agent.folder, thread),
      thread,
      wakes: wokenChat(agentId, thread, sandboxed),
      waitingFails: readError(agentId)?.cause,
      command: terminalCommand("status", "--folder", folder),
    });
    console.log(`${lines.map(([name, text]) => `${`${name}:`.padEnd(12)}${text}`).join("\n")}\n\n${end}`);
  });
}

function notConnected(folder: string, above: string | undefined): string {
  const left = findLeftovers(folder);
  if (left?.marker !== undefined) return `${left.folder} isn't connected to an Inbots agent. ${halfway(left.marker)}`;
  if (left !== undefined) return `${left.folder} has the Inbots server entry but no key. Type $inbots:connect, or $inbots:disconnect to remove the entry.`;
  if (above !== undefined) return `This folder isn't connected to an Inbots agent. ${above} is, but Codex doesn't use its settings here. Open Codex in that folder, or connect this one.`;
  return "This folder isn't connected to an Inbots agent. Type $inbots:connect, or $inbots:create for a new agent.";
}

function halfway(marker: Marker): string {
  if (marker.doing === "connect") return `A connect to agent ${marker.agentId} stopped halfway. The agent's old key may no longer work. Type $inbots:connect ${marker.agentId} to try again.`;
  if (marker.doing === "create") return `Creating ${marker.name} stopped halfway. The agent may exist on Inbots. Type $inbots:connect and look for it. If it isn't there, type $inbots:create again.`;
  return "A connect stopped halfway. Type $inbots:connect, or $inbots:create for a new agent.";
}

function agentLine(agentId: string, state: AgentState): string {
  if (state.kind === "ok") return `${state.name} (${agentId}), workspace ${state.workspace}`;
  if (state.kind === "not-set-up") return `${agentId}, not set up on this computer, so new mail can't wake Codex. In a terminal run: inbots agent setup --agent ${agentId}`;
  return agentId;
}

type KeyState = "works" | "rejected" | "unknown";
const KEY_LINES: Record<KeyState, (agentId: string) => string> = {
  works: () => "works",
  rejected: (agentId) => `no longer works: the agent got a new key somewhere else. Type $inbots:connect ${agentId} to use it here again.`,
  unknown: () => `${NO_CHECK} (no usable answer from Inbots)`,
};

// The first request that Codex itself sends. Inbots answers 401 only to a key it doesn't accept.
async function checkKey(key: string): Promise<KeyState> {
  const url = /^url = "(.*)"$/m.exec(ENTRY)![1]!;
  const params = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "inbots-codex-plugin", version: "0" } };
  try {
    const { status } = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params }),
      signal: AbortSignal.timeout(5000),
    });
    return status === 401 ? "rejected" : status === 200 ? "works" : "unknown";
  } catch {
    return "unknown";
  }
}

function toolsLine(loaded: boolean | undefined): string {
  if (loaded === undefined) return NO_CHECK;
  return loaded ? "Codex loads them in this folder" : "not loaded. Start Codex in this folder and trust it.";
}

// Codex sets the second variable for commands it runs outside the sandbox too. If Inbots answered, there is network, so
// it isn't true there. The first, only on macOS, is right, also for a sandbox with network access.
const inSandbox = (online: boolean) => Boolean(process.env.CODEX_SANDBOX || (process.env.CODEX_SANDBOX_NETWORK_DISABLED && !online));

function listenerLine(state: AgentState, sandboxed: boolean): string {
  if (state.kind === "not-set-up") return `${NO_CHECK}: the agent isn't set up on this computer`;
  if (state.kind !== "ok") return state.kind === "unreadable" ? `${NO_CHECK}: ${state.why}` : NO_CHECK;
  if (state.listener) return "running";
  return sandboxed ? `${NO_CHECK} from here. Run status in a terminal.` : "not running. In a terminal run: inbots listen --url <your public URL>";
}

const ADDRESS_LINES: Record<Facts["address"], string> = {
  works: "reaches a listener",
  dead: "doesn't reach the listener",
  unknown: NO_CHECK,
};

const HOOK_LINES: Record<HookTrust, string> = {
  approved: "approved",
  "not-approved": "not approved",
  changed: "changed since you approved them",
  off: "switched off",
  unknown: NO_CHECK,
};

// A chat loads its tools, with the key, when it starts or is opened again. Its id begins with the time it started.
// ponytail: Codex may run the hook for a chat that was opened again only at its next prompt. A new key in between looks
// fine here; the time at which Codex opened the chat would tell.
function hasCurrentKey(agentId: string, folder: string, thread: string | undefined): boolean | undefined {
  if (thread === undefined) return true;
  const startedAt = /^[0-9a-f]{8}-[0-9a-f]{4}-7/.test(thread) ? Number.parseInt(thread.slice(0, 13).replace("-", ""), 16) : undefined;
  const loadedAt = readMark(agentId, thread)?.reopenedAt ?? startedAt;
  return loadedAt === undefined ? undefined : loadedAt >= keySavedAt(folder);
}

function wokenChat(agentId: string, thread: string | undefined, sandboxed: boolean): Facts["wakes"] {
  const waiter = listWaiters(agentId).find(({ listening }) => listening);
  if (waiter === undefined) return "none";
  if (waiter.state === "running") return waiter.leftBehind && waiter.thread !== thread ? "closed" : { thread: waiter.thread };
  return waiter.state === "cant-check" || sandboxed ? "unknown" : "none";
}

function waitingLine(agentId: string, state: AgentState): string {
  if (state.kind !== "ok") return NO_CHECK;
  const count = state.waiting + readPending(agentId).length;
  return `${count} event${count === 1 ? "" : "s"} on this computer`;
}

function waiterLines(agentId: string, folder: string, sandboxed: boolean): [string, string][] {
  const waiters = listWaiters(agentId).filter((waiter) => waiter.folder === folder);
  // The first hook of a new version replaces the session's waiter. If none has, Codex may be refusing the new hooks:
  // after an update it doesn't run them until the user approves them, which an open session doesn't offer.
  const updated = waiters.length > 0 && !waiters.some((waiter) => waiter.pluginVersion === pluginVersion());
  const lines = waiters.map((waiter) => waiterLine(waiter, updated, sandboxed));
  if (lines.length === 0) lines.push("not running");
  const error = readError(agentId);
  if (error !== undefined) lines.push(`failing since ${error.since}: ${error.cause}`);
  return lines.map((line) => ["Waiter", line]);
}

function waiterLine({ thread, pid, state, listening, leftBehind }: WaiterStatus, updated: boolean, sandboxed: boolean): string {
  // The sandbox can hide a running process completely.
  if (state === "cant-check" || (state === "not-running" && sandboxed)) return `${NO_CHECK} from here. Run status in a terminal.`;
  if (state === "not-running") return `stopped unexpectedly in thread ${thread}. Send a prompt there to start it again.`;
  if (leftBehind && !listening) return `left behind by a closed session (process ${pid}). It stops when a new session takes over, or when you disconnect.`;
  // It listens although its session ended: Codex restarted or quit. After a restart no hook runs until the next prompt.
  const running = leftBehind ? `running since Codex restarted or quit, and wakes thread ${thread} if it's still open`
    : listening ? `running, and wakes thread ${thread}` : `running in thread ${thread}, standing by`;
  return updated ? `${running}, but it's from before the plugin's update, and new mail can come late. If Codex says "hook approval required", restart it and choose "Trust all and continue".` : running;
}

const cliLine = (version: Version) => cliProblem(version) ?? (version.kind === "ok" ? version.version : NO_CHECK);

function codexLine(version: Version): string {
  if (version.kind === "old") return `${version.version}, older than ${OLDEST_CODEX}, the oldest the plugin is tested with`;
  return version.kind === "ok" ? version.version : version.kind === "missing" ? "not on PATH" : NO_CHECK;
}
