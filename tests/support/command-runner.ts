// Runs the commands as a skill does: main.mjs as its own process, with fake `inbots` and `codex` programs, a home folder
// of its own, and a stand-in for the Inbots server.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { delimiter, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installPrograms } from "./fake-programs.ts";
import { FAKE_KEY, tempDir } from "./folder-layouts.ts";

export const MAIN = fileURLToPath(new URL("../../scripts/main.mjs", import.meta.url));
export const NEW_KEY = `${FAKE_KEY}-new`;
export const AGENT = { id: "agent_1", username: "bot", description: null, workspace: { id: "w1", name: "Lab" } };

// What a fake program does, by the start of its arguments: the longest match wins.
export type Answer = { code?: number; out?: unknown; err?: unknown; kill?: "caller" };
export const failure = (reason: string, message: string): Answer => ({ code: 1, err: { ok: false, reason, message } });

// What Codex's server says about the plugin's hooks.
export const hooks = (trustStatus: string, enabled = true): Answer => ({ out: { id: 2, result: { data: [{ hooks: [{ pluginId: "inbots@inbots", enabled, trustStatus }] }] } } });

const FAKE = `
import { appendFileSync, readFileSync } from "node:fs";
const { FAKE_DIR } = process.env;
const args = [NAME, ...process.argv.slice(2)].join(" ");
appendFileSync(FAKE_DIR + "/calls.log", args + "\\n");
const answers = Object.entries(JSON.parse(readFileSync(FAKE_DIR + "/answers.json", "utf8")));
const [, answer] = answers.filter(([start]) => args.startsWith(start)).sort((a, b) => b[0].length - a[0].length)[0] ?? [];
const text = (value) => (typeof value === "string" ? value : JSON.stringify(value));
if (answer?.kill) process.kill(process.ppid, "SIGKILL");
else {
  if (answer?.out !== undefined) console.log(text(answer.out));
  if (answer?.err !== undefined) console.error(text(answer.err));
  process.exitCode = answer ? answer.code ?? 0 : 99;
}
`;

export type Result = { code: number | null; out: string };

export async function startRunner() {
  const base = tempDir();
  const home = join(base, "home");
  mkdirSync(home);
  const env = installPrograms(join(base, "bin"), { inbots: FAKE.replace("NAME", '"inbots"'), codex: FAKE.replace("NAME", '"codex"') });

  // git, from wherever this computer has it.
  const pathName = process.platform === "win32" ? "Path" : "PATH";
  const git = (process.env.PATH ?? "").split(delimiter).find((dir) => ["git", "git.exe"].some((name) => existsSync(join(dir, name))));
  env[pathName] += delimiter + git;

  // The key check goes to the stand-in instead of the real server.
  const server = { accepts: new Set<string>(), status: undefined as number | undefined, requests: [] as string[], tunnel: 405 };
  const http = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      server.requests.push(`${request.method} ${request.url}${body === "" ? "" : ` ${JSON.parse(body).method}`}`);
      // The user's public address, as the listener of @inbots/cli 0.1.2 answers it.
      if (request.method === "GET") return void response.writeHead(server.tunnel, { allow: "POST" }).end();
      const accepted = server.accepts.has((request.headers.authorization ?? "").replace("Bearer ", ""));
      response.writeHead(server.status ?? (accepted ? 200 : 401)).end();
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const preload = join(base, "preload.mjs");
  writeFileSync(preload, `const real = fetch;
globalThis.fetch = (url, init) => real(String(url).replace("https://mcp.inbots.co", "${address}"), init);\n`);
  Object.assign(env, { HOME: home, USERPROFILE: home, FAKE_DIR: base, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` });
  for (const name of ["CODEX_HOME", "CODEX_SANDBOX", "CODEX_SANDBOX_NETWORK_DISABLED", "CODEX_THREAD_ID"]) delete env[name];

  // The shapes that @inbots/cli 0.1.2 prints.
  const defaults: Record<string, Answer> = {
    "inbots --version": { out: "0.1.2" },
    "inbots agent setup": { out: { agent: AGENT, webhook: "on" } },
    [`inbots agent setup --agent ${AGENT.id} --new-key`]: { out: { agent: AGENT, webhook: "on", apiKey: NEW_KEY } },
    "inbots agent create": { out: { agent: AGENT, apiKey: NEW_KEY } },
    "inbots listen status": { out: { status: "running", listener: { url: address, port: 7777 }, agents: [{ ...AGENT, unread: 2 }] } },
    "codex --version": { out: "codex-cli 0.180.0" },
    "codex mcp get inbots": { out: {} },
    "codex app-server": hooks("trusted"),
  };
  const calls = join(base, "calls.log");

  return {
    base,
    home,
    env,
    server,
    calls: () => (existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : []),
    // Runs one command in `cwd`. Whatever it prints must never have a key.
    async run(cwd: string, args: string[], answers: Record<string, Answer> = {}, extraEnv: NodeJS.ProcessEnv = {}): Promise<Result> {
      writeFileSync(join(base, "answers.json"), JSON.stringify({ ...defaults, ...answers }));
      writeFileSync(calls, "");
      const result = await new Promise<Result>((resolve) => {
        execFile(process.execPath, [MAIN, ...args], { cwd, env: { ...env, ...extraEnv }, timeout: 60_000 }, (error, stdout, stderr) => {
          resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : null, out: (stdout + stderr).replaceAll("\r\n", "\n") });
        });
      });
      if (result.out.includes(FAKE_KEY)) throw new Error("The output has a key.");
      return result;
    },
    project(name: string, git = true): string {
      const folder = join(base, name);
      mkdirSync(folder, { recursive: true });
      if (git) execFileSync("git", ["init", "-q"], { cwd: folder });
      return folder;
    },
    stop: () => void http.close(),
  };
}

// Every file in the folder with its text, but of .git only the exclude file.
export function snapshot(folder: string, at = folder): Record<string, string> {
  return Object.assign({}, ...readdirSync(at, { withFileTypes: true }).map((entry) => {
    const path = join(at, entry.name);
    const name = relative(folder, path).replaceAll("\\", "/");
    if (entry.name === ".git") return { exclude: readFileSync(join(path, "info", "exclude"), "utf8") };
    return entry.isDirectory() ? { [`${name}/`]: "", ...snapshot(folder, path) } : { [name]: readFileSync(path, "utf8") };
  }));
}
