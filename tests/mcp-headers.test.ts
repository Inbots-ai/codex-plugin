// Runs the helper the way Codex does: the config entry's own line, through the OS's shell, in the session's folder,
// from the copy in the home folder.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { readFolderAgent } from "../scripts/folder-agent.ts";
import { ENTRY } from "../scripts/mcp-entry.ts";
import { KEY_FILE } from "../scripts/mcp-headers.mjs";
import { refreshHelper } from "../scripts/refresh-helper.ts";
import { FAKE_KEY, connect, makeLayouts, tempDir } from "./support/folder-layouts.ts";
import { useHome } from "./support/home.ts";

const LINE = /^http_headers_helper = '''(.*)'''$/m.exec(ENTRY)![1]!;
const base = tempDir();
const home = join(base, "home");
let restore: () => void;
before(() => {
  mkdirSync(home);
  restore = useHome(home);
  refreshHelper();
});
after(() => {
  restore();
  rmSync(base, { recursive: true, force: true });
});

const helper = (cwd: string) => JSON.parse(execSync(LINE, { cwd, encoding: "utf8" }));

test("in every folder layout it sends the key exactly when readFolderAgent finds one", () => {
  for (const { name, cwd } of makeLayouts(base)) {
    const agent = readFolderAgent(cwd);
    assert.deepEqual(helper(cwd), agent.kind === "ok" ? { Authorization: `Bearer ${agent.key}` } : {}, name);
  }
});

test("two connected folders: each gets its own key", () => {
  connect(join(base, "one"), "one", `${FAKE_KEY}-1`);
  connect(join(base, "two"), "two", `${FAKE_KEY}-2`);
  assert.deepEqual(helper(join(base, "one")), { Authorization: `Bearer ${FAKE_KEY}-1` });
  assert.deepEqual(helper(join(base, "two")), { Authorization: `Bearer ${FAKE_KEY}-2` });
});

test("a broken key file: no header, and no error that could quote it", () => {
  const folder = join(base, "broken");
  connect(folder);
  writeFileSync(join(folder, KEY_FILE), `{"key":"${FAKE_KEY}`);
  assert.deepEqual(helper(folder), {});
});

test("the line has nothing that only one OS's shell expands", () => {
  assert.doesNotMatch(LINE, /[$%`]/);
});
