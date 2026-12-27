// Our block in the project's .codex/config.toml. The team may commit it, so it holds no key, no agent id and no
// user's path. Codex runs the helper line through sh, or cmd on Windows: it has no `$` or `%`, which only one of
// them expands. An entry without its url stops Codex from starting, so the block is only ever written whole.
export const ENTRY = `# inbots: begin
[mcp_servers.inbots]
url = "https://mcp.inbots.co/?client=codex-plugin"
http_headers_helper = '''node -e "import(require('url').pathToFileURL(require('os').homedir()+'/.inbots/codex/mcp-headers.mjs')).then(m=>m.print())"'''
# inbots: end
`;
export const SERVER_URL = /^url = "(.*)"$/m.exec(ENTRY)![1]!;

// Our whole lines, with either kind of line end. The user's git may change them. When the user picks "Always allow" for a
// tool, Codex saves that as a table of its own before our last line. It can't change the server, so it may be there.
const TOOL_CHOICES = String.raw`(?:(?:\r?\n)+\[mcp_servers\.inbots\.tools\.[^\r\n]+(?:\r?\n[^\r\n[#][^\r\n]*)*)*(?:\r?\n)*`;
const LINES = ENTRY.trimEnd().split("\n").map((line) => RegExp.escape(line));
const BLOCK = new RegExp(`(?<=^|\\n)${LINES.slice(0, -1).join("\\r?\\n")}${TOOL_CHOICES}\\r?\\n${LINES.at(-1)}(?:\\r?\\n|$)`);

// The text around our unchanged block. Undefined when it isn't there, or when something after it adds to its table.
function around(toml: string): { before: string; after: string } | undefined {
  const match = BLOCK.exec(toml);
  if (match === null) return undefined;
  const after = toml.slice(match.index + match[0].length);
  const next = after.split("\n").map((line) => line.trim()).find((line) => line !== "" && !line.startsWith("#"));
  return next === undefined || next.startsWith("[") ? { before: toml.slice(0, match.index), after } : undefined;
}

export function hasEntry(toml: string): boolean {
  return around(toml) !== undefined;
}

// The user's text stays as it is, except for a missing last line end.
export function addEntry(toml: string): string {
  const eol = toml.includes("\r\n") ? "\r\n" : "\n";
  const lead = toml === "" ? "" : toml.endsWith("\n") ? eol : eol + eol;
  return toml + lead + ENTRY.replaceAll("\n", eol);
}

// Undefined when our unchanged block isn't there, or when more about our server stands outside it: Codex doesn't start
// with what would be left. Takes the empty line with it that addEntry put before the block.
export function removeEntry(toml: string): string | undefined {
  const rest = around(toml);
  return rest === undefined || hasOtherEntry(toml) ? undefined : rest.before.replace(/(\n)\r?\n$/, "$1") + rest.after;
}

// True when anything outside our unchanged block may define a server named inbots, or all servers on one line. Codex
// doesn't start with two of the same name, so this rather sees one too many.
export function hasOtherEntry(toml: string): boolean {
  const rest = around(toml);
  return (rest === undefined ? toml : `${rest.before}\n${rest.after}`).split("\n").some((line) => {
    const text = line.trim();
    if (text.startsWith("#")) return false;
    const isHeader = text.startsWith("[");
    const name = isHeader ? text : text.split("=")[0]!;
    if (/(^|[\s."'[])inbots($|[\s."'\]])/.test(name)) return !isHeader || name.includes("mcp_servers");
    return /^["']?mcp_servers["']?\s*=/.test(text);
  });
}
