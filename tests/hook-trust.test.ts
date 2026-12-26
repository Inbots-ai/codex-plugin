import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { readHookTrust } from "../scripts/hook-trust.ts";
import { installPrograms } from "./support/fake-programs.ts";
import { tempDir } from "./support/folder-layouts.ts";

const base = tempDir();
const real = { ...process.env };

// Like Codex's server: it answers in order, says other things in between, and ends when its input does.
before(() => {
  const env = installPrograms(join(base, "bin"), { codex: `
    if (process.argv[2] !== "app-server") process.exit(9);
    const answers = JSON.parse(process.env.ANSWERS);
    let rest = "";
    process.stdin.setEncoding("utf8").on("data", (chunk) => {
      const lines = (rest += chunk).split("\\n");
      rest = lines.pop();
      for (const { id, method, params } of lines.map((line) => JSON.parse(line))) {
        if (method === "initialize") console.log(JSON.stringify({ id, result: {} }) + "\\nnot json\\nnull\\n" + JSON.stringify({ method: "other/news", params: {} }));
        if (method === "hooks/list" && params.cwds[0] === process.cwd() && answers !== null) console.log(JSON.stringify({ id, ...answers }));
      }
    }).on("end", () => process.exit());` });
  Object.assign(process.env, env);
});
after(() => {
  for (const name of ["PATH", "Path", "ANSWERS"]) {
    if (real[name] === undefined) delete process.env[name];
    else process.env[name] = real[name];
  }
});

const hook = (trustStatus: string, enabled = true, pluginId: string | null = "inbots@inbots") => ({ pluginId, enabled, trustStatus });

async function trustWith(answer: object | null, timeoutMs?: number) {
  process.env.ANSWERS = JSON.stringify(answer);
  return readHookTrust(base, timeoutMs);
}
const trustOf = (...hooks: object[]) => trustWith({ result: { data: [{ cwd: base, hooks }] } });

test("each state of the hooks", async () => {
  assert.equal(await trustOf(hook("trusted"), hook("trusted"), hook("managed")), "approved");
  assert.equal(await trustOf(hook("trusted"), hook("untrusted"), hook("modified")), "not-approved");
  assert.equal(await trustOf(hook("trusted"), hook("modified", false)), "changed");
  assert.equal(await trustOf(hook("trusted"), hook("trusted", false)), "off");
});

test("other hooks don't count", async () => {
  assert.equal(await trustOf(hook("untrusted", true, "other@inbots"), hook("untrusted", true, null), hook("trusted")), "approved");
});

// Last: it takes codex off PATH.
test("no clear answer: unknown, never a guess", { timeout: 30_000 }, async () => {
  assert.equal(await trustOf(hook("trusted"), hook("something new")), "unknown");
  assert.equal(await trustOf(), "unknown");
  assert.equal(await trustOf(hook("untrusted", true, "other@inbots")), "unknown");
  assert.equal(await trustWith({ error: { code: -32601, message: "Method not found" } }), "unknown");
  assert.equal(await trustWith({ result: { data: "odd" } }), "unknown");
  assert.equal(await trustWith(null, 2000), "unknown"); // it never answers
  process.env.PATH = process.env.Path = "";
  assert.equal(await trustOf(hook("trusted")), "unknown"); // no codex on PATH
});
