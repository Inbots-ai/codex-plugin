// The whole wake with real Codex and the real Inbots CLI (the versions `npm run tools` installs): the plugin's hooks, the
// detached waiter, `codex queue`, and a stand-in for the model. A fresh home, a made-up agent, no sign-in.
// "The server" is `codex app-server` over stdin and stdout, which works the same on every OS.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, cpSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { delimiter, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { ENTRY } from "../scripts/mcp-entry.ts";
import { refreshHelper } from "../scripts/refresh-helper.ts";
import { readProcess } from "../scripts/process-info.ts";
import { listWaiters, stopWaiters } from "../scripts/waiters.ts";
import { readError, readMark, readPending, removePending } from "../scripts/waiter-files.ts";
import { installPrograms } from "../tests/support/fake-programs.ts";
import { FAKE_KEY, connect, tempDir } from "../tests/support/folder-layouts.ts";
import { useHome } from "../tests/support/home.ts";
import { makeCodexHome, startInbots } from "./support/codex.ts";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const CODEX = join(REPO, "node_modules", "@openai", "codex", "bin", "codex.js");
const INBOTS = join(REPO, "node_modules", "@inbots", "cli", "dist", "inbots.js");
const AGENT = "smoke_agent";
const NOTICE = "[Inbots plugin] New mail: 1 task update. Call check_inbox and list_task.";
// The real Inbots server must not see the fake key. The entry itself has to stay as shipped.
const OFFLINE = ["-c", "mcp_servers.inbots.enabled=false"];

const base = tempDir();
const home = join(base, "home");
const project = join(base, "project");
const newProject = join(base, "new project");
const codexHome = join(base, "codex-home");
const asked: string[] = []; // everything the model was sent, one entry per request
const tools: string[] = []; // the tools it was offered, as JSON, one entry per request
let undoHome: () => void;
let model: ReturnType<typeof createServer>;
let release: Promise<void> | undefined; // the model answers only after this
let waiterInbots: ReturnType<typeof createServer>;
let unhandled = 1; // messages that wait for the agent on Inbots, for the waiter's question
let questions = 0;
let env: NodeJS.ProcessEnv;
let server: Server;

before(async () => {
  mkdirSync(home);
  makeCodexHome(codexHome);
  undoHome = useHome(home);
  const load = (script: string) => `import(${JSON.stringify(pathToFileURL(script).href)});`;
  env = { ...installPrograms(join(base, "bin"), { codex: load(CODEX), inbots: load(INBOTS) }), CODEX_HOME: codexHome };
  if (process.platform !== "win32") env.PATH += `${delimiter}/usr/local/bin`; // git, on some machines
  connect(project, AGENT);
  setUpAgent();
  model = await startModel();
  waiterInbots = await startWaiterInbots();
  const port = (model.address() as AddressInfo).port;
  writeFileSync(join(codexHome, "config.toml"), `model = "stand-in"
model_provider = "stand-in"
[model_providers.stand-in]
name = "stand-in"
base_url = "http://127.0.0.1:${port}/v1"
wire_api = "responses"
${[project, newProject].map((folder) => `[projects.'${folder}']\ntrust_level = "trusted"\n`).join("")}`);
  // Only what a user gets. Codex reads the whole plugin before each hook, so node_modules would also make every hook slow.
  const shipped = join(base, "shipped");
  for (const file of execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: REPO, encoding: "utf8" }).split("\n").filter(Boolean)) {
    cpSync(join(REPO, file), join(shipped, file));
  }
  await codex(["plugin", "marketplace", "add", shipped]);
  await codex(["plugin", "add", "inbots@inbots"]);
  server = await startServer();
  await trustHooks();
});

after(async () => {
  await server?.stop().catch((error) => console.error(error));
  const left = [...(await stopWaiters(AGENT, project)), ...(await stopWaiters(AGENT, newProject))];
  // Whatever happened above, no waiter may stay behind.
  for (const { pid } of [...left, ...listWaiters(AGENT)]) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
  model?.close();
  waiterInbots?.close();
  undoHome();
});

test("mail wakes an idle session, also after Codex's server restarts, and a one-shot run changes nothing", { timeout: 240_000 }, async () => {
  const { thread } = await server.call<{ thread: { id: string } }>("thread/start", { cwd: project });
  await prompt(thread.id, "hello");
  await until("the model gets the session-start message", () => asked.some((text) => text.includes(`Inbots`) && text.includes("not typed by the user")));
  await until("a waiter listens", () => listWaiters(AGENT).some(({ listening }) => listening));
  const [waiter, ...others] = listWaiters(AGENT);
  assert.deepEqual([waiter?.thread, waiter?.folder, others], [thread.id, project, []]);
  await until("Stop leaves its mark", () => readMark(AGENT, thread.id)?.event === "Stop");

  await notified("the first notice");
  // Without the Stop hook, the second would take 10 minutes.
  await notified("the second notice");

  // Mail that the agent handles in the turn of a notice, as it does when it checks its inbox.
  await until("the second turn ends", () => readMark(AGENT, thread.id)?.event === "Stop" && readPending(AGENT).length === 0);
  let answer!: () => void;
  release = new Promise((resolve) => (answer = resolve));
  const stopped = readMark(AGENT, thread.id)?.id;
  await notified("the third notice");
  await until("the waiter has rung", () => readPending(AGENT).length === 0);
  queueEvent();
  await until("the waiter holds the event back", () => readPending(AGENT).length === 1);
  const notices = asked.length;
  [unhandled, questions, release] = [0, 0, undefined];
  answer();
  await until("the third turn ends", () => readMark(AGENT, thread.id)?.id !== stopped);
  await until("the held event is gone", () => readPending(AGENT).length === 0);
  assert.equal(questions, 2, "the waiter asks check_inbox and list_task");
  unhandled = 1;
  await notified("the fourth notice");
  assert.equal(asked.length, notices + 1, "a notice for mail that was already handled");

  const before = asked.length;
  await codex(["exec", ...OFFLINE, "--skip-git-repo-check", "one-shot"]);
  assert.ok(asked.length > before);
  assert.deepEqual(listWaiters(AGENT).map(({ pid, leftBehind }) => [pid, leftBehind]), [[waiter?.pid, false]]);

  await server.stop();
  await until("SessionEnd leaves its mark", () => readMark(AGENT, thread.id)?.event === "SessionEnd");
  const closed = readMark(AGENT, thread.id);
  // Codex refuses this while the thread is open.
  await codex(["exec", ...OFFLINE, "--skip-git-repo-check", "resume", thread.id, "one-shot again"]);
  const mark = readMark(AGENT, thread.id);
  assert.equal(mark?.event, "SessionEnd", "the one-shot run looked like the session coming back");
  // On a slow computer its hooks may not know what runs them. One that does leaves no mark of its own.
  if (mark?.id !== closed?.id) assert.equal(mark?.server, undefined, "the one-shot run was taken for a session");
  server = await startServer();
  await server.call("thread/resume", { threadId: thread.id });
  await notified("a notice after the restart", 60_000);
  assert.equal(listWaiters(AGENT)[0]?.pid, waiter?.pid, "the same waiter");

  assert.ok(ours().some((line) => line.startsWith(`${waiter?.pid} `)), "ours() finds the plugin's processes");
  // A Stop hook that still runs would start another waiter.
  await until("the last turn ends", () => readMark(AGENT, thread.id)?.event === "Stop");
  await server.stop();
  await until("the session ends", () => readMark(AGENT, thread.id)?.event === "SessionEnd");

  assert.deepEqual(await stopWaiters(AGENT, project), []);
  assert.deepEqual(listWaiters(AGENT), []);
  // It removes its lock just before it exits, so stopWaiters can return a moment too early.
  await until("the waiter's process is gone", () => readProcess(waiter!.pid) === "gone");
  // Otherwise Codex's own git could be what is left. See makeCodexHome.
  assert.deepEqual(readdirSync(join(codexHome, ".tmp")).filter((name) => /^plugins(-clone.*|\.sha)?$/.test(name)), [], "Codex copied openai/plugins");
  // Neither may anything it started, such as `inbots agent events`.
  await until("no process of the plugin is left", () => ours().length === 0, 30_000, () => ours().join("\n"));
  assert.equal(asked.join().includes(FAKE_KEY), false, "the model saw the key");
});

// Why the last step of connect and create is a new chat (/new), and not a restart. The server stays the same all the time.
test("a chat started after connecting has the Inbots tools and is woken by mail, without a restart", { timeout: 120_000 }, async (t) => {
  // The test above closes its chat right after a notice. The waiter then keeps the event, to ring in the next chat too.
  removePending(AGENT, readPending(AGENT));
  mkdirSync(newProject);
  const inbots = await startInbots(() => {});
  t.after(() => inbots.stop());
  await server.stop(); // it still runs when this test runs alone
  server = await startServer([]);
  const start = async () => (await server.call<{ thread: { id: string } }>("thread/start", { cwd: newProject })).thread.id;
  await prompt(await start(), "before connecting");
  assert.equal(tools.at(-1)!.includes("mcp__inbots"), false);

  refreshHelper();
  connect(newProject, AGENT);
  inbots.use(newProject);
  const thread = await start();
  // The chat has loaded its tools. The waiter only listens with the entry as shipped, and with the key the chat has.
  writeFileSync(join(newProject, ".codex", "config.toml"), ENTRY);
  await prompt(thread, "after connecting");
  assert.ok(tools.at(-1)!.includes("mcp__inbots"), "the new chat has no Inbots tools");
  // The old chat may have a waiter too, when its Stop hook ran after connecting.
  await until("the new chat's waiter listens", () => listWaiters(AGENT).some((waiter) => waiter.listening && waiter.thread === thread));
  await until("Stop leaves its mark", () => readMark(AGENT, thread)?.event === "Stop");
  await notified("the notice");
  assert.ok(asked.at(-1)!.includes("after connecting"), "another chat was woken");
});

// An event arrives while the session is idle, and exactly one turn starts with exactly the notice.
async function notified(what: string, ms = 30_000): Promise<void> {
  const count = () => asked.filter((text) => text.endsWith(NOTICE)).length;
  const before = count();
  queueEvent();
  await until(what, () => count() > before, ms);
  assert.equal(count(), before + 1);
}

async function prompt(threadId: string, text: string): Promise<void> {
  await server.call("turn/start", { threadId, input: [{ type: "text", text }] });
  await until("the turn ends", () => asked.some((entry) => entry.endsWith(text)));
}

// The plugin's processes, and the programs they run, as "<pid> <command>": all of them are started from the temp folder.
function ours(): string[] {
  const out = process.platform === "win32"
    ? execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }'], { encoding: "utf8", timeout: 30_000, windowsHide: true, maxBuffer: 2 ** 24 })
    : execFileSync("ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 2 ** 24 });
  return out.split("\n").map((line) => line.trim()).filter((line) => line.toLowerCase().includes(base.toLowerCase()));
}

async function until(what: string, check: () => boolean, ms = 30_000, more = () => ""): Promise<void> {
  for (const end = Date.now() + ms; !check(); await new Promise((resolve) => setTimeout(resolve, 100))) {
    assert.ok(Date.now() < end, `not in ${ms / 1000} s: ${what}. Waiters: ${JSON.stringify(listWaiters(AGENT).map((waiter) => ({ ...waiter, mark: readMark(AGENT, waiter.thread) })))}, error: ${JSON.stringify(readError(AGENT))}, server: ${server.log().slice(-2000)} ${more()}`);
  }
}

// Not execFileSync: the stand-in model has to answer meanwhile.
async function codex(args: string[]): Promise<void> {
  const run = promisify(execFile)(process.execPath, [CODEX, ...args], { cwd: project, env, timeout: 60_000 });
  run.child.stdin!.end(); // codex exec reads it to the end
  await run;
}

type Server = { call: <T>(method: string, params: object) => Promise<T>; stop: () => Promise<void>; log: () => string };

async function startServer(options = OFFLINE): Promise<Server> {
  const child: ChildProcess = spawn(process.execPath, [CODEX, ...options, "app-server"], { cwd: project, env, stdio: ["pipe", "pipe", "pipe"], timeout: 230_000 });
  // Not "close": on Windows the waiter inherits the server's output, so that stays open as long as the waiter runs.
  const exited = new Promise<void>((resolve) => child.on("exit", () => resolve()));
  const answers = new Map<number, (message: { result?: unknown; error?: unknown }) => void>();
  let log = "";
  let rest = "";
  let id = 0;
  child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (log += chunk));
  child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
    log += chunk;
    const lines = (rest += chunk).split("\n");
    rest = lines.pop()!;
    for (const line of lines.filter(Boolean)) {
      const message = JSON.parse(line);
      if (message.method === undefined) answers.get(message.id)?.(message);
    }
  });
  const send = (message: object) => child.stdin!.write(`${JSON.stringify(message)}\n`);
  const call = async <T>(method: string, params: object): Promise<T> => {
    const mine = ++id;
    let timer: NodeJS.Timeout;
    const answer = await new Promise<{ result?: unknown; error?: unknown }>((resolve, reject) => {
      answers.set(mine, resolve);
      timer = setTimeout(() => reject(new Error(`${method}: no answer in 30 s; ${log.slice(-2000)}`)), 30_000);
      send({ id: mine, method, params });
    }).finally(() => clearTimeout(timer));
    assert.equal(answer.error, undefined, `${method}: ${JSON.stringify(answer.error)}`);
    return answer.result as T;
  };
  await call("initialize", { clientInfo: { name: "inbots-smoke", version: "0" } });
  send({ method: "initialized" });
  return {
    call,
    log: () => log,
    stop: async () => {
      child.stdin!.end();
      let timer: NodeJS.Timeout;
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => {
          killTree(child);
          reject(new Error(`the server didn't exit in 30 s; ${log.slice(-2000)}`));
        }, 30_000);
      });
      await Promise.race([exited, late]).finally(() => clearTimeout(timer));
      for (const output of [child.stdout!, child.stderr!]) output.destroy();
    },
  };
}

// codex.js starts the real program as its child. On Windows that one would live on.
function killTree(child: ChildProcess): void {
  if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", timeout: 10_000 });
  else child.kill();
}

// As Codex saves it when the user reviews the plugin's hooks.
async function trustHooks(): Promise<void> {
  const { data } = await server.call<{ data: { hooks: { key: string; currentHash: string }[] }[] }>("hooks/list", { cwds: [project] });
  const hooks = data[0]!.hooks;
  assert.equal(hooks.length, 3, JSON.stringify(data));
  appendFileSync(join(codexHome, "config.toml"), hooks.map(({ key, currentHash }) => {
    const [hook, contents] = currentHash.split("/");
    return `\n[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = "${hook}"\ntrusted_content_hash = "${contents}"\n`;
  }).join(""));
}

// The CLI keeps an agent and its waiting events in files. No command adds an event without a server, so this copies
// the layout of @inbots/cli 0.1.2 by hand. If a new version changes it, the first notice never comes.
function setUpAgent(): void {
  for (const sub of ["queue", "seen", "tmp", "taken"]) mkdirSync(join(home, ".inbots", "agents", AGENT, sub), { recursive: true, mode: 0o700 });
  const agent = { id: AGENT, username: "smoke-bot", description: null, workspace: { id: "w_smoke", name: "Smoke" }, webhookUrl: null };
  writeFileSync(join(home, ".inbots", "agents", AGENT, "agent.json"), JSON.stringify(agent), { mode: 0o600 });
}

// A task event: the CLI reports only message events to the server, so this needs no network.
function queueEvent(): void {
  const id = `ted_${randomBytes(4).toString("hex")}`;
  const name = `${String(Date.now()).padStart(15, "0")}-000001-${randomBytes(4).toString("hex")}.${id}`;
  writeFileSync(join(home, ".inbots", "agents", AGENT, "queue", name), JSON.stringify({ event: "task.updated", data: { taskEventDeliveryId: id, taskId: "t_smoke" } }), { mode: 0o600 });
}

// Answers every request with "ok", and keeps what it was asked: the text of all input, the newest last.
async function startModel(): Promise<ReturnType<typeof createServer>> {
  let count = 0;
  const http = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", async () => {
      if (!request.url?.includes("/responses")) return void response.writeHead(404).end("{}");
      const sent = JSON.parse(body);
      const input = (sent.input ?? []) as { content?: { text?: string }[] }[];
      tools.push(JSON.stringify(sent.tools ?? []));
      asked.push(input.flatMap((item) => (Array.isArray(item.content) ? item.content : [])).map((part) => part.text ?? "").join("\n"));
      await release;
      const id = `resp_${++count}`;
      const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      response.writeHead(200, { "content-type": "text/event-stream" });
      send("response.created", { response: { id } });
      send("response.output_item.done", { output_index: 0, item: { type: "message", id: `msg_${count}`, role: "assistant", content: [{ type: "output_text", text: "ok" }] } });
      send("response.completed", { response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
      response.end();
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  return http;
}

// Stands in for the Inbots server, which must not see the fake key. Every Node program that Codex starts is led here.
async function startWaiterInbots(): Promise<ReturnType<typeof createServer>> {
  const http = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    questions++;
    const { id, params } = JSON.parse(body) as { id: number; params: { name: string } };
    const result = params.name === "check_inbox" ? { waiting: unhandled, messages: [] } : { tasks: 1, needs: { read_briefing: 0, create_work: 0, review: 0, rework: 0, ended: 1 } };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } })}\n\n`);
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const preload = join(base, "preload.mjs");
  writeFileSync(preload, `const real = fetch;
globalThis.fetch = (url, init) => real(String(url).replace("https://mcp.inbots.co", "http://127.0.0.1:${(http.address() as AddressInfo).port}"), init);\n`);
  env.NODE_OPTIONS = `--import=${pathToFileURL(preload).href}`;
  return http;
}
