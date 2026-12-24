// Keeps the key file and its marker out of git, through the repo's local exclude file, which is never committed.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { KEY_FILE } from "./mcp-headers.mjs";

// "exposed": git would still commit it, because it's tracked or a .gitignore line brings it back.
export type Ignored = "yes" | "exposed" | "not-a-repo" | "no-git";

const NAME = KEY_FILE.replaceAll("\\", "/");

// Throws when the exclude file can't be written.
export function ignoreKeyFile(folder: string): { ignored: Ignored; undo: () => void } {
  const nothing = () => {};
  const inside = git(folder, "rev-parse", "--is-inside-work-tree");
  if (inside === undefined) return { ignored: "no-git", undo: nothing };
  if (inside.stdout.trim() !== "true") return { ignored: "not-a-repo", undo: nothing };
  if (isIgnored(folder)) return { ignored: "yes", undo: nothing };

  // The exclude file is read from the repo's root. Worktrees share it, and the line suits each of them.
  const prefix = git(folder, "rev-parse", "--show-prefix")!.stdout.replace(/\r?\n$/, "");
  const path = resolve(folder, git(folder, "rev-parse", "--git-path", "info/exclude")!.stdout.replace(/\r?\n$/, ""));
  const before = existsSync(path) ? readFileSync(path, "utf8") : undefined;
  mkdirSync(dirname(path), { recursive: true });
  // A folder named like a pattern (`a*`, `[x]`) must match only itself.
  const line = `/${prefix.replace(/[\\*?[]/g, "\\$&")}${NAME}*`;
  appendFileSync(path, `${before === undefined || before === "" || before.endsWith("\n") ? "" : "\n"}${line}\n`);
  return { ignored: isIgnored(folder) ? "yes" : "exposed", undo: () => writeFileSync(path, before ?? "") };
}

export function isTracked(folder: string, file: string): boolean {
  return git(folder, "ls-files", "--error-unmatch", "--", file)?.status === 0;
}

function isIgnored(folder: string): boolean {
  return [NAME, `${NAME}.new`].every((file) => git(folder, "check-ignore", "-q", "--", file)?.status === 0);
}

// Undefined when git isn't installed.
function git(cwd: string, ...args: string[]): { status: number | null; stdout: string } | undefined {
  const { error, status, stdout } = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  if (error === undefined) return { status, stdout };
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
  throw error;
}
