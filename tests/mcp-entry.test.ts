import assert from "node:assert/strict";
import { test } from "node:test";
import { ENTRY, addEntry, hasEntry, hasOtherEntry, removeEntry } from "../scripts/mcp-entry.ts";

test("adding and removing the entry leaves the user's text as it was, except for a missing last line end", () => {
  const texts = ["", "\n", 'model = "x"\n', 'model = "x"\n\n', "# é ✓\r\n[features]\r\na = true\r\n", "[a]\n\n\n"];
  for (const text of texts) {
    const added = addEntry(text);
    assert.ok(hasEntry(added), JSON.stringify(text));
    assert.equal(hasOtherEntry(added), false);
    assert.equal(/[^\r]\n/.test(added) && added.includes("\r\n"), false, "mixed line ends");
    assert.equal(removeEntry(added), text);
  }
  assert.equal(removeEntry(addEntry("a = 1")), "a = 1\n");
  assert.equal(removeEntry(`${addEntry("a = 1\n")}\n[later]\n`), "a = 1\n\n[later]\n");
});

test("a changed entry isn't ours to remove", () => {
  for (const text of ["", ENTRY.replace("mcp.inbots.co", "example.com"), `${ENTRY}enabled = false\n`]) assert.equal(removeEntry(text), undefined);
});

test("every way to define another inbots server is seen, and nothing else", () => {
  const others = [
    "[mcp_servers.inbots]",
    '[mcp_servers."inbots"]',
    "[ mcp_servers . 'inbots' ] # x",
    "[mcp_servers.inbots.env]",
    '[mcp_servers]\ninbots = { url = "x" }',
    '[mcp_servers]\ninbots.url = "x"',
    'mcp_servers.inbots.url = "x"',
    'mcp_servers = { other = { url = "x" } }',
  ];
  for (const text of others) {
    assert.ok(hasOtherEntry(text), text);
    assert.ok(hasOtherEntry(`${ENTRY}\n${text}\r\n`), text);
  }
  for (const text of ["# [mcp_servers.inbots]", '[mcp_servers.other]\nurl = "https://inbots.example"', '[plugins."inbots@inbots"]\nenabled = true', "[mcp_servers.inbots2]", "[projects.'/x/inbots']"]) {
    assert.equal(hasOtherEntry(text), false, text);
  }
});
