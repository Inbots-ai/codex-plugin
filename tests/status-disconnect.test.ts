import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { readFolderAgent } from "../scripts/folder-agent.ts";
import { ENTRY, addEntry } from "../scripts/mcp-entry.ts";
import { KEY_FILE } from "../scripts/mcp-headers.mjs";
import { readProcess, type ProcessInfo } from "../scripts/process-info.ts";
import { refreshHelper } from "../scripts/refresh-helper.ts";
import { pluginVersion } from "../scripts/waiter.ts";
import { claimThreadLock, readThreadLock, signOfLife, takeListener, writeError, writeMark } from "../scripts/waiter-files.ts";
import { AGENT, hooks, snapshot, startRunner } from "./support/command-runner.ts";
import { FAKE_KEY, connect } from "./support/folder-layouts.ts";
import { useHome } from "./support/home.ts";

let runner: Awaited<ReturnType<typeof startRunner>>;
let undoHome: () => void;
before(async () => {
  runner = await startRunner();
  undoHome = useHome(runner.home);
});
after(() => {
  runner.stop();
  undoHome();
});

function connected(name: string, agentId = AGENT.id): string {
  const folder = runner.project(name);
  connect(folder, agentId);
  return folder;
}

const config = (folder: string) => join(folder, ".codex", "config.toml");
const lock = (folder: string, pid = 999999) => ({ pid, startedAt: "x", folder, pluginVersion: pluginVersion() });
const waitersDir = () => join(runner.home, ".inbots", "codex", "waiters");

test("status when all is well, line by line; it changes nothing and asks two things", async () => {
  const folder = connected("fine");
  refreshHelper();
  runner.server.accepts = new Set([FAKE_KEY]);
  runner.server.requests = [];
  claimThreadLock(AGENT.id, "t1", lock(folder));
  takeListener(AGENT.id, { pid: 999999, startedAt: "x", thread: "t1" });
  writeMark(AGENT.id, "t1", "SessionStart", { newest: true, loadedAt: Date.now() + 1000 });
  const was = snapshot(folder);
  assert.deepEqual(await runner.run(folder, ["status"], {}, { CODEX_THREAD_ID: "t1" }), {
    code: 0,
    out: `Folder:     ${folder}
Agent:      bot (agent_1), workspace Lab
Key:        works
Tools:      Codex loads them in this folder
Listener:   running
Address:    reaches a listener
Waiting:    2 events on this computer
Hooks:      approved
Waiter:     running, and wakes thread t1
Inbots CLI: 0.1.2
Codex:      0.180.0

Ready: new mail wakes this chat.
`,
  });
  assert.deepEqual(snapshot(folder), was);
  assert.deepEqual(runner.server.requests, ["POST /?client=codex-plugin initialize", "GET /hooks/agent_1"]);
});

test("status: each line's other texts", async () => {
  const folder = connected("other texts", "agent_2");
  const status = async (answers = {}, env = {}) => (await runner.run(folder, ["status"], answers, env)).out;
  const here = [{ ...AGENT, id: "agent_2", unread: 1 }];
  const stopped = { "inbots listen status": { code: 1, out: { status: "stopped", agents: here } } };

  runner.server.accepts = new Set();
  assert.match(await status(), /Key: +no longer works: .* Type \$inbots:connect agent_2 to use it here again\./);
  runner.server.status = 503;
  assert.match(await status(), /Key: +couldn't check \(no usable answer from Inbots\)/);
  runner.server.status = undefined;

  assert.match(await status(), /Agent: +agent_2, not set up on this computer.*inbots agent setup --agent agent_2/);
  const down = await status(stopped);
  assert.match(down, /Listener: +not running\. In a terminal run: inbots listen/);
  assert.match(down, /Waiting: +1 event on this computer/);
  assert.match(down, /Waiter: +not running\n/);

  assert.match(await status({ "codex mcp get inbots": { code: 1, err: "Error: No MCP server named 'inbots' found." } }), /Tools: +not loaded\. Start Codex in this folder and trust it\./);
  assert.match(await status({ "codex mcp get inbots": { code: 1, err: "Error: something else" } }), /Tools: +couldn't check/);
  const old = await status({ "codex --version": { out: "codex-cli 0.177.4" }, "inbots --version": { out: "0.1.1" } });
  assert.match(old, /Codex: +0\.177\.4, older than 0\.180\.0/);
  assert.match(old, /Inbots CLI: +The Inbots CLI here is 0\.1\.1; the plugin needs 0\.1\.2 or newer/);
  assert.match(await status({}, { PATH: "", Path: "" }), /Inbots CLI: +The Inbots CLI isn't installed/);

  writeFileSync(join(runner.home, ".inbots", "codex", "mcp-headers.mjs"), "// old\n");
  assert.match(await status(), /Helper: +an older copy is in use/);
  refreshHelper();
  assert.doesNotMatch(await status(), /Helper:/);

  // In Codex's sandbox nothing may be called stopped only because it can't be seen.
  claimThreadLock("agent_2", "t9", lock(folder));
  utimesSync(join(waitersDir(), "agent_2.t9.lock"), 1, 1);
  runner.server.status = 503; // no network there, so no answer from Inbots
  const sandboxed = await status(stopped, { CODEX_SANDBOX_NETWORK_DISABLED: "1" });
  runner.server.status = undefined;
  assert.match(sandboxed, /Listener: +couldn't check from here/);
  assert.match(sandboxed, /Waiter: +couldn't check from here/);
  assert.doesNotMatch(sandboxed, /not running|stopped/);
  // Codex sets that variable for a command it runs outside the sandbox too. An answer from Inbots shows the difference.
  const approved = await status(stopped, { CODEX_SANDBOX_NETWORK_DISABLED: "1" });
  assert.match(approved, /Listener: +not running\. In a terminal run: inbots listen/);
  assert.match(approved, /Waiter: +stopped unexpectedly in thread t9\./);
  // A sandbox can have network access.
  assert.match(await status(stopped, { CODEX_SANDBOX: "seatbelt", CODEX_SANDBOX_NETWORK_DISABLED: "1" }), /Listener: +couldn't check from here/);

  writeFileSync(config(folder), "");
  assert.match(await status(), /Tools: +not loaded: the Inbots entry in \.codex\/config\.toml is missing or was changed.*\$inbots:connect agent_2/);
});

test("status ends with what's missing, or with the chat that new mail wakes", async () => {
  const folder = connected("ready", "agent_ready");
  const agents = [{ ...AGENT, id: "agent_ready" }];
  const running = { "inbots listen status": { out: { status: "running", listener: { url: "https://mcp.inbots.co", port: 8080 }, agents } } };
  // A chat's id begins with the time it started.
  const chat = (at: number) => `${at.toString(16).padStart(12, "0").replace(/(.{8})/, "$1-")}-7000-8000-000000000000`;
  const mine = chat(Date.now() + 1000);
  const end = async (answers = {}, thread?: string) => {
    signOfLife("agent_ready", mine); // on a slow computer this test takes longer than a waiter may be silent
    return (await runner.run(folder, ["status"], { ...running, ...answers }, thread === undefined ? {} : { CODEX_THREAD_ID: thread })).out.split("\n\n")[1]!;
  };
  runner.server.accepts = new Set([FAKE_KEY]);

  assert.match(await end(), /^Not ready: no chat is waiting for new mail yet\./);
  claimThreadLock("agent_ready", mine, lock(folder));
  takeListener("agent_ready", { pid: 999999, startedAt: "x", thread: mine });
  assert.equal(await end({}, mine), "Ready: new mail wakes this chat.\n");
  assert.match(await end({}, chat(Date.now() + 2000)), /^New mail wakes another chat with this agent/);
  assert.equal(await end(), `New mail wakes the chat ${mine}.\n`);
  assert.match(await end({}, "an id without a time"), /^Can't tell yet: couldn't check whether this chat has the folder's current key/);

  // Codex quit, and the waiter stayed. After a Codex restart the same chat is still open.
  writeMark("agent_ready", mine, "SessionEnd");
  assert.equal(await end(), "No open chat is sure to be woken. Open Codex in this folder and send any message.\n");
  assert.equal(await end({}, mine), "Ready: new mail wakes this chat.\n");
  writeMark("agent_ready", mine, "Stop");

  assert.match(await end({ "codex app-server": hooks("untrusted") }, mine), /^Not ready: .*hooks aren't approved\./);
  assert.match(await end({ "codex app-server": hooks("modified") }, mine), /^Not ready: .*hooks changed/);
  assert.match(await end({ "codex app-server": hooks("trusted", false) }, mine), /^Not ready: .*hooks are switched off\./);
  assert.match(await end({ "codex app-server": { code: 1 } }, mine), /^Can't tell yet: couldn't check whether the Inbots hooks are approved\.\n1\. Run this in a terminal: node .*main\.mjs.* status --folder /);

  // Its tools have the key from before the folder was connected again, whether or not a hook ran in it since.
  const old = chat(Date.now() - 60_000);
  for (const event of ["SessionStart", "Stop"] as const) {
    writeMark("agent_ready", old, event, { newest: event === "SessionStart", loadedAt: Date.now() - 60_000 });
    assert.match(await end({}, old), /^Not ready: this chat started before the folder got its current key/);
  }
  writeMark("agent_ready", old, "SessionStart", { newest: true, loadedAt: Date.now() + 1000 });
  writeMark("agent_ready", old, "Stop");
  assert.match(await end({}, old), /^New mail wakes another chat/);

  runner.server.tunnel = 404;
  const { out } = await runner.run(folder, ["status"], running);
  assert.match(out, /Address: +doesn't reach the listener\n/);
  assert.match(out, /\nNot ready: your public address doesn't reach the Inbots listener\./);
  assert.match(out, /ngrok http 8080\n2\. If it shows another address than https:\/\/mcp\.inbots\.co, run: .* --port 8080\n/);
  runner.server.status = 503; // no answer from Inbots either, so it may be this computer
  assert.match((await runner.run(folder, ["status"], running)).out, /Address: +couldn't check\n/);
  runner.server.status = undefined;
  runner.server.tunnel = 405;
});

test("status: waiters of this folder in every state, and the last error", async () => {
  const folder = connected("waiters", "agent_3");
  claimThreadLock("agent_3", "standby", lock(folder));
  claimThreadLock("agent_3", "left", lock(folder));
  writeMark("agent_3", "left", "SessionEnd");
  claimThreadLock("agent_3", "died", lock(folder));
  utimesSync(join(waitersDir(), "agent_3.died.lock"), 1, 1);
  claimThreadLock("agent_3", "elsewhere", lock(runner.base));
  writeError("agent_3", "disk full", new Date(0));
  const { out } = await runner.run(folder, ["status"]);
  assert.match(out, /Waiter: +running in thread standby, standing by\n/);
  assert.match(out, /Waiter: +left behind by a closed session \(process 999999\)/);
  assert.match(out, /Waiter: +stopped unexpectedly in thread died\./);
  assert.match(out, /Waiter: +failing since 1970-01-01T00:00:00\.000Z: disk full\n/);
  assert.doesNotMatch(out, /elsewhere/);
});

test("status after a plugin update: says so while only waiters of another version run", async () => {
  const folder = connected("updated", "agent_4");
  const waiter = async () => (await runner.run(folder, ["status"])).out.match(/^Waiter: .*$/gm);
  claimThreadLock("agent_4", "old", { ...lock(folder), pluginVersion: "0.0.0" });
  takeListener("agent_4", { pid: 999999, startedAt: "x", thread: "old" });
  const [line, ...more] = (await waiter())!;
  assert.match(line!, /running, and wakes thread old, but it's from before the plugin's update.*restart it/);
  assert.deepEqual(more, []);

  // This version's hooks have run in the folder, so they are approved. The old session just hasn't stopped yet.
  claimThreadLock("agent_4", "new", lock(folder, 999998));
  takeListener("agent_4", { pid: 999998, startedAt: "x", thread: "new" });
  assert.deepEqual((await waiter())!.sort(), ["Waiter:     running in thread old, standing by", "Waiter:     running, and wakes thread new"]);
});

test("status after Codex restarted: the waiter that listens again isn't called left behind", async () => {
  const folder = connected("restarted", "agent_restarted");
  claimThreadLock("agent_restarted", "t1", lock(folder));
  writeMark("agent_restarted", "t1", "SessionEnd"); // no other hook runs until the next prompt
  const waiter = async () => (await runner.run(folder, ["status"])).out.match(/^Waiter: .*$/gm);
  assert.match((await waiter())!.join(), /left behind by a closed session/);
  takeListener("agent_restarted", { pid: 999999, startedAt: "x", thread: "t1" });
  assert.deepEqual(await waiter(), ["Waiter:     running since Codex restarted or quit, and wakes thread t1 if it's still open"]);
});

test("status in a folder that isn't connected", async () => {
  const plain = runner.project("plain", false);
  assert.deepEqual(await runner.run(plain, ["status"]), { code: 0, out: "This folder isn't connected to an Inbots agent. Type $inbots:connect, or $inbots:create for a new agent.\n" });
  connect(plain);
  mkdirSync(join(plain, "sub"));
  const { out } = await runner.run(join(plain, "sub"), ["status"]);
  assert.ok(out.includes(`${plain} is, but Codex doesn't use its settings here.`), out);
});

test("disconnect: the user's settings stay, the key goes first, and only this folder's waiter is stopped", { timeout: 60_000 }, async () => {
  const folder = connected("disconnect", "agent_4");
  const mine = '# mine\nmodel = "x"\n\n[mcp_servers.other]\nurl = "https://example.com"\n';
  writeFileSync(config(folder), addEntry(mine));
  // Stands for a waiter: it says whether the key was still there when it was stopped.
  const seen = join(runner.base, "seen");
  const waiter = spawn(process.execPath, ["-e", `process.on("SIGTERM", () => { require("fs").writeFileSync(${JSON.stringify(seen)}, String(require("fs").existsSync(${JSON.stringify(join(folder, KEY_FILE))}))); process.exit(); }); console.log("up"); setInterval(() => {}, 1000);`]);
  await new Promise((resolve) => waiter.stdout.once("data", resolve));
  const { startedAt } = readProcess(waiter.pid!, 30_000) as ProcessInfo;
  claimThreadLock("agent_4", "t1", { ...lock(folder, waiter.pid), startedAt });
  claimThreadLock("agent_4", "t2", lock(runner.base));

  const { code, out } = await runner.run(folder, ["disconnect"]);
  assert.equal(code, 0);
  assert.equal(out, `Stopping this folder's waiter…
Disconnected ${folder} from Inbots agent agent_4.
The agent still exists on Inbots, and its key there didn't change.
Quit Codex and start it again here to unload the Inbots tools.
`);
  assert.equal(readFileSync(config(folder), "utf8"), mine);
  assert.equal(existsSync(join(folder, KEY_FILE)), false);
  assert.ok(waiter.exitCode !== null || waiter.signalCode !== null);
  if (process.platform !== "win32") assert.equal(readFileSync(seen, "utf8"), "false"); // Windows ends it at once
  assert.equal(readThreadLock("agent_4", "t1"), undefined);
  assert.ok(readThreadLock("agent_4", "t2"));
  assert.deepEqual(runner.calls(), [], "nothing on Inbots");
  assert.deepEqual(await runner.run(folder, ["disconnect"]), { code: 0, out: `${folder} isn't connected to an Inbots agent.\n` });
});

test("disconnect finishes when a waiter can't be stopped, and names it", { timeout: 60_000 }, async () => {
  const folder = connected("stubborn", "agent_5");
  claimThreadLock("agent_5", "t1", lock(folder));
  const timer = setInterval(() => signOfLife("agent_5", "t1"), 1000);
  const { code, out } = await runner.run(folder, ["disconnect"]).finally(() => clearInterval(timer));
  assert.equal(code, 0);
  assert.match(out, /This folder's waiter \(process 999999\) may still be running\. It stops by itself/);
  assert.equal(readFolderAgent(folder).kind, "none");
  assert.equal(existsSync(join(folder, ".codex")), false, "it held nothing else");
});

test("disconnect in a subfolder names the root and changes nothing until --folder", async () => {
  const root = connected("root", "agent_6");
  const sub = join(root, "sub");
  mkdirSync(sub);
  const was = snapshot(root);
  const { code, out } = await runner.run(sub, ["disconnect"]);
  assert.equal(code, 1);
  assert.ok(out.startsWith(`This folder uses Inbots agent agent_6 through ${root}. Disconnecting there affects every Codex session in ${root}. Nothing changed.\n`), out);
  assert.deepEqual(snapshot(root), was);
  assert.equal((await runner.run(sub, ["disconnect", "--folder", root])).code, 0);
  assert.equal(readFolderAgent(root).kind, "none");
});

test("disconnect: an entry in git, a changed entry, and the entry alone", async () => {
  const tracked = connected("tracked", "agent_7");
  execFileSync("git", ["add", ".codex/config.toml"], { cwd: tracked });
  assert.match((await runner.run(tracked, ["disconnect"])).out, /which your repo tracks\. If your team uses that entry, don't commit the change\./);

  const changed = connected("changed", "agent_7");
  const text = `${ENTRY}enabled = false\n`;
  writeFileSync(config(changed), text);
  assert.match((await runner.run(changed, ["disconnect"])).out, /entry in \.codex\/config\.toml was changed, so it's still there\. Remove it by hand\./);
  assert.equal(readFileSync(config(changed), "utf8"), text);
  assert.equal(existsSync(join(changed, KEY_FILE)), false);

  const alone = runner.project("entry alone");
  mkdirSync(join(alone, ".codex"));
  writeFileSync(config(alone), ENTRY);
  assert.equal((await runner.run(alone, ["disconnect"])).code, 0);
  assert.equal(existsSync(config(alone)), false);
});

test("disconnect with a broken key file removes that too", async () => {
  const folder = connected("broken key", "agent_9");
  mkdirSync(join(folder, "sub"));
  writeFileSync(join(folder, KEY_FILE), `{"key":"${FAKE_KEY}`);
  const was = snapshot(folder);
  assert.equal((await runner.run(join(folder, "sub"), ["disconnect"])).code, 1);
  assert.deepEqual(snapshot(folder), was);
  const { code, out } = await runner.run(folder, ["disconnect"]);
  assert.deepEqual([code, readFolderAgent(folder)], [0, { kind: "none" }]);
  assert.match(out, /Removed what was left of an Inbots connection/);
  assert.equal(existsSync(join(folder, ".codex")), false);
});

test("disconnect in a folder that can't be written, like in Codex's sandbox: nothing changes", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
  const folder = connected("locked", "agent_8");
  const was = snapshot(folder);
  chmodSync(join(folder, ".codex"), 0o555);
  const { code, out } = await runner.run(folder, ["disconnect"]);
  chmodSync(join(folder, ".codex"), 0o755);
  assert.equal(code, 1);
  assert.match(out, /^Couldn't write .* \(EACCES\)\. Nothing changed\./);
  assert.deepEqual(snapshot(folder), was);
});
