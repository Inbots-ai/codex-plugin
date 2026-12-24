import assert from "node:assert/strict";
import { readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { refreshHelper } from "../scripts/refresh-helper.ts";
import { stateDir } from "../scripts/state-dir.ts";
import { tempDir } from "./support/folder-layouts.ts";
import { useHome } from "./support/home.ts";

const home = tempDir();
let restore: () => void;
before(() => (restore = useHome(home)));
after(() => {
  restore();
  rmSync(home, { recursive: true, force: true });
});

test("it creates the copy, leaves an equal one alone, and replaces an old one", () => {
  const copy = join(home, ".inbots", "codex", "mcp-headers.mjs");
  const source = readFileSync(new URL("../scripts/mcp-headers.mjs", import.meta.url), "utf8");
  assert.equal(stateDir(), join(home, ".inbots", "codex"));

  assert.equal(refreshHelper(), "updated");
  assert.equal(readFileSync(copy, "utf8"), source);

  const { ino, mtimeMs } = statSync(copy);
  assert.equal(refreshHelper(), "current");
  assert.deepEqual({ ino: statSync(copy).ino, mtimeMs: statSync(copy).mtimeMs }, { ino, mtimeMs });

  writeFileSync(copy, "// an older version\n");
  assert.equal(refreshHelper(), "updated");
  assert.equal(readFileSync(copy, "utf8"), source);
  assert.deepEqual(readdirSync(stateDir()), ["mcp-headers.mjs"]);
});
