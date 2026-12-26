// What a folder without a key can still hold: the marker of a connect that stopped halfway, or our config entry alone,
// for example in a worktree of a repo that commits it.
import { readConfig } from "./config-file.ts";
import { readMarker, type Marker } from "./key-file.ts";
import { hasEntry } from "./mcp-entry.ts";
import { codexFolders } from "./mcp-headers.mjs";

export type Leftovers = { folder: string; marker: Marker | undefined };

// Looks where Codex looks, so the folder can be above the session's.
export function findLeftovers(cwd: string): Leftovers | undefined {
  for (const folder of codexFolders(cwd).inside) {
    const marker = readMarker(folder);
    if (marker !== undefined || hasEntry(readConfig(folder) ?? "")) return { folder, marker };
  }
  return undefined;
}
