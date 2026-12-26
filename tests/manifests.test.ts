import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));

test("the plugin and the marketplace are both named inbots, and the versions match", () => {
  const plugin = read(".codex-plugin/plugin.json");
  const marketplace = read(".agents/plugins/marketplace.json");
  assert.equal(plugin.name, "inbots");
  assert.equal(marketplace.name, "inbots");
  assert.deepEqual(marketplace.plugins.map((entry: { name: string }) => entry.name), ["inbots"]);
  assert.equal(plugin.version, read("package.json").version);
});

test("no dependencies: Codex doesn't install them", () => {
  assert.equal(read("package.json").dependencies, undefined);
});

test("all four skills say what to do when Codex refuses without asking the user, before the rule for a refused approval", () => {
  const rules = ["connect", "create", "disconnect", "status"].map((skill) => {
    const points = readFileSync(new URL(`../skills/${skill}/SKILL.md`, import.meta.url), "utf8").split(/\r?\n(?=- )/);
    const at = points.findIndex((point) => point.includes("`sandbox_approval` is false"));
    assert.ok(at > 0, skill);
    assert.match(points[at + 1]!, /^- If the approval is refused/, skill);
    assert.ok(points[at]!.includes(`Type \`/permissions\`, choose "Ask for approval", then type \`$inbots:${skill}\` again`), skill);
    return points[at]!.replace(`$inbots:${skill}`, "");
  });
  assert.equal(new Set(rules).size, 1);
});

test("create and connect ask with Codex's own choices, and never with a page or form", () => {
  const [create, connect] = ["create", "connect"].map((skill) => readFileSync(new URL(`../skills/${skill}/SKILL.md`, import.meta.url), "utf8").replace(/\s+/g, " "));
  const rule = (text: string) => text.split(" - ").find((point) => point.includes("`request_user_input_async`"));
  // When the turn ends, Codex takes unanswered questions off the screen.
  assert.match(rule(create!)!, /every open question in one call.*Keep your turn going until you have them all.*Never fill in an answer yourself.*Without that tool, ask one plain question per message.*Never build a page or a form/);
  assert.equal(rule(connect!), rule(create!));
  // The tool preselects the first answer, so that one must not cost an agent its key.
  assert.match(connect!, /offer "No, change nothing" first.*then "Yes, give NAME a new key"/);
});
