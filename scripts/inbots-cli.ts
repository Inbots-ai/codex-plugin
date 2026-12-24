// Runs the user's Inbots CLI and reads its --json answers. An answer can hold a new key, so what can't be read is
// never quoted.
import { runProgram } from "./run-program.ts";

const OLDEST = "0.1.2";
const INSTALL = `In a terminal run: npm install -g @inbots/cli@${OLDEST}`;
const SIGN_IN = "In a terminal run: inbots auth login";

// `reason` is the CLI's own word, or "no-answer" when it said nothing we understand.
export type CliAnswer = { ok: true; data: Record<string, unknown> | unknown[] } | { ok: false; reason: string; message: string };

export async function inbots(...args: string[]): Promise<CliAnswer> {
  const none = { ok: false, reason: "no-answer", message: "The Inbots CLI gave no answer that this plugin understands." } as const;
  const result = await runProgram("inbots", [...args, "--json"]);
  if (result.kind !== "exited") return none;
  const answer = parse(result.code === 0 ? result.stdout : result.stderr);
  if (typeof answer !== "object" || answer === null) return none;
  if (result.code === 0) return { ok: true, data: answer as Record<string, unknown> | unknown[] };
  const { reason, message } = answer as Record<string, unknown>;
  if (typeof reason !== "string" || typeof message !== "string") return none;
  const sentence = /[.!?]$/.test(message) ? message : `${message}.`; // Inbots' own words may have no full stop
  const needsSignIn = ["not_signed_in", "sign_in_unreadable", "sign_in_invalid"].includes(reason);
  return { ok: false, reason, message: needsSignIn ? `${sentence} ${SIGN_IN}` : sentence };
}

export type NewAgent = { id: string; name: string; workspace: string; key: string; listens: boolean };

// The answer of `agent setup` and `agent create`. Undefined when a part is missing; `key` must fit in a header.
export function readAgent(data: unknown): NewAgent | undefined {
  const { agent, apiKey, webhook } = data as { agent?: { id?: unknown; username?: unknown; workspace?: { name?: unknown } }; apiKey?: unknown; webhook?: unknown };
  if (typeof agent?.id !== "string" || typeof agent.username !== "string" || typeof apiKey !== "string" || !/^[\x21-\x7e]+$/.test(apiKey)) return undefined;
  return { id: agent.id, name: agent.username, workspace: String(agent.workspace?.name ?? "?"), key: apiKey, listens: webhook === "on" };
}

export type Version = { kind: "ok" | "old"; version: string } | { kind: "missing" } | { kind: "unknown" };

export async function programVersion(name: "inbots" | "codex", oldest: string): Promise<Version> {
  const result = await runProgram(name, ["--version"], { signal: AbortSignal.timeout(10_000) });
  if (result.kind === "missing") return result;
  const version = result.kind === "exited" ? /\d+\.\d+\.\d+/.exec(result.stdout)?.[0] : undefined;
  if (version === undefined) return { kind: "unknown" };
  return { kind: version.localeCompare(oldest, "en", { numeric: true }) < 0 ? "old" : "ok", version };
}

export const cliVersion = () => programVersion("inbots", OLDEST);

// What is wrong with the CLI, and what to do. An unknown version is let through: the next command will tell.
export function cliProblem(version: Version): string | undefined {
  if (version.kind === "missing") return `The Inbots CLI isn't installed. ${INSTALL}`;
  if (version.kind === "old") return `The Inbots CLI here is ${version.version}; the plugin needs ${OLDEST} or newer. ${INSTALL}`;
  return undefined;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
