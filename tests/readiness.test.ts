import assert from "node:assert/strict";
import { test } from "node:test";
import { readiness, type Facts } from "../scripts/readiness.ts";

const fine: Facts = {
  agentId: "a1", app: "terminal", cliProblem: undefined, key: "works", tools: "loaded", agent: "ok", listener: "running",
  address: "works", hooks: "approved", chatHasTools: true, wakes: "this", waitingFails: undefined, command: "node main.mjs status",
};
const says = (changed: Partial<Facts>) => readiness({ ...fine, ...changed });

test("ready, and which chat new mail wakes", () => {
  assert.equal(says({}), "Ready: new mail wakes this chat.");
  assert.equal(says({ wakes: "another" }), "New mail wakes another chat with this agent. To move it here, start a new chat.");
  assert.equal(says({ wakes: "some" }), "New mail wakes a chat in this folder.");
});

test("hooks that aren't approved: the steps of the app the user is in, or of both", () => {
  const cause = "Not ready: new mail can't wake Codex yet, because the Inbots hooks aren't approved.\n";
  const terminal = '1. Type /hooks\n2. Press t to trust them\n3. Send any message, for example "hi"';
  const desktop = '1. Open Settings, then Plugins, then Inbots\n2. Under Hooks, trust the Inbots hooks\n3. Come back to this chat and send any message, for example "hi"';
  assert.equal(says({ hooks: "not-approved" }), cause + terminal);
  assert.equal(says({ hooks: "not-approved", app: "desktop" }), cause + desktop);
  assert.equal(says({ hooks: "not-approved", app: "unknown" }), `${cause}In the terminal:\n${terminal}\nIn the desktop app:\n${desktop}`);
});

// In this order: with everything from one cause on broken, that cause is the one the user gets.
const CAUSES: [Partial<Facts>, RegExp][] = [
  [{ cliProblem: "The Inbots CLI isn't installed." }, /CLI isn't installed/],
  [{ key: "rejected" }, /key no longer works here\.\n1\. Type \$inbots:connect a1$/],
  [{ tools: "not-loaded" }, /doesn't load this folder's Inbots tools/],
  [{ agent: "not-set-up" }, /inbots agent setup --agent a1\n2\. Type \$inbots:status$/],
  [{ listener: "stopped" }, /no Inbots listener runs/],
  [{ address: "dead" }, /public address.*\n1\. .*ngrok http 7777\n2\. .*--force\n3\. Type \$inbots:status$/],
  [{ hooks: "off" }, /switched off/],
  [{ chatHasTools: false }, /started before the folder was connected.*\n1\. Type \/new\n2\. Type \$inbots:status$/],
  [{ waitingFails: "disk full" }, /waiting for new mail fails: disk full/],
  [{ wakes: "none" }, /no chat is waiting/],
];

test("the first thing that's missing, in the order in which the user can fix it", () => {
  CAUSES.forEach(([, pattern], index) => {
    const text = says(Object.assign({}, ...CAUSES.slice(index).map(([broken]) => broken)));
    assert.match(text, /^Not ready: /);
    assert.match(text, pattern);
  });
  assert.match(says({ tools: "no-entry" }), /entry in \.codex\/config\.toml is missing or was changed/);
  assert.match(says({ hooks: "changed" }), /changed since you approved them.*\n1\. Quit Codex.*\n2\. Choose "Trust all and continue"/);
});

test("what couldn't be checked is never called ready, and never hides something that's missing", () => {
  for (const fact of ["key", "tools", "listener", "address", "hooks", "wakes"] as const) {
    assert.match(says({ [fact]: "unknown" }), /^Can't tell yet: couldn't check .+\.\n1\. Run this in a terminal: node main\.mjs status$/);
  }
  assert.match(says({ key: "unknown", hooks: "not-approved" }), /^Not ready: /);
});
