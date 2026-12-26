// Writes and deletes the folder's key file. Reading it is mcp-headers.mjs's job.
// Before connect and create ask Inbots for a key, they leave a marker next to it: Codex can kill them at any moment,
// and Inbots shows a new key only once. The marker tells status what was going on. The key goes into the marker first,
// which is then renamed, so half a key file never exists.
import { mkdirSync, readFileSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KEY_FILE } from "./mcp-headers.mjs";

export type Marker =
  | { doing: "connect"; agentId: string }
  | { doing: "create"; name: string }
  // It was killed while it wrote the marker.
  | { doing: "unknown" };

const markerPath = (folder: string) => join(folder, `${KEY_FILE}.new`);

// Returns the undo, which also removes a .codex folder that this made. Throws when the folder can't be written.
export function writeMarker(folder: string, marker: Marker): () => void {
  const path = markerPath(folder);
  const before = readOptional(path);
  const madeFolder = mkdirSync(join(folder, ".codex"), { recursive: true }) !== undefined;
  const write = (text: string) => {
    // Always a new file, so the mode applies and a link is never followed.
    rmSync(path, { force: true });
    writeFileSync(path, text, { mode: 0o600, flag: "wx" });
  };
  write(JSON.stringify(marker));
  return () => {
    if (before === undefined) rmSync(path, { force: true });
    else write(before); // from an earlier connect that stopped halfway
    if (madeFolder) removeIfEmpty(join(folder, ".codex"));
  };
}

export function readMarker(folder: string): Marker | undefined {
  const text = readOptional(markerPath(folder));
  if (text === undefined) return undefined;
  try {
    const { doing, agentId, name } = JSON.parse(text) as Record<string, unknown>;
    if (doing === "create" && typeof name === "string") return { doing, name };
    // Without `doing` it was killed right before the rename.
    if (typeof agentId === "string") return { doing: "connect", agentId };
  } catch {
    // Half written.
  }
  return { doing: "unknown" };
}

// Needs the marker, whose mode it keeps.
export function saveKey(folder: string, agentId: string, key: string): void {
  writeFileSync(markerPath(folder), `${JSON.stringify({ agentId, key }, null, 2)}\n`, { mode: 0o600 });
  renameSync(markerPath(folder), join(folder, KEY_FILE));
}

// When the folder was connected, in milliseconds. 0 without a key file.
export const keySavedAt = (folder: string): number => statSync(join(folder, KEY_FILE), { throwIfNoEntry: false })?.mtimeMs ?? 0;

// Throws before it deletes anything when the folder can't be written.
export function removeKeyFile(folder: string): void {
  const probe = join(folder, `${KEY_FILE}.probe`);
  writeFileSync(probe, "");
  rmSync(probe);
  rmSync(join(folder, KEY_FILE), { force: true });
  rmSync(markerPath(folder), { force: true });
}

export function removeIfEmpty(folder: string): void {
  try {
    rmdirSync(folder);
  } catch {
    // Something else is in it.
  }
}

function readOptional(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw error;
  }
}
