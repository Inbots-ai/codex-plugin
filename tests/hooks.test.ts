// The hooks as Codex runs them: main.mjs as its own process with the hook input on stdin. The waiter they start is a real
// one, with a fake `inbots` that waits for ever; every test stops it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { KEY_FILE } from "../scripts/mcp-headers.mjs";
import { isOneShot } from "../scripts/start-waiter.ts";
import { pluginVersion } from "../scripts/waiter.ts";
import { listWaiters, stopWaiters } from "../scripts/waiters.ts";
import { claimThreadLock, lockedThreads, readError, readListener, readMark, writeMark } from "../scripts/waiter-files.ts";
import { FAKE_KEY, connect, tempDir } from "./support/folder-layouts.ts";
import { installPrograms } from "./support/fake-programs.ts";
import { useHome } from "./support/home.ts";

const MAIN = fileURLToPath(new URL("../scripts/main.mjs", import.meta.url));
const base = tempDir();
after(useHome(join(base, "home")));
const project = join(base, "project");
connect(project, "agent1");
const status = { status: "running", agents: [{ id: "agent1", username: "bot", workspace: { name: "Team" }, unread: 4 }] };
const env = installPrograms(join(base, "bin"), {
  inbots: `if (process.argv[2] === "listen") console.log(${JSON.stringify(JSON.stringify(status))}); else setTimeout(() => {}, 60000);`,
});
const transcript = join(base, "transcript.jsonl");
const createdBy = (source: string) => writeFileSync(transcript, `${JSON.stringify({ type: "session_meta", payload: { source } })}\n{"type":"x"}\n`);
createdBy("cli");
// Stands where Codex does: its command line is what the hooks look at.
const launcher = join(base, "launcher.mjs");
writeFileSync(launcher, `import { spawnSync } from "node:child_process";
const { status, stdout, stderr } = spawnSync(process.execPath, JSON.parse(process.env.HOOK), { input: process.env.INPUT, timeout: 20000 });
process.stdout.write(stdout); process.stderr.write(stderr); process.exitCode = status ?? 1;`);

type Options = { words?: string[]; cwd?: string; source?: string; transcript?: string | null; env?: NodeJS.ProcessEnv };
function hook(name: string, thread: string, options: Options = {}): string {
  const input = { session_id: thread, cwd: options.cwd ?? project, source: options.source, transcript_path: options.transcript === undefined ? transcript : options.transcript };
  return execFileSync(process.execPath, [launcher, ...(options.words ?? ["app-server"])], {
    env: { ...env, ...options.env, HOOK: JSON.stringify([MAIN, name]), INPUT: JSON.stringify(input) },
    encoding: "utf8",
    timeout: 40000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function until(what: string, check: () => boolean): Promise<void> {
  for (const end = Date.now() + 20000; !check(); await new Promise((resolve) => setTimeout(resolve, 50))) {
    assert.ok(Date.now() < end, `not in 20 s: ${what}. Waiters: ${JSON.stringify(listWaiters("agent1"))}, error: ${JSON.stringify(readError("agent1"))}`);
  }
}
const listeningThread = () => readListener("agent1")?.thread;

afterEach(async () => assert.deepEqual(await stopWaiters("agent1", project), []));

test("SessionStart prints the message, leaves a mark and starts one waiter that outlives it", { timeout: 60000 }, async () => {
  const out = hook("session-start", "t1", { source: "startup" });
  assert.match(out, /^You are bot on Inbots \(workspace Team\)\. The Inbots listener is running; 4 events waiting here\.$/m);
  assert.equal(out.includes(FAKE_KEY), false);
  await until("the waiter listens", () => listeningThread() === "t1");
  assert.equal(readMark("agent1", "t1")?.event, "SessionStart");
  assert.ok(readFileSync(join(base, "home", ".inbots", "codex", "mcp-headers.mjs")).length > 0, "the headers helper is refreshed");
  const [waiter, ...others] = listWaiters("agent1");
  assert.deepEqual(others, []);
  assert.deepEqual(waiter, { thread: "t1", folder: project, pid: waiter?.pid, state: "running", listening: true, pluginVersion: pluginVersion(), leftBehind: false });

  assert.match(hook("session-start", "t1", { source: "compact" }), /automatic reviewer blocks/); // the chat may have lost it
  hook("turn-ended", "t1");
  assert.equal(readMark("agent1", "t1")?.reopenedAt, undefined);
  hook("session-start", "t1", { source: "resume" });
  hook("turn-ended", "t1");
  assert.ok(readMark("agent1", "t1")!.reopenedAt! > Date.now() - 60_000, "later marks keep the time");
  assert.equal(listWaiters("agent1")[0]?.pid, waiter?.pid, "still the same one");
});

test("Stop prints nothing, leaves a mark and starts a missing waiter", { timeout: 60000 }, async () => {
  assert.equal(hook("turn-ended", "t2"), "");
  await until("the waiter listens", () => listeningThread() === "t2");
  assert.equal(readMark("agent1", "t2")?.event, "Stop");
  if (process.platform !== "win32") assert.ok(readMark("agent1", "t2")?.server);
});

test("SessionEnd leaves a mark with the Codex process above it, and starts nothing", { timeout: 60000 }, () => {
  hook("session-ended", "t3");
  assert.equal(readMark("agent1", "t3"), undefined, "no waiter to tell");
  claimThreadLock("agent1", "t3", { pid: 999999, startedAt: "x", folder: project, pluginVersion: "0" });
  assert.equal(hook("session-ended", "t3"), "");
  const mark = readMark("agent1", "t3");
  assert.equal(mark?.event, "SessionEnd");
  // Reading processes through PowerShell can take longer than the hook allows.
  if (process.platform !== "win32") assert.ok(mark?.server);
  assert.equal(listeningThread(), undefined);
});

test("SessionEnd still leaves its mark when looking up Codex hangs", { timeout: 60000, skip: process.platform !== "darwin" && "only macOS runs ps" }, () => {
  const bin = join(base, "slow");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "ps"), '#!/bin/sh\n[ -n "$FIRST_RUN" ] || exec sleep 20\n');
  chmodSync(join(bin, "ps"), 0o755);
  execFileSync(join(bin, "ps"), { env: { FIRST_RUN: "1" }, timeout: 30000 }); // as in fake-programs.ts
  claimThreadLock("agent1", "t4", { pid: 999999, startedAt: "x", folder: project, pluginVersion: "0" });
  const started = Date.now();
  createdBy("exec"); // even then: a waiter that isn't told would go on ringing in a closed session
  hook("session-ended", "t4", { env: { PATH: `${bin}:${env.PATH}` } });
  createdBy("cli");
  assert.ok(Date.now() - started < 3000, "longer than Codex allows");
  const mark = readMark("agent1", "t4");
  assert.deepEqual([mark?.event, mark?.server], ["SessionEnd", undefined]);
});

test("a one-shot run gets the message, but no waiter and no mark", { timeout: 60000, skip: process.platform === "win32" && "see the SessionEnd test" }, () => {
  createdBy("exec");
  assert.match(hook("session-start", "t5", { words: ["exec", "do it"], source: "startup" }), /one-off run, so new mail won't wake it\.$/m);
  hook("turn-ended", "t5", { words: ["exec", "do it"] });
  createdBy("cli");
  claimThreadLock("agent1", "t6", { pid: 999999, startedAt: "x", folder: project, pluginVersion: "0" });
  writeMark("agent1", "t6", "Stop", { server: { pid: 999998, startedAt: "x" } });
  const before = readMark("agent1", "t6");
  for (const name of ["turn-ended", "session-ended"]) hook(name, "t6", { words: ["exec", "resume", "t6"] });
  assert.deepEqual(readMark("agent1", "t6"), before, "the open session's waiter isn't told anything");
  assert.deepEqual(lockedThreads("agent1"), ["t6"]);
});

test("a one-shot run of a closed session, whose first hooks couldn't look up Codex: it's closed again after the run", { timeout: 60000 }, () => {
  const server = { pid: 999998, startedAt: "x" };
  const resume = () => hook("session-ended", "t9", { words: ["exec", "resume", "t9"] });
  writeMark("agent1", "t9", "SessionEnd", { server });
  // Its waiter may still be there, or the run started one that has no lock yet.
  for (const running of [false, true]) {
    if (running) claimThreadLock("agent1", "t9", { pid: 999999, startedAt: "x", folder: project, pluginVersion: "0" });
    writeMark("agent1", "t9", "Stop"); // what such a hook leaves
    resume();
    const mark = readMark("agent1", "t9");
    // The run's own process would look like a restarted Codex.
    assert.deepEqual([mark?.event, mark?.server, mark?.before], ["SessionEnd", undefined, server]);
  }
  const closed = readMark("agent1", "t9");
  resume();
  if (process.platform !== "win32") assert.deepEqual(readMark("agent1", "t9"), closed);
});

test("no agent, or input that isn't Codex's: silent, exit 0", { timeout: 60000 }, () => {
  mkdirSync(join(base, "other"), { recursive: true });
  for (const name of ["session-start", "turn-ended", "session-ended"]) {
    assert.equal(hook(name, "t7", { cwd: join(base, "other") }), "");
    assert.equal(hook(name, "../t7"), "");
    assert.equal(execFileSync(process.execPath, [MAIN, name], { env, input: "not json", encoding: "utf8", timeout: 20000 }), "");
  }
  assert.deepEqual(lockedThreads("agent1"), []);
});

test("a key file that can't be used: SessionStart says so without quoting it", { timeout: 60000 }, () => {
  const broken = join(base, "broken");
  connect(broken);
  writeFileSync(join(broken, KEY_FILE), `{"key":"${FAKE_KEY}"`);
  const out = hook("session-start", "t8", { cwd: broken });
  assert.match(out, /can't be used: .*isn't valid JSON/);
  assert.equal(out.includes(FAKE_KEY), false);
});

test("an older Node: SessionStart tells the session, and no hook fails", { timeout: 60000 }, () => {
  const { hooks } = JSON.parse(readFileSync(new URL("../hooks/hooks.json", import.meta.url), "utf8")) as { hooks: Record<string, { hooks: { command: string }[] }[]> };
  // Node stops at an option it doesn't know, before main.mjs can say anything.
  for (const [{ hooks: [hook] }] of Object.values(hooks) as [{ hooks: { command: string }[] }][]) assert.match(hook!.command, /^node "/);
  const older = `data:text/javascript,Object.defineProperty(process,"versions",{value:{node:"20.9.0"}})`;
  const run = (name: string) => execFileSync(process.execPath, ["--import", older, MAIN, name], { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "ignore"] });
  assert.equal(run("session-start"), "Inbots needs Node 24 or newer for the Inbots plugin; this is Node 20.9.0.\n");
  assert.equal(run("turn-ended"), "");
});

test("isOneShot", () => {
  const files = Object.fromEntries(["exec", "cli", "vscode"].map((source) => {
    const path = join(base, `${source}.jsonl`);
    writeFileSync(path, `${JSON.stringify({ payload: { source, base_instructions: "x".repeat(100_000) } })}\n`);
    return [source, path];
  }));
  const is = (command: string, source: string | undefined) => isOneShot({ words: command.split(" ").filter(Boolean) }, source === undefined ? undefined : (files[source] ?? "/missing"));
  // One-shot runs
  assert.equal(is("exec do it", "exec"), true);
  assert.equal(is("e do it", "exec"), true);
  assert.equal(is("-c a=b exec do it", "exec"), true);
  assert.equal(is("exec --ephemeral do it", undefined), true);
  assert.equal(is("exec resume t1 again", "vscode"), true);
  assert.equal(is("-c a=b exec --json resume t1", "cli"), true);
  assert.equal(is("review --uncommitted", "exec"), true);
  assert.equal(is("exec fix the app-server", "exec"), true);
  // Open sessions
  assert.equal(is("app-server --listen unix://", "vscode"), false);
  assert.equal(is("app-server", "exec"), false, "a thread codex exec made, opened again");
  assert.equal(is("app-server", undefined), false);
  assert.equal(is("--no-daemon", "cli"), false);
  assert.equal(is("--no-daemon exec the plan", "cli"), false, "a prompt");
  assert.equal(is("review the code and resume", "cli"), false, "a prompt");
  assert.equal(is("exec the plan", "unreadable"), false);
  // An unreadable command line: the transcript decides
  assert.equal(isOneShot(undefined, files.exec), true);
  assert.equal(isOneShot(undefined, files.cli), false);
  assert.equal(isOneShot(undefined, undefined), false);
});
