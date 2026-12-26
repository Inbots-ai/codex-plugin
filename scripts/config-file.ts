// The project's .codex/config.toml, which belongs to the user: we only add and remove our own block (mcp-entry.ts).
import { chmodSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const configPath = (folder: string) => join(folder, ".codex", "config.toml");

// Undefined when there is no file.
export function readConfig(folder: string): string | undefined {
  try {
    return readFileSync(configPath(folder), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

// Undefined deletes the file. Codex never sees half of it.
export function writeConfig(folder: string, text: string | undefined): void {
  let path = configPath(folder);
  if (text === undefined) return rmSync(path, { force: true });
  let mode: number | undefined;
  try {
    path = realpathSync.native(path); // a link stays a link
    mode = statSync(path).mode;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text);
    if (mode !== undefined) chmodSync(tmp, mode);
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}
