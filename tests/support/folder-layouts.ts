// Every folder layout that decides whether Codex loads a project's .codex/config.toml. The unit tests check our
// answer for each; the smoke test checks that Codex itself agrees with `codexLoads`.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ENTRY } from "../../scripts/mcp-entry.ts";
import { KEY_FILE } from "../../scripts/mcp-headers.mjs";

export const FAKE_KEY = "FAKE-key-for-tests-only";

export type Layout = {
  name: string;
  cwd: string;
  codexLoads: boolean;
  // The connected folder that readFolderAgent answers, or what it says instead.
  answer: { ok: string } | { none: true; connectedAbove?: string };
};

// Removed when the test file ends, also when it crashes before its first test.
export function tempDir(): string {
  // Real path: macOS's temp folder is a link, and Windows may give a short name. The space is on purpose.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "inbots codex-")));
  process.on("exit", () => remove(dir));
  return dir;
}

// Windows refuses while a program that is just ending still has something open in there. rmSync's own maxRetries doesn't
// help: on Windows it gives up at once on "permission denied", and it hardly waits between tries.
function remove(dir: string): void {
  for (const end = Date.now() + 20_000; ; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200)) {
    try {
      return rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      if (Date.now() >= end) throw error;
    }
  }
}

export function connect(folder: string, agentId = "test_agent", key = FAKE_KEY): void {
  mkdirSync(join(folder, ".codex"), { recursive: true });
  writeFileSync(join(folder, ".codex", "config.toml"), ENTRY);
  writeFileSync(join(folder, KEY_FILE), JSON.stringify({ agentId, key }));
}

export function makeLayouts(base: string): Layout[] {
  const at = (...parts: string[]) => join(base, ...parts);
  mkdirSync(at("plain", "sub"), { recursive: true });
  connect(at("plain"));
  init(at("plain", "clone"));

  init(at("repo"));
  git(at("repo"), "commit", "--allow-empty", "-m", "first");
  connect(at("repo"));
  git(at("repo"), "worktree", "add", "--detach", at("repo", "worktree"));
  git(at("repo"), "worktree", "add", "--detach", at("worktree"));
  mkdirSync(at("repo", "sub"));
  connect(at("repo", "nested"));
  mkdirSync(at("repo", "nested", "sub"));

  init(at("committed"));
  connect(at("committed"));
  git(at("committed"), "add", ".codex/config.toml");
  git(at("committed"), "commit", "-m", "entry");
  git(at("committed"), "worktree", "add", "--detach", at("committed-worktree"));

  return [
    { name: "a connected folder without git", cwd: at("plain"), codexLoads: true, answer: { ok: at("plain") } },
    { name: "its plain subfolder", cwd: at("plain", "sub"), codexLoads: false, answer: { none: true, connectedAbove: at("plain") } },
    { name: "a git clone inside it", cwd: at("plain", "clone"), codexLoads: false, answer: { none: true, connectedAbove: at("plain") } },
    { name: "a connected repo", cwd: at("repo"), codexLoads: true, answer: { ok: at("repo") } },
    { name: "its subfolder", cwd: at("repo", "sub"), codexLoads: true, answer: { ok: at("repo") } },
    { name: "a second connected folder in the repo: the nearest wins", cwd: at("repo", "nested", "sub"), codexLoads: true, answer: { ok: at("repo", "nested") } },
    { name: "a worktree inside the repo", cwd: at("repo", "worktree"), codexLoads: false, answer: { none: true, connectedAbove: at("repo") } },
    { name: "a worktree beside the repo", cwd: at("worktree"), codexLoads: false, answer: { none: true } },
    { name: "a worktree with the committed entry but no key", cwd: at("committed-worktree"), codexLoads: true, answer: { none: true } },
  ];
}

function init(folder: string): void {
  mkdirSync(folder, { recursive: true });
  git(folder, "init");
}

function git(cwd: string, ...args: string[]): void {
  const config = ["user.name=test", "user.email=test@example.com", "commit.gpgsign=false"].flatMap((pair) => ["-c", pair]);
  execFileSync("git", [...config, ...args], { cwd, stdio: "pipe" });
}
