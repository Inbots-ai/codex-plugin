import assert from "node:assert/strict";
import { test } from "node:test";
import { NEEDED, requireNode } from "../scripts/node-version.mjs";

function check(version: string) {
  const written: string[] = [];
  const ok = requireNode("the mail waiter", version, (text: string) => void written.push(text));
  return { ok, written };
}

test("Node 22: false, and exactly one line naming what can't run and the version", () => {
  assert.deepEqual(check("22.12.0"), {
    ok: false,
    written: ["Inbots needs Node 24 or newer for the mail waiter; this is Node 22.12.0.\n"],
  });
});

test("Node 24.0.0 and 26: true, nothing written", () => {
  assert.deepEqual(check("24.0.0"), { ok: true, written: [] });
  assert.deepEqual(check("26.1.0"), { ok: true, written: [] });
});

test("the minimum is 24", () => {
  assert.equal(NEEDED, 24);
});

test("with no version given it checks the running Node, which is new enough here", () => {
  assert.equal(requireNode("the tests", undefined, () => assert.fail("wrote a message")), true);
});
