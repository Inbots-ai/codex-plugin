// What connect and create share. Everything that can fail in the folder happens before Inbots is asked for a key,
// because from then on an existing agent's old key is dead.
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Refusal, cannotWrite } from "./command.ts";
import { configPath, readConfig, writeConfig } from "./config-file.ts";
import type { FolderAgent } from "./folder-agent.ts";
import { ignoreKeyFile, type Ignored } from "./git-exclude.ts";
import { hookSteps, numberedSteps } from "./hook-steps.ts";
import { readHookTrust, type HookTrust } from "./hook-trust.ts";
import { cliProblem, cliVersion, type NewAgent } from "./inbots-cli.ts";
import { saveKey, writeMarker, type Marker } from "./key-file.ts";
import { addEntry, hasEntry, hasOtherEntry } from "./mcp-entry.ts";
import { KEY_FILE } from "./mcp-headers.mjs";
import { findCodexApp, type CodexApp } from "./process-info.ts";
import { refreshHelper } from "./refresh-helper.ts";
import { runProgram } from "./run-program.ts";

export type Prepared = { ignored: Ignored; undo: () => void };

export function refuseUnreadable(agent: FolderAgent): asserts agent is Exclude<FolderAgent, { kind: "unreadable" }> {
  if (agent.kind !== "unreadable") return;
  const fix = agent.path.endsWith("config.toml") ? "Fix that" : "Delete that file";
  throw new Refusal(`${agent.path} can't be used: ${agent.why}. ${fix}, then connect again. Nothing changed.`);
}

// Leaves a marker and the config entry. `command` is what the user can run in a terminal instead.
export async function prepareFolder(folder: string, marker: Marker, command: string): Promise<Prepared> {
  if (isCodexHome(folder)) {
    throw new Refusal(`${join(folder, ".codex")} holds Codex's own settings for all your projects, so ${folder} can't be connected. Start Codex in a project's folder and connect that. Nothing changed.`);
  }
  const problem = cliProblem(await cliVersion());
  if (problem !== undefined) throw new Refusal(`${problem} Nothing changed.`);

  const undos: (() => void)[] = [];
  const undo = () => {
    for (const step of undos.splice(0).reverse()) step();
  };
  try {
    const config = readConfig(folder);
    if (hasOtherEntry(config ?? "")) {
      throw new Refusal(`${configPath(folder)} already has an Inbots server that this plugin didn't add, or that was changed. Remove it, then connect again. Nothing changed.`);
    }
    undos.push(writeMarker(folder, marker));
    const { ignored, undo: undoIgnore } = ignoreKeyFile(folder);
    undos.push(undoIgnore);
    if (ignored === "exposed") {
      throw new Refusal(`git would commit ${join(folder, KEY_FILE)}, which will hold the agent's key: it's already tracked, or a .gitignore line brings it back. Fix that, then connect again. Nothing changed.`);
    }
    refreshHelper();
    if (!hasEntry(config ?? "")) {
      writeConfig(folder, addEntry(config ?? ""));
      undos.push(() => writeConfig(folder, config));
    }
    return { ignored, undo };
  } catch (error) {
    undo();
    throw error instanceof Refusal ? error : cannotWrite(error, command);
  }
}

// `lost`: what it means for the user that the key can't be saved.
export function saveNewKey(folder: string, agent: NewAgent, lost: (cause: string) => string): void {
  try {
    saveKey(folder, agent.id, agent.key);
  } catch (error) {
    throw new Refusal(lost((error as NodeJS.ErrnoException).code ?? "unknown error"));
  }
}

const GIT_LINES: Record<Exclude<Ignored, "exposed">, string> = {
  yes: `The key is in ${KEY_FILE}, which git ignores. Don't share that file.`,
  "not-a-repo": `The key is in ${KEY_FILE}. Don't share that file. This folder isn't in a git repo.`,
  "no-git": `The key is in ${KEY_FILE}. git isn't installed, so check yourself that this file is never shared.`,
};

export type Connected = {
  folder: string;
  ignored: Ignored;
  // The lines on what was done, before the ones about the files.
  done: string[];
  listenerLine: string | undefined;
  // Another connected folder further up.
  above: string | undefined;
};

export async function printConnected({ folder, ignored, done, listenerLine, above }: Connected): Promise<void> {
  const lines = [
    ...done,
    GIT_LINES[ignored as Exclude<Ignored, "exposed">],
    ".codex/config.toml has the Inbots server. It holds no key, so you can commit it.",
    ...(above === undefined ? [] : [`${above} stays connected to its own agent.`]),
    ...(listenerLine === undefined ? [] : [listenerLine]),
    "",
    "To finish:",
    stepsLeft(findCodexApp(), await readHookTrust(folder)),
  ];
  console.log(lines.join("\n"));
}

// From a connected folder to a chat that new mail wakes. A chat loads its Inbots tools when it starts, so this takes a new
// one. In the terminal, /new also makes Codex trust the folder, unless the user refused that before or Codex may not write
// there. Status, the last step, tells what is still missing then.
export function stepsLeft(app: CodexApp, trust: HookTrust): string {
  return numberedSteps(app, (each) => {
    const hooks =
      trust === "approved" ? []
      : trust === "unknown" ? [`If you haven't approved the Inbots hooks yet: ${hookSteps("not-approved", each).map((step) => step.replace(/\.?$/, ".")).join(" ")}`]
      : hookSteps(trust, each);
    const status = "Type $inbots:status. It says Ready, or what is still missing.";
    if (app === "none") {
      const again = trust === "changed" && each === "terminal" ? 1 : 0; // "Quit Codex and start it again"
      return ["Start Codex in this folder. If it asks whether you trust the folder, say yes.", ...hooks.slice(again), status];
    }
    // ponytail: a new chat may be enough in the desktop app too. Drop the restart once a full setup there has shown it.
    if (each === "desktop") return [...hooks, "Quit Codex, start it again and open a new chat in this folder", status];
    if (trust === "changed") return [...hooks, status]; // its steps start Codex again, which opens a new chat
    return [...hooks, "Type /new. If Codex asks where the new conversation should run, keep the choice it suggests.", status];
  });
}

export const NO_LISTENER = "No listener runs on this computer yet, so mail waits in Inbots. To start one, run in a terminal: inbots listen --url <your public URL>";

// Codex reads a project's settings only once the user trusts the folder. Undefined when we can't tell.
export async function codexLoadsEntry(folder: string): Promise<boolean | undefined> {
  try {
    const result = await runProgram("codex", ["mcp", "get", "inbots", "--json"], { cwd: folder, signal: AbortSignal.timeout(10_000) });
    if (result.kind !== "exited") return undefined;
    if (result.code === 0) return true;
    return result.stderr.includes("No MCP server named") ? false : undefined;
  } catch {
    return undefined;
  }
}

function isCodexHome(folder: string): boolean {
  return [process.env.CODEX_HOME, join(homedir(), ".codex")].some((home) => {
    if (!home) return false;
    const path = existsSync(home) ? realpathSync.native(home) : home;
    return path === join(folder, ".codex");
  });
}
