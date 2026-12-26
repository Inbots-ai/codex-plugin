import assert from "node:assert/strict";
import { test } from "node:test";
import { readiness, type Facts } from "../scripts/readiness.ts";

const fine: Facts = {
  agentId: "a1", config: "/project/.codex/config.toml", app: "terminal", cliProblem: undefined, key: "works", tools: "loaded", agent: "ok", listener: "running",
  address: "works", listensOn: { url: "https://x.example", port: 7777 }, hooks: "approved", currentKey: true, thread: "t1", wakes: { thread: "t1" }, waitingFails: undefined, command: "node main.mjs status",
};
const says = (changed: Partial<Facts>) => readiness({ ...fine, ...changed });

test("ready, and which chat new mail wakes", () => {
  assert.equal(says({}), "Ready: new mail wakes this chat.");
  assert.equal(says({ wakes: { thread: "t2" } }), "New mail wakes another chat with this agent, because only the newest chat is woken.\n1. Type /new\n2. Type $inbots:status");
  assert.equal(says({ app: "none", thread: undefined }), "New mail wakes the chat t1.");
  assert.equal(says({ wakes: "closed" }), "No open chat is sure to be woken. Open Codex in this folder and send any message.");
});

test("hooks that aren't approved: the steps of the app the user is in, or of both", () => {
  const cause = "Not ready: new mail can't wake Codex yet, because the Inbots hooks aren't approved.\n";
  const terminal = '1. Type /hooks\n2. Press t to trust them. This also trusts any other hooks waiting for your review.\n3. Press Esc to close the list\n4. Send any message, for example "hi"';
  const desktop = '1. Open Settings, then Hooks (in the left menu, under Coding)\n2. Click Inbots, and turn on all three: SessionStart, SessionEnd and Stop\n3. Come back to this chat and send any message, for example "hi"';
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
  [{ address: "dead" }, /public address.*\n1\. .*ngrok http 7777\n2\. If it shows another address than https:\/\/x\.example, .*--force\n3\. Type \$inbots:status$/],
  [{ hooks: "off" }, /switched off/],
  [{ currentKey: false }, /started before the folder got its current key.*\n1\. Type \/new\n2\. Type \$inbots:status$/],
  [{ waitingFails: "disk full" }, /waiting for new mail fails: disk full\n1\. Wait a minute.*\n2\. Type \$inbots:status\n3\. If it still says this, quit Codex/],
  [{ wakes: "none" }, /no chat is waiting/],
];

test("the first thing that's missing, in the order in which the user can fix it", () => {
  CAUSES.forEach(([, pattern], index) => {
    const text = says(Object.assign({}, ...CAUSES.slice(index).map(([broken]) => broken)));
    assert.match(text, /^Not ready: /);
    assert.match(text, pattern);
  });
  assert.match(says({ tools: "no-entry" }), /is missing or was changed\.\n1\. Open \/project\/\.codex\/config\.toml and delete every part whose heading starts with \[mcp_servers\.inbots,/);
  assert.match(says({ wakes: "none", hooks: "unknown" }), /couldn't be checked\.\n1\. Type \/hooks\n2\. Press t .*\n3\. Press Esc.*\n4\. Send any message.*\n5\. Type \$inbots:status$/);
  assert.match(says({ hooks: "changed" }), /changed since you approved them.*\n1\. Quit Codex.*\n2\. Choose "Trust all and continue"/);
});

test("what couldn't be checked is never called ready, and never hides something that's missing", () => {
  for (const fact of ["key", "tools", "listener", "address", "hooks", "wakes"] as const) {
    assert.match(says({ [fact]: "unknown" }), /^Can't tell yet: couldn't check .+\.\n1\. Run this in a terminal: node main\.mjs status$/);
  }
  assert.match(says({ currentKey: undefined }), /^Can't tell yet: /);
  assert.match(says({ app: "none", key: "unknown" }), /1\. Run this again: node/);
  assert.match(says({ key: "unknown", hooks: "not-approved" }), /^Not ready: /);
});
