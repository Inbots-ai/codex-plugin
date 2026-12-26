// What this machine knows about an agent, from `inbots listen status --json`.
import { runProgram } from "./run-program.ts";

export type AgentState =
  | { kind: "ok"; name: string; workspace: string; listener: boolean; address: { url: string; port: number } | undefined; waiting: number }
  | { kind: "not-set-up" } // or its settings are damaged: setting it up again fixes both
  | { kind: "cli-missing" }
  | { kind: "unreadable"; why: string };

type Status = {
  status?: unknown;
  headline?: unknown;
  listener?: { url?: unknown; port?: unknown };
  agents?: { id?: unknown; username?: unknown; workspace?: { name?: unknown }; unread?: unknown; damaged?: unknown }[];
};

export async function readAgentState(agentId: string, timeoutMs: number): Promise<AgentState> {
  let result;
  try {
    result = await runProgram("inbots", ["listen", "status", "--json"], { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    return { kind: "unreadable", why: (error as Error).message };
  }
  if (result.kind === "missing") return { kind: "cli-missing" };
  if (result.kind === "stopped") return { kind: "unreadable", why: `inbots listen status took longer than ${timeoutMs / 1000} s` };
  // Exit 1 with agents means that the listener is stopped. A failure has a headline instead.
  let status: Status | null = null;
  try {
    status = JSON.parse(result.stdout) as Status | null;
  } catch {
    // Handled as a missing status.
  }
  if (!Array.isArray(status?.agents)) {
    return { kind: "unreadable", why: typeof status?.headline === "string" ? status.headline : `inbots listen status exited with code ${result.code}` };
  }
  const agent = status.agents.find((entry) => entry?.id === agentId);
  if (agent === undefined || agent.damaged === true) return { kind: "not-set-up" };
  const { url, port } = status.listener ?? {};
  return {
    kind: "ok",
    name: String(agent.username ?? agentId),
    workspace: String(agent.workspace?.name ?? "?"),
    listener: status.status === "running",
    address: typeof url === "string" && typeof port === "number" ? { url, port } : undefined,
    waiting: typeof agent.unread === "number" ? agent.unread : 0,
  };
}
