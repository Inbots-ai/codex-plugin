// Which agent this session's folder is connected to. The waiter and every command ask here. It looks where Codex
// looks (see mcp-headers.mjs), so "ok" means Codex loads our entry there too, once the user trusts the folder.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hasEntry } from "./mcp-entry.ts";
import { readKeyFile } from "./mcp-headers.mjs";

export type FolderAgent =
  // `folder` is the connected folder, which can be above the session's.
  | { kind: "ok"; folder: string; agentId: string; key: string }
  // Not connected. `connectedAbove`: a folder further up is, but Codex doesn't use its settings here.
  | { kind: "none"; connectedAbove?: string }
  // There is a key, but our config entry is missing or changed, so the session has no Inbots tools.
  | { kind: "no-mcp-entry"; folder: string; agentId: string; key: string }
  // `why` never quotes the file: it may hold the key.
  | { kind: "unreadable"; path: string; why: string };

// Only reads files. Never throws, never prints the key.
export function readFolderAgent(cwd: string): FolderAgent {
  const found = readKeyFile(cwd);
  if (found.kind !== "found") return found;
  const path = join(found.folder, ".codex", "config.toml");
  let toml = "";
  try {
    toml = readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") return { kind: "unreadable", path, why: `it can't be read (${code})` };
  }
  return { ...found, kind: hasEntry(toml) ? "ok" : "no-mcp-entry" };
}
