// What the hooks share: reading Codex's hook input, telling a one-shot run from an open session, starting the waiter.
import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { sameProcess, type ProcessInfo } from "./process-info.ts";
import { pluginVersion } from "./waiter.ts";
import { isSafeId, readThreadLock, writeError } from "./waiter-files.ts";

export type HookInput = { thread: string; cwd: string; transcript: string | undefined; source: string | undefined };

export function readHookInput(): HookInput | undefined {
  const input = JSON.parse(readFileSync(0, "utf8")) as Record<string, unknown>;
  const { session_id: thread, cwd, transcript_path: transcript, source } = input;
  if (!isSafeId(thread) || typeof cwd !== "string") return undefined;
  return { thread, cwd, transcript: typeof transcript === "string" ? transcript : undefined, source: typeof source === "string" ? source : undefined };
}

// `codex exec` and `codex review` run our hooks like an open session. With a waiter they would take the mail of the
// session that is really open. Neither sign is enough alone: the transcript's first line keeps saying who created the
// thread, whoever runs it now, and a prompt that starts with "exec" looks like the command.
// When the command line can't be read in time, the transcript decides alone. So `codex exec resume` of a thread that an
// open session made then counts as that session, until its SessionEnd hook: mail that comes meanwhile can ring in that
// run and in no other session. Two prompts are still taken for a one-shot
// run, both only without Codex's background server: one with "exec" and later "resume" in it, and one with "exec", "e"
// or "review" in it that reopens a thread `codex exec` made.
export function isOneShot(codex: Pick<ProcessInfo, "words"> | undefined, transcript: string | undefined): boolean {
  if (codex === undefined) return transcript !== undefined && createdBy(transcript) === "exec";
  const command = codex.words.findIndex((word) => ["app-server", "exec", "e", "review"].includes(word));
  if (codex.words[command] === "app-server") return false;
  if (transcript === undefined) return true; // only `codex exec --ephemeral` keeps none
  if (command === -1) return false;
  if (createdBy(transcript) === "exec") return true;
  return codex.words[command] !== "review" && codex.words.includes("resume", command);
}

// The `source` in the transcript's first line. That format isn't documented, so anything unexpected is undefined.
function createdBy(transcript: string): unknown {
  let file: number | undefined;
  try {
    file = openSync(transcript, "r");
    const chunk = Buffer.alloc(1 << 20); // the line holds the model's instructions: tens of kilobytes
    const line = chunk.toString("utf8", 0, readSync(file, chunk)).split("\n")[0]!;
    return (JSON.parse(line) as { payload?: { source?: unknown } }).payload?.source;
  } catch {
    return undefined;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

// Leaves a running waiter of this plugin version alone; the waiter itself replaces one of another version.
export function startWaiter(agentId: string, { thread, cwd }: HookInput, newest: boolean): void {
  const running = readThreadLock(agentId, thread);
  if (running?.pluginVersion === pluginVersion() && ["same", "cant-read"].includes(sameProcess(running))) return;

  const main = fileURLToPath(new URL("./main.mjs", import.meta.url));
  const args = [main, "waiter", agentId, thread, cwd, newest ? "newest" : "turn-ended"];
  // Its own process group and no shared output: Codex waits until a hook's output closes, and ends what a hook leaves
  // in its group. The home folder, so it never keeps the project's folder in use.
  const child = spawn(process.execPath, args, { cwd: homedir(), detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", (error) => writeError(agentId, `the waiter couldn't start: ${error.message}`));
  child.unref();
}
