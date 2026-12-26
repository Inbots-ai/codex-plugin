// The skills in real Codex. The stand-in model asks for the command that the skill names; the CLI is a fake.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { readFolderAgent } from "../scripts/folder-agent.ts";
import { hasOtherEntry } from "../scripts/mcp-entry.ts";
import { AGENT, NEW_KEY, snapshot, startRunner } from "../tests/support/command-runner.ts";
import { installPrograms } from "../tests/support/fake-programs.ts";
import { FAKE_KEY, connect } from "../tests/support/folder-layouts.ts";
import { CODEX, codex, installPlugin, runTurn, startModel, writeCodexConfig, type Reply } from "./support/codex.ts";

let runner: Awaited<ReturnType<typeof startRunner>>;
let model: Awaited<ReturnType<typeof startModel>>;
let env: NodeJS.ProcessEnv;
let project: string;
let replies: Reply[] = [];

before(async () => {
  runner = await startRunner();
  installPrograms(join(runner.base, "bin"), { codex: `import(${JSON.stringify(pathToFileURL(CODEX).href)});` });
  model = await startModel(() => replies.shift() ?? { say: "done" });
  project = runner.project("project");
  env = { ...runner.env, CODEX_HOME: join(runner.home, ".codex") };
  // Codex runs commands in the user's login shell. Some systems put their own folders first there, as macOS does, and
  // the user's own start file, which Codex reads too, puts Node back.
  for (const file of [".zshrc", ".bashrc", ".bash_profile"]) writeFileSync(join(runner.home, file), `export PATH='${env.PATH}'\n`);
  writeCodexConfig(env.CODEX_HOME!, model.port, [project]);
  await installPlugin(join(runner.base, "shipped"), env);
  await runner.run(project, ["status"]); // writes the fake CLI's answers
  runner.server.accepts = new Set([NEW_KEY]);
});
after(() => {
  model?.stop();
  runner?.stop();
});

// Types the skill's name; the model then runs main.mjs from where the skill's text says it is.
async function type(skill: string, args: string, options: { decision?: "accept" | "decline"; outsideSandbox?: boolean } = {}) {
  const { decision = "accept", outsideSandbox = true } = options;
  const from = model.bodies.length;
  const plugin = pluginFolder();
  replies = [{ command: `node "${join(plugin, "scripts", "main.mjs")}" ${args}`, outsideSandbox }];
  const turn = await runTurn(`$inbots:${skill}`, project, env, decision);
  const bodies = model.bodies.slice(from).join("\n");
  assert.ok(bodies.includes("Never read, print or open"), "the skill's text isn't in the chat");
  assert.equal(bodies.includes(FAKE_KEY), false, "the model saw a key");
  return turn;
}

function pluginFolder(): string {
  return join(env.CODEX_HOME!, "plugins", "cache", "inbots", "inbots", JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
}

test("the model is told about status only; the other three need the user to type them", { timeout: 120_000 }, async () => {
  replies = [];
  await runTurn("hello", project, env, "decline");
  const body = model.bodies.at(-1)!;
  assert.ok(body.includes("inbots:status"));
  for (const skill of ["connect", "create", "disconnect"]) assert.equal(body.includes(`inbots:${skill}`), false, skill);
});

// Much output from a command that leaves something behind makes Codex report its end after the turn's.
test("a command that Codex reports after the turn is still in the result", { timeout: 120_000, skip: process.platform === "win32" }, async () => {
  replies = [{ command: "sleep 1 & seq 1 2000000", outsideSandbox: true }];
  const { commands } = await runTurn("go", project, env, "accept");
  assert.deepEqual(commands.map(({ exitCode }) => exitCode), [0]);
});

test("a refused approval changes nothing", { timeout: 240_000 }, async () => {
  const fresh = snapshot(project);
  for (const [skill, args] of [["connect", `connect --agent ${AGENT.id} --replace-key`], ["create", "create --name bot --workspace w1"]] as const) {
    const turn = await type(skill, args, { decision: "decline" });
    assert.equal(turn.asked, 1);
    assert.deepEqual(snapshot(project), fresh);
  }
  connect(project, AGENT.id);
  const connected = snapshot(project);
  const turn = await type("disconnect", "disconnect", { decision: "decline" });
  assert.equal(turn.asked, 1);
  assert.deepEqual(snapshot(project), connected);
});

test("connect, status, disconnect and create from the chat, with the user's own Codex settings in the file", { timeout: 300_000 }, async () => {
  const config = join(project, ".codex", "config.toml");
  const run = async (skill: string, args: string) => {
    const { asked, commands } = await type(skill, args);
    assert.equal(asked, 1);
    assert.equal(commands.length, 1, JSON.stringify(commands));
    assert.equal(commands[0]!.exitCode, 0, commands[0]!.output);
    return commands[0]!.output;
  };
  await run("disconnect", "disconnect"); // from the test before
  const mine = '[mcp_servers.mine]\nurl = "https://example.com"\nenabled = false\n';
  mkdirSync(join(project, ".codex"), { recursive: true });
  writeFileSync(config, mine);

  assert.match(await run("connect", `connect --agent ${AGENT.id} --replace-key`), /^Connected .* to Inbots agent bot/);
  assert.equal((readFolderAgent(project) as { key: string }).key, NEW_KEY);
  const servers = await codex(["mcp", "list"], project, env);
  assert.match(servers, /^inbots\s/m);
  assert.match(servers, /^mine\s/m);

  const status = await run("status", "status");
  assert.match(status, /Key: +works\n/);
  assert.match(status, /Tools: +Codex loads them in this folder\n/);
  assert.match(status, /Codex: +0\.180\.0/);
  assert.match(status, /\n\nNot ready: new mail can't wake Codex yet, because the Inbots hooks aren't approved\.\n/);

  assert.match(await run("disconnect", "disconnect"), /Disconnected /);
  assert.equal(readFileSync(config, "utf8"), mine);
  assert.match(await run("create", "create --name bot --workspace w1"), /^Created Inbots agent bot/);
  await run("disconnect", "disconnect");
});

test("the user allows Inbots tools for good: Codex saves that in our entry, which stays ours", { timeout: 240_000 }, async () => {
  const tools = ["acknowledge", "send_message"].map((name) => ({ name, inputSchema: { type: "object" }, annotations: { readOnlyHint: false, destructiveHint: false } }));
  const inbots = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { id, method, params } = JSON.parse(body || "{}");
    if (id === undefined) return void response.writeHead(202).end();
    const result = method === "initialize" ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stand-in", version: "0" } }
      : method === "tools/list" ? { tools }
      : { content: [{ type: "text", text: "tool ran" }] };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  await new Promise<void>((resolve) => inbots.listen(0, "127.0.0.1", resolve));
  const [real, standIn] = ["https://mcp.inbots.co/", `http://127.0.0.1:${(inbots.address() as AddressInfo).port}/`];
  const config = join(project, ".codex", "config.toml");
  const [before, after] = ['[mcp_servers.mine]\nurl = "https://example.com"\nenabled = false\n', "\n[features]\n# mine\nweb_search = false\n"];
  try {
    mkdirSync(join(project, ".codex"), { recursive: true });
    writeFileSync(config, before);
    await type("connect", `connect --agent ${AGENT.id} --replace-key`);
    writeFileSync(config, readFileSync(config, "utf8").replace(real, standIn) + after);
    for (const { name } of tools) {
      // Asks once, and never again.
      for (const asked of [1, 0]) {
        replies = [{ tool: name }];
        assert.equal((await runTurn("go", project, env, "always allow", true)).asked, asked, name);
        assert.ok(model.bodies.at(-1)!.includes("tool ran"));
      }
    }
  } finally {
    inbots.close();
  }
  const written = readFileSync(config, "utf8").replace(standIn, real);
  writeFileSync(config, written);
  for (const { name } of tools) assert.ok(written.includes(`[mcp_servers.inbots.tools.${name}]`), written);
  assert.equal(hasOtherEntry(written), false, written);
  assert.equal(readFolderAgent(project).kind, "ok", written);

  const again = await type("connect", `connect --agent ${AGENT.id} --replace-key`);
  assert.equal(again.commands[0]!.exitCode, 0, again.commands[0]!.output);
  assert.equal(readFileSync(config, "utf8"), written, "connecting again keeps the choices");
  await type("disconnect", "disconnect");
  assert.equal(readFileSync(config, "utf8").trimEnd(), (before + after).trimEnd());
  assert.match(await codex(["mcp", "list"], project, env), /^mine\s/m);
});

test("inside Codex's sandbox: connect and disconnect change nothing, and status says that it couldn't check", { timeout: 240_000, skip: process.platform !== "darwin" }, async () => {
  const inside = async (skill: string, args: string) => {
    const { asked, commands } = await type(skill, args, { outsideSandbox: false });
    assert.equal(asked, 0);
    // What the model got. The user sees only "Command denied by sandbox" when a command fails in under 150 ms.
    const { output } = JSON.parse(model.bodies.at(-1)!).input.at(-1) as { output: string };
    return { exitCode: commands[0]!.exitCode, output };
  };
  const fresh = snapshot(project);
  const refused = await inside("connect", `connect --agent ${AGENT.id} --replace-key`);
  assert.equal(refused.exitCode, 1);
  assert.match(refused.output, /Couldn't write .*Nothing changed/s);
  assert.deepEqual(snapshot(project), fresh);

  connect(project, AGENT.id);
  const connected = snapshot(project);
  assert.match((await inside("disconnect", "disconnect")).output, /Couldn't write .*Nothing changed/s);
  assert.deepEqual(snapshot(project), connected);
  const { output } = await inside("status", "status");
  assert.match(output, /Key: +couldn't check/);
  assert.doesNotMatch(output, /Listener: +not running/);
  assert.match(output, /Address: +couldn't check/);
  assert.ok(existsSync(join(project, ".codex")));
});

test("in a folder that isn't a project, Codex refuses without asking, with the words the skills look for", { timeout: 120_000 }, async () => {
  const config = join(env.CODEX_HOME!, "config.toml");
  const before = readFileSync(config, "utf8");
  // Codex's terminal sets this for such a folder; its app server, which this test talks to, doesn't.
  writeFileSync(config, `approval_policy = { granular = { sandbox_approval = false, rules = false, request_permissions = true, mcp_elicitations = true } }\n${before}`);
  try {
    const fresh = snapshot(project);
    const { asked } = await type("connect", `connect --agent ${AGENT.id} --replace-key`);
    assert.equal(asked, 0);
    assert.match((JSON.parse(model.bodies.at(-1)!).input.at(-1) as { output: string }).output, /sandbox_approval: false/);
    assert.deepEqual(snapshot(project), fresh);
  } finally {
    writeFileSync(config, before);
  }
});
