import { homedir } from "node:os";
import { join } from "node:path";

// The plugin's own files on this machine. Not PLUGIN_DATA: Codex gives that to hooks, not to a skill's commands.
export function stateDir(): string {
  return join(homedir(), ".inbots", "codex");
}
