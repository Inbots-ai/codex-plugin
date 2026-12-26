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

// What Codex 0.180.0 writes when the user picks "Always allow" for a tool.
const ALLOWED = '[mcp_servers.inbots.tools.acknowledge]\napproval_mode = "approve"\n';
const allow = (toml: string, tables: string) => toml.replace("# inbots: end", () => `${tables}# inbots: end`);

test("the user's choices per tool, which Codex saves inside our entry, leave it ours and go with it", () => {
  const choices = [ALLOWED, `\n${ALLOWED}`, `${ALLOWED}output_token_limit = 9\n\n[mcp_servers.inbots.tools."list_task"]\napproval_mode = "prompt"\n`];
  for (const tables of choices) {
    for (const [before, after] of [["", ""], ['model = "x"\n', "\n[later]\na = 1\n"]] as const) {
      const text = allow(addEntry(before), tables) + after;
      for (const toml of [text, text.replaceAll("\n", "\r\n")]) {
        assert.ok(hasEntry(toml), toml);
        assert.equal(hasOtherEntry(toml), false, toml);
        assert.equal(removeEntry(toml)!.replaceAll("\r\n", "\n"), before + after);
      }
    }
  }
});

test("a changed entry isn't ours to remove", () => {
  for (const text of ["", ENTRY.replace("mcp.inbots.co", "example.com"), `${ENTRY}enabled = false\n`, allow(ENTRY, "enabled = false\n"), allow(ENTRY, `[mcp_servers.inbots.env]\na = "b"\n`), allow(ENTRY, `${ALLOWED}[mcp_servers.other]\n`), `${ENTRY}\n${ALLOWED}`]) {
    assert.equal(removeEntry(text), undefined, text);
  }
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
