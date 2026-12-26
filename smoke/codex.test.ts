// Real Codex (the version `npm run tools` installs) in a fresh home, without a sign-in and without a model.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readHookTrust } from "../scripts/hook-trust.ts";
import { ENTRY } from "../scripts/mcp-entry.ts";
import { refreshHelper } from "../scripts/refresh-helper.ts";
import { installPrograms } from "../tests/support/fake-programs.ts";
import { FAKE_KEY, connect, makeLayouts, tempDir } from "../tests/support/folder-layouts.ts";
import { useHome } from "../tests/support/home.ts";
import { makeCodexHome } from "./support/codex.ts";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const CODEX = join(REPO, "node_modules", "@openai", "codex", "bin", "codex.js");
const base = tempDir();
const home = join(base, "home");
const codexHome = join(base, "codex-home");
let restore: () => void;

before(() => {
  mkdirSync(home);
  makeCodexHome(codexHome);
  restore = useHome(home);
  process.env.CODEX_HOME = codexHome;
});
after(() => restore());

const codex = (args: string[], cwd = base) => execFileSync(process.execPath, [CODEX, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

// As Codex saves it when the user trusts a folder. A single-quoted TOML key takes a Windows path as it is.
function trust(folders: string[]): void {
  writeFileSync(join(codexHome, "config.toml"), [...new Set(folders)].map((folder) => `[projects.'${folder}']\ntrust_level = "trusted"\n`).join("\n"));
}

test("the repo installs as a marketplace and as a plugin", () => {
  codex(["plugin", "marketplace", "add", REPO]);
  codex(["plugin", "add", "inbots@inbots"]);
  assert.match(codex(["plugin", "list"]), /inbots@inbots\s+installed, enabled/);
});

// Changes the saved approvals through Codex itself, as its hooks screen does.
async function saveHooks(change: (hook: { currentHash: string }) => object): Promise<void> {
  const app = spawn(process.execPath, [CODEX, "app-server"], { cwd: base, stdio: ["pipe", "pipe", "ignore"], timeout: 60_000 });
  const closed = new Promise((resolve) => app.on("close", resolve));
  const send = (message: object) => app.stdin.write(`${JSON.stringify(message)}\n`);
  let rest = "";
  let answer: unknown;
  app.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = (rest += chunk).split("\n");
    rest = lines.pop()!;
    for (const { id, result, error } of lines.filter(Boolean).map((line) => JSON.parse(line))) {
      if (id === 2) {
        const value = Object.fromEntries(result.data[0].hooks.map((hook: { key: string; currentHash: string }) => [hook.key, change(hook)]));
        send({ id: 3, method: "config/batchWrite", params: { edits: [{ keyPath: "hooks.state", mergeStrategy: "upsert", value }] } });
      } else if (id === 3) {
        answer = error ?? result.status;
        app.stdin.end();
      }
    }
  });
  send({ id: 1, method: "initialize", params: { clientInfo: { name: "inbots-smoke", version: "0" } } });
  send({ method: "initialized" });
  send({ id: 2, method: "hooks/list", params: { cwds: [base] } });
  await closed;
  assert.equal(answer, "ok");
}

test("Codex tells whether the user has approved the plugin's hooks", { timeout: 240_000 }, async () => {
  const before = { PATH: process.env.PATH, Path: process.env.Path };
  Object.assign(process.env, installPrograms(join(base, "bin"), { codex: `import(${JSON.stringify(pathToFileURL(CODEX).href)});` }));
  const trust = () => readHookTrust(base, 60_000);
  try {
    assert.equal(await trust(), "not-approved");
    await saveHooks(({ currentHash }) => ({ trusted_hash: currentHash }));
    assert.equal(await trust(), "approved");
    await saveHooks(() => ({ enabled: false }));
    assert.equal(await trust(), "off");
    const { version } = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
    appendFileSync(join(codexHome, "plugins", "cache", "inbots", "inbots", version, "scripts", "main.mjs"), "\n");
    assert.equal(await trust(), "changed");
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("Codex loads our entry in exactly the folder layouts we expect", () => {
  const layouts = makeLayouts(base);
  trust(layouts.map(({ cwd }) => cwd).concat(join(base, "repo"), join(base, "repo", "nested")));
  for (const { name, cwd, codexLoads } of layouts) {
    assert.equal(/^inbots\s/m.test(codex(["mcp", "list"], cwd)), codexLoads, name);
  }
});

test("a session sends the folder's key to the MCP server through the entry's helper line", { timeout: 60000 }, async () => {
  const seen: (string | undefined)[] = [];
  let arrived!: () => void;
  const listed = new Promise<void>((resolve) => (arrived = resolve));
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const message = JSON.parse(body || "{}");
      if (message.method !== undefined) seen.push(request.headers.authorization);
      if (message.id === undefined) return void response.writeHead(202).end();
      const result = message.method === "initialize"
        ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stand-in", version: "0" } }
        : { tools: [] };
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
      if (message.method === "tools/list") arrived();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const project = join(base, "project");
  connect(project);
  // The stand-in's address instead of the real server's; the rest of the entry is as shipped.
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  writeFileSync(join(project, ".codex", "config.toml"), ENTRY.replace("https://mcp.inbots.co/", url));
  trust([project]);
  refreshHelper();
  assert.ok(existsSync(join(home, ".inbots", "codex", "mcp-headers.mjs")));

  const app = spawn(process.execPath, [CODEX, "app-server"], { cwd: project, stdio: ["pipe", "pipe", "pipe"] });
  let log = "";
  app.stderr.setEncoding("utf8").on("data", (chunk: string) => (log += chunk));
  const send = (message: object) => app.stdin.write(`${JSON.stringify(message)}\n`);
  let buffer = "";
  app.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    log += chunk;
    const lines = (buffer += chunk).split("\n");
    buffer = lines.pop()!;
    if (lines.some((line) => line !== "" && JSON.parse(line).id === 1)) {
      send({ method: "initialized" });
      send({ id: 2, method: "thread/start", params: { cwd: project } });
    }
  });
  send({ id: 1, method: "initialize", params: { clientInfo: { name: "inbots-smoke", version: "0" } } });

  const closed = new Promise((resolve) => app.on("close", resolve));
  let timer: NodeJS.Timeout;
  const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), 40000)));
  const outcome = await Promise.race([listed, late]);
  clearTimeout(timer!);
  app.stdin.end();
  await closed;
  server.close();
  assert.equal(log.includes(FAKE_KEY), false, "Codex's output has the key");
  assert.notEqual(outcome, "late", `the stand-in was never asked for its tools; Codex said:\n${log.slice(-3000)}`);
  assert.ok(seen.length >= 2 && seen.every((header) => header === `Bearer ${FAKE_KEY}`), `${seen.length} requests, not all with the key`);
});
