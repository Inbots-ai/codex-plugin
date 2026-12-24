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
