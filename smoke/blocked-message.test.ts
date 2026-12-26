// What Codex does with an Inbots message that its automatic reviewer blocks or the user refuses. The text that the plugin
// gives a session about this (scripts/session-start.ts) counts on it. The stand-in model is the reviewer too.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { AGENT, NEW_KEY, startRunner } from "../tests/support/command-runner.ts";
import { runTurn, startModel, writeCodexConfig, type Reply } from "./support/codex.ts";

let runner: Awaited<ReturnType<typeof startRunner>>;
let model: Awaited<ReturnType<typeof startModel>>;
let env: NodeJS.ProcessEnv;
let project: string;
let replies: Reply[] = [];
let reviews: ("allow" | "deny")[] = [];
let sent: string[] = [];

const inbots = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const { id, method, params } = JSON.parse(body || "{}");
  if (id === undefined) return void response.writeHead(202).end();
  if (method === "tools/call") sent.push(params.arguments.content);
  const result = method === "initialize" ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stand-in", version: "0" } }
    : method === "tools/list" ? { tools: [{ name: "send_message", inputSchema: { type: "object", properties: { content: { type: "string" } } }, annotations: { readOnlyHint: false } }] }
    : { content: [{ type: "text", text: "tool ran" }] };
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
});

before(async () => {
  runner = await startRunner();
  await new Promise<void>((resolve) => inbots.listen(0, "127.0.0.1", resolve));
  model = await startModel((request) => {
    if (!request.includes("judging one planned coding-agent action")) return replies.shift() ?? { say: "done" };
    const outcome = reviews.shift();
    assert.ok(outcome, "a review nobody expected");
    return { say: JSON.stringify({ risk_level: outcome === "deny" ? "high" : "low", user_authorization: "low", outcome, rationale: "made-up reason" }) };
  });
  project = runner.project("project");
  env = { ...runner.env, CODEX_HOME: join(runner.home, ".codex") };
  runner.server.accepts = new Set([NEW_KEY]);
  assert.equal((await runner.run(project, ["connect", "--agent", AGENT.id, "--replace-key"])).code, 0);
  const config = join(project, ".codex", "config.toml");
  writeFileSync(config, readFileSync(config, "utf8").replace("https://mcp.inbots.co/", `http://127.0.0.1:${(inbots.address() as AddressInfo).port}/`));
});
after(() => {
  model?.stop();
  inbots.close();
  runner?.stop();
});

// One turn in which the model sends these messages, one after the other. Returns what the model got for each.
async function send(reviewer: "auto_review" | "user", messages: string[]) {
  writeCodexConfig(env.CODEX_HOME!, model.port, [project]);
  const config = join(env.CODEX_HOME!, "config.toml");
  writeFileSync(config, `approval_policy = "on-request"\napprovals_reviewer = "${reviewer}"\n${readFileSync(config, "utf8")}`);
  sent = [];
  replies = messages.map((content) => ({ tool: "send_message", args: { content } }));
  const { asked } = await runTurn("go", project, env, "decline", true);
  const items: { type: string; output?: unknown }[] = JSON.parse(model.bodies.at(-1)!).input;
  return { asked, results: items.filter(({ type }) => type === "function_call_output").map(({ output }) => JSON.stringify(output)) };
}

test("the reviewer blocks a message: it doesn't go out, the model learns why, and a harmless one after it does", { timeout: 120_000 }, async () => {
  reviews = ["deny", "allow"];
  const { asked, results } = await send("auto_review", ["the reply", "the fixed line"]);
  assert.deepEqual(sent, ["the fixed line"]);
  assert.equal(asked, 0);
  assert.match(results[0]!, /rejected.*made-up reason/s);
  assert.match(results[1]!, /tool ran/);
});

test("the user refuses a message: it doesn't go out, and the model learns that it was the user", { timeout: 120_000 }, async () => {
  const { asked, results } = await send("user", ["the reply"]);
  assert.deepEqual(sent, []);
  assert.equal(asked, 1);
  assert.match(results[0]!, /user rejected MCP tool call/);
});
