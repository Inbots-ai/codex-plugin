// Real Codex (the version `npm run tools` installs) in a fresh home: the plugin installed, a stand-in for the model that
// answers as the test says, and no sign-in.
import { execFile, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
export const CODEX = join(REPO, "node_modules", "@openai", "codex", "bin", "codex.js");

// A command the model asks to run, an Inbots tool it calls, or what it says.
export type Reply = { command: string; outsideSandbox: boolean } | { tool: string; args?: object } | { say: string };

export async function startModel(reply: (request: string) => Reply) {
  const bodies: string[] = []; // every request, whole
  const http = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      if (!request.url?.includes("/responses")) return void response.writeHead(404).end("{}");
      bodies.push(body);
      const id = String(bodies.length);
      const next = reply(body);
      const item = "say" in next
        ? { type: "message", id: `m${id}`, role: "assistant", content: [{ type: "output_text", text: next.say }] }
        : "tool" in next
        ? { type: "function_call", id: `f${id}`, call_id: `c${id}`, namespace: "mcp__inbots", name: next.tool, arguments: JSON.stringify(next.args ?? {}) }
        : { type: "function_call", id: `f${id}`, call_id: `c${id}`, name: "exec_command", arguments: JSON.stringify({ cmd: next.command, yield_time_ms: 30_000, ...(next.outsideSandbox && { sandbox_permissions: "require_escalated", justification: "Go on?" }) }) };
      const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      response.writeHead(200, { "content-type": "text/event-stream" });
      send("response.created", { response: { id } });
      send("response.output_item.done", { output_index: 0, item });
      send("response.completed", { response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
      response.end();
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  return { bodies, port: (http.address() as AddressInfo).port, stop: () => void http.close() };
}

// A stand-in for the Inbots server, with one tool. `called` gets what each call of the tool was given.
export async function startInbots(called: (args: { content?: string }) => void) {
  const http = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { id, method, params } = JSON.parse(body || "{}");
    if (id === undefined) return void response.writeHead(202).end();
    if (method === "tools/call") called(params.arguments);
    const result = method === "initialize" ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stand-in", version: "0" } }
      : method === "tools/list" ? { tools: [{ name: "send_message", inputSchema: { type: "object", properties: { content: { type: "string" } } }, annotations: { readOnlyHint: false } }] }
      : { content: [{ type: "text", text: "tool ran" }] };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  return {
    // Leads a connected folder's entry here.
    use: (folder: string) => {
      const config = join(folder, ".codex", "config.toml");
      writeFileSync(config, readFileSync(config, "utf8").replace("https://mcp.inbots.co/", `http://127.0.0.1:${(http.address() as AddressInfo).port}/`));
    },
    stop: () => void http.close(),
  };
}

// Creates the CODEX_HOME, with a folder where Codex wants to open a lock file before it copies github.com/openai/plugins
// into .tmp/plugins. So it logs a warning and leaves that out. Codex 0.180.0 has no setting for this that keeps plugins and
// hooks on. The copy is made with git, which goes on when Codex ends: it then looks like a process that the plugin left
// behind, and still writes into the test's folder while that is being deleted.
export function makeCodexHome(codexHome: string): void {
  mkdirSync(join(codexHome, ".tmp", "plugins.sync.lock"), { recursive: true });
}

export function writeCodexConfig(codexHome: string, port: number, trusted: string[]): void {
  makeCodexHome(codexHome);
  writeFileSync(join(codexHome, "config.toml"), `model = "stand-in"
model_provider = "stand-in"
[model_providers.stand-in]
name = "stand-in"
base_url = "http://127.0.0.1:${port}/v1"
wire_api = "responses"
${trusted.map((folder) => `[projects.'${folder}']\ntrust_level = "trusted"\n`).join("")}`);
}

// Only what a user gets: the files that git has.
export async function installPlugin(shipped: string, env: NodeJS.ProcessEnv): Promise<void> {
  for (const file of execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: REPO, encoding: "utf8" }).split("\n").filter(Boolean)) {
    cpSync(join(REPO, file), join(shipped, file));
  }
  await codex(["plugin", "marketplace", "add", shipped], shipped, env);
  await codex(["plugin", "add", "inbots@inbots"], shipped, env);
}

export async function codex(args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
  const run = promisify(execFile)(process.execPath, [CODEX, ...args], { cwd, env, timeout: 60_000 });
  run.child.stdin!.end();
  return (await run).stdout;
}

// The real Inbots server must not see a fake key. With its url, because the folder may have no entry yet.
const OFFLINE = ["-c", 'mcp_servers.inbots={url="http://127.0.0.1:9/",enabled=false}'];

export type Turn = { asked: number; commands: { status: string; exitCode: number | null; output: string }[] };

// One prompt in a new session. `decision` answers each approval question; "always allow" is only for a tool. `ownServer`:
// the folder's entry already leads to a stand-in.
export async function runTurn(text: string, cwd: string, env: NodeJS.ProcessEnv, decision: "accept" | "decline" | "always allow", ownServer = false): Promise<Turn> {
  const app = spawn(process.execPath, [CODEX, ...(ownServer ? [] : OFFLINE), "app-server"], { cwd, env, stdio: ["pipe", "pipe", "pipe"], timeout: 90_000 });
  const closed = new Promise<void>((resolve) => app.on("close", () => resolve()));
  const turn: Turn = { asked: 0, commands: [] };
  const send = (message: object) => app.stdin.write(`${JSON.stringify(message)}\n`);
  let log = "";
  let rest = "";
  // Codex reports a command's end apart from its result, so with a model that answers at once the turn can end first.
  const running = new Set<string>();
  let turnEnded = false;
  app.stderr.setEncoding("utf8").on("data", (chunk: string) => (log += chunk));
  try {
    await new Promise<void>((resolve, reject) => {
      app.on("close", () => reject(new Error(`Codex ended before the turn did: ${log.slice(-3000)}`)));
      app.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        log += chunk;
        const lines = (rest += chunk).split("\n");
        rest = lines.pop()!;
        for (const { id, method, params, result, error } of lines.filter(Boolean).map((line) => JSON.parse(line))) {
          if (error !== undefined) reject(new Error(JSON.stringify(error)));
          else if (method === undefined && id === 1) {
            send({ method: "initialized" });
            send({ id: 2, method: "thread/start", params: { cwd } });
          } else if (method === undefined && id === 2) {
            send({ id: 3, method: "turn/start", params: { threadId: result.thread.id, input: [{ type: "text", text }] } });
          } else if (method !== undefined && id !== undefined) {
            turn.asked++;
            if (method === "mcpServer/elicitation/request" && decision === "decline") send({ id, result: { action: "decline" } });
            else send({ id, result: decision === "always allow" ? { action: "accept", content: {}, _meta: { persist: "always" } } : { decision } });
          } else if (method === "item/started" && params.item.type === "commandExecution") {
            running.add(params.item.id);
          } else if (method === "item/completed" && params.item.type === "commandExecution") {
            running.delete(params.item.id);
            turn.commands.push({ status: params.item.status, exitCode: params.item.exitCode, output: (params.item.aggregatedOutput ?? "").replaceAll("\r\n", "\n") });
          } else if (method === "turn/completed") {
            turnEnded = true;
            setTimeout(() => reject(new Error(`Codex never reported the end of a command: ${log.slice(-3000)}`)), 10_000).unref();
          }
        }
        if (turnEnded && running.size === 0) resolve();
      });
      send({ id: 1, method: "initialize", params: { clientInfo: { name: "inbots-smoke", version: "0" }, capabilities: { experimentalApi: true } } });
    });
  } finally {
    app.stdin.end();
    await closed;
  }
  return turn;
}
