// Whether the user has approved the plugin's hooks, as Codex itself says. Without approval Codex skips them, so no waiter
// starts. This only reads: approving is the user's.
import { runProgram } from "./run-program.ts";

// "changed": approved once, and a file of the plugin has changed since. "unknown": no clear answer.
export type HookTrust = "approved" | "not-approved" | "changed" | "off" | "unknown";

type Hook = { pluginId?: unknown; enabled?: unknown; trustStatus?: unknown };

const HOOKS_LIST_ID = 2;

// Starts a Codex server of its own for the question, which doesn't disturb a running Codex.
export async function readHookTrust(folder: string, timeoutMs = 10_000): Promise<HookTrust> {
  const requests = [
    { id: 1, method: "initialize", params: { clientInfo: { name: "inbots-codex-plugin", version: "0" } } },
    { method: "initialized" },
    { id: HOOKS_LIST_ID, method: "hooks/list", params: { cwds: [folder] } },
  ];
  try {
    const result = await runProgram("codex", ["app-server"], {
      cwd: folder,
      signal: AbortSignal.timeout(timeoutMs),
      // The server ends when its input does, also with a question open.
      input: { text: requests.map((request) => `${JSON.stringify(request)}\n`).join(""), closeWhen: (stdout) => hooksIn(stdout) !== undefined },
    });
    return result.kind === "missing" ? "unknown" : judge(hooksIn(result.stdout) ?? []);
  } catch {
    return "unknown";
  }
}

// The hooks in the server's answer; none if it's an error or looks different. Undefined while there is no answer.
function hooksIn(stdout: string): Hook[] | undefined {
  for (const line of stdout.split("\n").slice(0, -1)) { // the last one may not be complete
    const message = parse(line) as { id?: unknown; result?: { data?: unknown } } | null | undefined;
    if (message?.id !== HOOKS_LIST_ID) continue;
    const folders = message.result?.data;
    return Array.isArray(folders) ? folders.flatMap((entry: { hooks?: Hook[] } | null) => entry?.hooks ?? []) : [];
  }
  return undefined;
}

function parse(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

function judge(hooks: Hook[]): HookTrust {
  const ours = hooks.filter(({ pluginId }) => typeof pluginId === "string" && pluginId.startsWith("inbots@"));
  if (ours.length === 0) return "unknown";
  if (ours.some(({ trustStatus }) => trustStatus === "untrusted")) return "not-approved";
  if (ours.some(({ trustStatus }) => trustStatus === "modified")) return "changed";
  if (!ours.every(({ trustStatus }) => trustStatus === "trusted" || trustStatus === "managed")) return "unknown";
  return ours.every(({ enabled }) => enabled === true) ? "approved" : "off";
}
