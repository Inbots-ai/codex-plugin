// Our block in the project's .codex/config.toml. The team may commit it, so it holds no key, no agent id and no
// user's path. Codex runs the helper line through sh, or cmd on Windows: it has no `$` or `%`, which only one of
// them expands. An entry without its url stops Codex from starting, so the block is only ever written whole.
export const ENTRY = `# inbots: begin
[mcp_servers.inbots]
url = "https://mcp.inbots.co/?client=codex-plugin"
http_headers_helper = '''node -e "import(require('url').pathToFileURL(require('os').homedir()+'/.inbots/codex/mcp-headers.mjs')).then(m=>m.print())"'''
# inbots: end
`;

// True when the file has our block unchanged, and nothing after it adds to its table.
export function hasEntry(toml: string): boolean {
  const text = `\n${toml.replaceAll("\r\n", "\n")}\n`;
  const at = text.indexOf(`\n${ENTRY}`);
  if (at === -1) return false;
  const next = text.slice(at + 1 + ENTRY.length).split("\n").map((line) => line.trim()).find((line) => line !== "" && !line.startsWith("#"));
  return next === undefined || next.startsWith("[");
}
