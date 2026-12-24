import assert from "node:assert/strict";
import { appendFileSync, chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { readFolderAgent } from "../scripts/folder-agent.ts";
import { ENTRY } from "../scripts/mcp-entry.ts";
import { KEY_FILE } from "../scripts/mcp-headers.mjs";
import { FAKE_KEY, connect, makeLayouts, tempDir } from "./support/folder-layouts.ts";

const base = tempDir();
after(() => rmSync(base, { recursive: true, force: true }));

for (const { name, cwd, answer } of makeLayouts(base)) {
  test(`${name}: ${"ok" in answer ? "ok" : "none"}`, () => {
    const expected = "ok" in answer
      ? { kind: "ok", folder: answer.ok, agentId: "test_agent", key: FAKE_KEY }
      : { kind: "none", ...(answer.connectedAbove && { connectedAbove: answer.connectedAbove }) };
    assert.deepEqual(readFolderAgent(cwd), expected);
  });
}

function connected(name: string): string {
  const folder = join(base, name);
  connect(folder);
  return folder;
}

test("the config entry is missing or changed: no-mcp-entry", () => {
  const folder = connected("entry");
  const config = join(folder, ".codex", "config.toml");
  const expected = { kind: "no-mcp-entry", folder, agentId: "test_agent", key: FAKE_KEY };
  const changed = [
    "",
    ENTRY.replace("mcp.inbots.co", "example.com"),
    ENTRY.replace("# inbots: end\n", ""),
    `# ${ENTRY}`,
    `${ENTRY}\n# mine\nenabled = false\n`, // TOML adds this to our table
  ];
  for (const text of changed) {
    writeFileSync(config, text);
    assert.deepEqual(readFolderAgent(folder), expected, JSON.stringify(text));
  }
  rmSync(config);
  assert.deepEqual(readFolderAgent(folder), expected);
});

test("the entry among the user's own settings, with Windows line ends or no last line end: ok", () => {
  const folder = connected("own settings");
  const config = join(folder, ".codex", "config.toml");
  for (const text of [`model = "x"\n\n${ENTRY}\n# mine\n[features]\na = true\n`, ENTRY.replaceAll("\n", "\r\n"), ENTRY.trimEnd()]) {
    writeFileSync(config, text);
    assert.equal(readFolderAgent(folder).kind, "ok", JSON.stringify(text));
  }
});

test("a broken key file: unreadable, with a reason that never quotes the file", () => {
  const folder = connected("broken");
  const path = join(folder, KEY_FILE);
  const cases: [string, string][] = [
    [`{"agentId":"a","key":"${FAKE_KEY}"`, "it isn't valid JSON"],
    ["null", "it has no valid agent id"],
    [`{"key":"${FAKE_KEY}"}`, "it has no valid agent id"],
    [`{"agentId":"../${FAKE_KEY}","key":"k"}`, "it has no valid agent id"],
    [`{"agentId":"a"}`, "it has no valid key"],
    [`{"agentId":"a","key":"${FAKE_KEY}\\nX-Other: 1"}`, "it has no valid key"],
  ];
  for (const [text, why] of cases) {
    writeFileSync(path, text);
    assert.deepEqual(readFolderAgent(folder), { kind: "unreadable", path, why });
  }
  rmSync(path);
  mkdirSync(path);
  const result = readFolderAgent(folder);
  assert.equal(result.kind, "unreadable");
});

test("no permission to read a file: unreadable", { skip: process.platform === "win32" || process.getuid?.() === 0 }, () => {
  const folder = connected("locked");
  const files = [join(folder, KEY_FILE), join(folder, ".codex", "config.toml")];
  for (const path of files) {
    chmodSync(path, 0);
    assert.deepEqual(readFolderAgent(folder), { kind: "unreadable", path, why: "it can't be read (EACCES)" });
    chmodSync(path, 0o600);
  }
});

test("a version 1 key file, with a field a later version may add, still reads", () => {
  const folder = connected("version 1");
  writeFileSync(join(folder, KEY_FILE), `{ "agentId": "cmabc123", "key": "${FAKE_KEY}", "later": 1 }\n`);
  appendFileSync(join(folder, ".codex", "config.toml"), "\n");
  assert.deepEqual(readFolderAgent(folder), { kind: "ok", folder, agentId: "cmabc123", key: FAKE_KEY });
});
