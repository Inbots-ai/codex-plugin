// Finds this folder's agent key, and prints it as the MCP server's auth header. A copy of this file in
// ~/.inbots/codex/ is what the project's .codex/config.toml runs (see mcp-entry.ts), so it must work alone:
// Node's own modules only, plain JavaScript.
// An older copy can stay in use after an update. So the key file's place and its agentId and key fields are fixed;
// a new version may only add fields.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const KEY_FILE = join(".codex", "inbots-key.local.json");

/**
 * @typedef {{ kind: "found", folder: string, agentId: string, key: string }
 *   | { kind: "none", connectedAbove?: string }
 *   | { kind: "unreadable", path: string, why: string }} KeyFileResult
 */

/**
 * `inside`: where Codex reads .codex/config.toml for a session in `cwd`, nearest first: from cwd up to the nearest
 * folder with .git (a file in a worktree), or cwd alone when there is no .git. `above`: the folders further up.
 * ponytail: Codex's project_root_markers setting can replace .git, and we don't read it. Read it if anyone uses it.
 * @param {string} cwd an absolute path
 */
export function codexFolders(cwd) {
  const folders = [cwd];
  for (let dir = cwd; dirname(dir) !== dir; ) folders.push((dir = dirname(dir)));
  const root = folders.findIndex((folder) => existsSync(join(folder, ".git")));
  const count = root === -1 ? 1 : root + 1;
  return { inside: folders.slice(0, count), above: folders.slice(count) };
}

/**
 * The key file of the session in `cwd`. Never throws, and `why` never quotes the file.
 * @param {string} cwd an absolute path
 * @returns {KeyFileResult}
 */
export function readKeyFile(cwd) {
  const { inside, above: outside } = codexFolders(cwd);
  for (const folder of inside) {
    const path = join(folder, KEY_FILE);
    let text;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error).code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      return { kind: "unreadable", path, why: `it can't be read (${code})` };
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return { kind: "unreadable", path, why: "it isn't valid JSON" };
    }
    if (!matches(data?.agentId, /^[A-Za-z0-9_-]{1,128}$/)) return { kind: "unreadable", path, why: "it has no valid agent id" };
    // Printable ASCII without spaces: anything else can't be sent in a header.
    if (!matches(data.key, /^[\x21-\x7e]+$/)) return { kind: "unreadable", path, why: "it has no valid key" };
    return { kind: "found", folder, agentId: data.agentId, key: data.key };
  }

  const above = outside.find((folder) => existsSync(join(folder, KEY_FILE)));
  return above === undefined ? { kind: "none" } : { kind: "none", connectedAbove: above };
}

/** Prints the headers for the current folder: Codex reads them from stdout. Without a usable key, `{}`. */
export function print() {
  const found = readKeyFile(process.cwd());
  console.log(JSON.stringify(found.kind === "found" ? { Authorization: `Bearer ${found.key}` } : {}));
}

/**
 * @param {unknown} value
 * @param {RegExp} pattern
 */
function matches(value, pattern) {
  return typeof value === "string" && pattern.test(value);
}
