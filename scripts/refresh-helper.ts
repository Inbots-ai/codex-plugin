import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "./state-dir.ts";

export function helperIsCurrent(): boolean {
  try {
    return readFileSync(join(stateDir(), "mcp-headers.mjs")).equals(readFileSync(new URL("./mcp-headers.mjs", import.meta.url)));
  } catch {
    return false;
  }
}

// Keeps the headers helper in ~/.inbots/codex/ the same as this version's. The project config can't name the
// plugin's own copy, whose path changes with every version.
export function refreshHelper(): "current" | "updated" {
  const wanted = readFileSync(new URL("./mcp-headers.mjs", import.meta.url));
  const path = join(stateDir(), "mcp-headers.mjs");
  try {
    if (readFileSync(path).equals(wanted)) return "current";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  // Renamed into place, so Codex never runs half a file.
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, wanted);
  renameSync(tmp, path);
  return "updated";
}
