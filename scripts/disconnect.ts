// main.mjs disconnect: removes the key and our config entry from the folder. Nothing changes on Inbots.
import { dirname, join } from "node:path";
import { Refusal, cannotWrite, runCommand, terminalCommand } from "./command.ts";
import { readConfig, writeConfig } from "./config-file.ts";
import { readFolderAgent } from "./folder-agent.ts";
import { isTracked } from "./git-exclude.ts";
import { removeIfEmpty, removeKeyFile } from "./key-file.ts";
import { findLeftovers } from "./leftovers.ts";
import { KEY_FILE } from "./mcp-headers.mjs";
import { hasOtherEntry, removeEntry } from "./mcp-entry.ts";
import { stopWaiters } from "./waiters.ts";

export function main(args: string[]): Promise<number> {
  return runCommand("disconnect", args, [], async (_flags, folder) => {
    const agent = readFolderAgent(folder);
    const broken = agent.kind === "unreadable";
    if (broken && !agent.path.endsWith(KEY_FILE)) throw new Refusal(`${agent.path} can't be used: ${agent.why}. Fix that, then disconnect again. Nothing changed.`);
    // Without its agent's id, that agent's waiter can't be found. It stops by itself once the key file is gone.
    const connectedAt = broken ? dirname(dirname(agent.path)) : agent.kind === "none" ? undefined : agent.folder;
    const left = findLeftovers(folder)?.folder;
    // What a connect left here goes first, also when a folder further up is connected.
    const connected = broken || agent.kind === "none" || (left === folder && agent.folder !== folder) ? undefined : agent;
    const target = left === folder ? folder : (connectedAt ?? left);
    if (target === undefined) return console.log(`${folder} isn't connected to an Inbots agent.`);
    if (target !== folder) {
      throw new Refusal(
        `This folder uses ${connected ? `Inbots agent ${connected.agentId}` : "an Inbots entry"} through ${target}. Disconnecting there affects every Codex session in ${target}. Nothing changed.\n` +
          `To go on, run:\n${terminalCommand("disconnect", "--folder", target)}`,
      );
    }

    // The key goes before the waiters: while it's there, a hook could start a new one. A waiter without it can't wake
    // a session.
    try {
      removeKeyFile(folder);
    } catch (error) {
      throw cannotWrite(error, terminalCommand("disconnect", "--folder", folder));
    }
    const notes: string[] = [];
    if (connected !== undefined) {
      console.log("Stopping this folder's waiter…");
      for (const { pid } of await stopWaiters(connected.agentId, folder)) {
        notes.push(`This folder's waiter (process ${pid}) may still be running. It stops by itself, usually within a minute.`);
      }
    }
    notes.push(...removeOurEntry(folder));
    console.log(
      [
        connected ? `Disconnected ${folder} from Inbots agent ${connected.agentId}.` : `Removed what was left of an Inbots connection from ${folder}.`,
        ...(connected ? ["The agent still exists on Inbots, and its key there didn't change."] : []),
        ...notes,
        "Quit Codex and start it again here to unload the Inbots tools.",
      ].join("\n"),
    );
  });
}

// Returns what the user should know about it.
function removeOurEntry(folder: string): string[] {
  try {
    const config = readConfig(folder) ?? "";
    const rest = removeEntry(config);
    if (rest === undefined) return hasOtherEntry(config) ? ["The Inbots entry in .codex/config.toml was changed, so it's still there. Remove it by hand."] : [];
    const tracked = isTracked(folder, ".codex/config.toml");
    writeConfig(folder, rest === "" ? undefined : rest);
    removeIfEmpty(join(folder, ".codex"));
    return tracked ? ["This also changed .codex/config.toml, which your repo tracks. If your team uses that entry, don't commit the change."] : [];
  } catch (error) {
    return [`Couldn't change .codex/config.toml (${(error as NodeJS.ErrnoException).code}), so the Inbots entry may still be in it. Remove it by hand.`];
  }
}
