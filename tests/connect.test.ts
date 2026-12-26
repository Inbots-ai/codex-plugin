import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { stepsLeft } from "../scripts/connect-folder.ts";
import { readFolderAgent } from "../scripts/folder-agent.ts";
import { readMarker } from "../scripts/key-file.ts";
import { ENTRY } from "../scripts/mcp-entry.ts";
import { KEY_FILE } from "../scripts/mcp-headers.mjs";
import { AGENT, NEW_KEY, failure, hooks, snapshot, startRunner, type Answer } from "./support/command-runner.ts";
import { FAKE_KEY, connect } from "./support/folder-layouts.ts";

let runner: Awaited<ReturnType<typeof startRunner>>;
before(async () => void (runner = await startRunner()));
after(() => runner.stop());

const SETUP = `inbots agent setup --agent ${AGENT.id} --new-key`;
const CONNECT = ["connect", "--agent", AGENT.id, "--replace-key"];
const CREATE = ["create", "--name", "bot", "--workspace", "w1"];
// The tests run in no Codex app that the plugin knows, so it says what to do in both.
const TO_FINISH = `
To finish:
${stepsLeft("unknown", "approved")}
`;
// Codex gives the commands it runs its chat's id.
const IN_CHAT = { CODEX_THREAD_ID: "t1" };
const isWindows = process.platform === "win32";
const isRoot = process.getuid?.() === 0;

test("connect: the key and the entry are in place, git ignores the key and its marker, and the output says what is left", async () => {
  const folder = runner.project("connect");
  const { code, out } = await runner.run(folder, CONNECT, {}, IN_CHAT);
  assert.equal(out, `Connected ${folder} to Inbots agent bot (workspace Lab).
bot has a new key. Its old key no longer works.
The key is in ${KEY_FILE}, which git ignores. Don't share that file.
.codex/config.toml has the Inbots server. It holds no key, so you can commit it.
${TO_FINISH}`);
  assert.equal(code, 0);
  assert.deepEqual(readFolderAgent(folder), { kind: "ok", folder, agentId: AGENT.id, key: NEW_KEY });
  assert.equal(readMarker(folder), undefined);
  if (!isWindows) assert.equal(statSync(join(folder, KEY_FILE)).mode & 0o777, 0o600);
  const ignored = execFileSync("git", ["check-ignore", KEY_FILE, `${KEY_FILE}.new`], { cwd: folder, encoding: "utf8" });
  assert.equal(ignored.trim().split("\n").length, 2);
  assert.ok(readFileSync(join(runner.home, ".inbots", "codex", "mcp-headers.mjs")));
});

test("create: the same, and the agent is set up on this computer without another new key", async () => {
  const folder = runner.project("create");
  const { code, out } = await runner.run(folder, [...CREATE, "--description=-reads `papers`"]);
  assert.equal(code, 0, out);
  assert.match(out, /^Created Inbots agent bot \(workspace Lab\) and connected .*create to it\.\nThe key is in/);
  assert.equal(readFolderAgent(folder).kind, "ok");
  const calls = runner.calls().filter((call) => call.startsWith("inbots agent"));
  assert.deepEqual(calls, ["inbots agent create --name=bot --workspace=w1 --description=-reads `papers` --json", `inbots agent setup --agent ${AGENT.id} --json`]);
});

test("create, when the last step fails: a connected folder and the command to run", async () => {
  const folder = runner.project("create without setup");
  const { code, out } = await runner.run(folder, CREATE, { "inbots agent setup": failure("unavailable", "Can't reach Inbots.") });
  assert.equal(code, 0);
  assert.match(out, /bot isn't set up on this computer yet, .* run: inbots agent setup --agent agent_1\n/);
  assert.equal(readFolderAgent(folder).kind, "ok");
});

test("the lines that depend on git, the listener and the hooks", async () => {
  const plain = runner.project("plain", false);
  const answers = {
    [SETUP]: { out: { agent: AGENT, webhook: "listener_not_running", apiKey: NEW_KEY } },
    "codex app-server": hooks("untrusted"),
  };
  const { out } = await runner.run(plain, CONNECT, answers, IN_CHAT);
  assert.match(out, /This folder isn't in a git repo\./);
  assert.match(out, /No listener runs on this computer yet.*inbots listen --url <your public URL>/);
  assert.ok(out.endsWith(`To finish:\n${stepsLeft("unknown", "not-approved")}\n`), out);
});

test("the steps that are left, for each app and state of the hooks", () => {
  const status = "Type $inbots:status. It says Ready, or what is still missing.";
  assert.equal(stepsLeft("terminal", "approved"), `1. Type /new. If Codex asks where the new conversation should run, keep the choice it suggests.\n2. ${status}`);
  assert.equal(stepsLeft("desktop", "approved"), `1. Quit Codex, start it again and open a new chat in this folder\n2. ${status}`);
  assert.equal(stepsLeft("none", "approved"), `1. Start Codex in this folder. If it asks whether you trust the folder, say yes.\n2. ${status}`);
  const [terminal, desktop] = ["terminal", "desktop"].map((app) => stepsLeft(app as "terminal" | "desktop", "approved"));
  assert.equal(stepsLeft("unknown", "approved"), `In the terminal:\n${terminal}\nIn the desktop app:\n${desktop}`);

  // First the hooks: in the terminal a new chat then starts with them.
  assert.match(stepsLeft("terminal", "not-approved"), /^1\. Type \/hooks\n2\. Press t .*\n3\. Press Esc .*\n4\. Type \/new.*\n5\. Type \$inbots:status/);
  assert.match(stepsLeft("desktop", "not-approved"), /^1\. Open Settings.*\n2\. Click Inbots.*\n3\. Quit Codex.*\n4\. Type \$inbots:status/);
  assert.match(stepsLeft("none", "not-approved"), /^In the terminal:\n1\. Start Codex .*\n2\. Type \/hooks\n/);
  // Starting Codex again opens a new chat, so no /new.
  assert.match(stepsLeft("terminal", "changed"), /^1\. Quit Codex .*\n2\. Choose "Trust all and continue"\n3\. Type \$inbots:status/);
  assert.match(stepsLeft("none", "changed"), /^In the terminal:\n1\. Start Codex .*\n2\. Choose "Trust all and continue"\n3\. Type \$inbots:status/);
  // Not checked isn't "not approved".
  assert.match(stepsLeft("terminal", "unknown"), /^1\. If you haven't approved the Inbots hooks yet: Type \/hooks\. Press t .*review\. Press Esc to close the list\.\n2\. Type \/new/);
});

test("connect without --replace-key: the warning, and nothing changed", async () => {
  const folder = runner.project("warned");
  const was = snapshot(folder);
  const { code, out } = await runner.run(folder, CONNECT.slice(0, 3));
  assert.equal(code, 1);
  assert.match(out, /its current key stops working at once.*new mail is announced on this computer\. Nothing changed yet/);
  assert.match(out, /connect --agent agent_1 --replace-key --folder/);
  assert.deepEqual([snapshot(folder), runner.calls()], [was, []]);
});

// Recorded from `inbots agent setup --new-key --json`, @inbots/cli 0.1.2, against a stand-in for the Inbots server.
const SAVED = "It's set up here and its old key still works.";
const WEBHOOK = "bot is saved here, but its webhook may not be on. Its key is unchanged.";
const ODD = "with a body outside the contract). The CLI may be out of date. Update it, then try again.";
const SIGN_IN = " In a terminal run: inbots auth login";
const MAY_BE_SET_UP = " The agent may already be set up on this computer. Its key is unchanged.";
const FAILURES: [step: string, reason: string, message: string, added?: string][] = [
  ["start", "not_signed_in", "You're not signed in to Inbots.", SIGN_IN],
  ["start", "sign_in_unreadable", "Can't read your Inbots sign-in (the stored value isn't a sign-in this CLI wrote).", SIGN_IN],
  ["find", "not_found:find", "None of your workspaces has an agent with that id."],
  ["find", "archived", "bot (Lab) is archived. Restore it on the dashboard first."],
  ["find", "unavailable", "Can't reach Inbots (GET /api/workspaces answered HTTP 503: down). Nothing was changed."],
  ["find", "rejected", "Inbots turned down the request (HTTP 400: bad request). Nothing was changed."],
  ["inbox", "not_saved:inbox", "Couldn't save bot on this machine (permission denied). Nothing on Inbots changed."],
  ["webhook", "not_found:webhook", "bot was removed from Inbots while it was being set up."],
  ["webhook", "refused:webhook", "Inbots refused bot's webhook (bad URL). Its key is unchanged."],
  ["webhook", "unavailable", `Can't reach Inbots (PUT /api/agents/:id/webhook answered HTTP 503: down). ${WEBHOOK}`],
  ["webhook", "rejected", `Inbots turned down the request (HTTP 403: not allowed). ${WEBHOOK}`],
  ["webhook", "malformed", `Inbots sent an answer this CLI doesn't understand (PUT /api/agents/:id/webhook answered HTTP 200 ${ODD}`, MAY_BE_SET_UP],
  ["webhook", "not_saved:secret", "Couldn't save bot's signing secret on this machine (permission denied). Its messages fail at the listener until it's saved.", " Its key is unchanged."],
  ["key", "not_found:new_key", "bot was removed from Inbots before a new key was made."],
  ["key", "refused:new_key", `Inbots refused a new key for bot (archived). ${SAVED}`],
  ["key", "unavailable", `Can't reach Inbots (couldn't reach www.inbots.co (ECONNREFUSED)). ${SAVED}`],
  ["key", "rejected", `Inbots turned down the request (HTTP 403: not allowed). ${SAVED}`],
  // The CLI doesn't say at which step these two happened.
  ["any", "sign_in_invalid", "Your Inbots sign-in has expired or was revoked.", SIGN_IN + MAY_BE_SET_UP],
  ["any", "malformed", `Inbots sent an answer this CLI doesn't understand (GET /api/workspaces answered HTTP 200 ${ODD}`, MAY_BE_SET_UP],
];

for (const [step, reason, message, added = ""] of FAILURES) {
  test(`the CLI fails at ${step} with ${reason}: its own message, and the folder is as it was`, async () => {
    const folder = runner.project(`fails ${step} ${reason.replace(":", " ")}`);
    const fresh = snapshot(folder);
    const answers = { [SETUP]: failure(reason, message) };
    const expected = { code: 1, out: `${message}${added} This folder didn't change.\n` };
    assert.deepEqual(await runner.run(folder, CONNECT, answers), expected);
    assert.deepEqual(snapshot(folder), fresh);

    // The same for a new key in a connected folder: the old key stays.
    connect(folder, AGENT.id);
    assert.equal((await runner.run(folder, CONNECT, answers)).out, expected.out);
    assert.equal(readFileSync(join(folder, KEY_FILE), "utf8"), JSON.stringify({ agentId: AGENT.id, key: FAKE_KEY }));
    assert.equal(readMarker(folder), undefined);
  });
}

test("create refused by Inbots: its message, and the folder is as it was", async () => {
  const folder = runner.project("name taken");
  const was = snapshot(folder);
  const answers = { "inbots agent create": failure("name_taken", "An agent named bot already exists there. Pick another name.") };
  assert.deepEqual(await runner.run(folder, CREATE, answers), { code: 1, out: "An agent named bot already exists there. Pick another name. This folder didn't change.\n" });
  assert.deepEqual(snapshot(folder), was);
});

const HALFWAY: [name: string, args: string[], answers: Record<string, Answer>, said: RegExp, status: RegExp][] = [
  ["connect, the CLI doesn't know whether there is a new key", CONNECT, { [SETUP]: failure("key_outcome_unknown", "Inbots may have made a new key for bot, but it didn't arrive. Its old key may have stopped working.") }, /may have made a new key for agent agent_1, but it didn't arrive/, /A connect to agent agent_1 stopped halfway/],
  ["connect, an answer without a key", CONNECT, { [SETUP]: { out: { agent: AGENT, webhook: "on" } } }, /it didn't arrive/, /A connect to agent agent_1 stopped halfway/],
  ["connect, an answer that isn't JSON and holds the key", CONNECT, { [SETUP]: { out: `key ${NEW_KEY}` } }, /it didn't arrive/, /A connect to agent agent_1 stopped halfway/],
  ["connect, killed while the CLI runs", CONNECT, { [SETUP]: { kill: "caller" } }, /^$/, /A connect to agent agent_1 stopped halfway/],
  ["create, the CLI doesn't know whether there is an agent", CREATE, { "inbots agent create": failure("outcome_unknown", "Inbots may have created bot, but its key didn't arrive. Check the dashboard: if it's there, archive it and use another name.") }, /Creating bot stopped halfway\. The agent may exist/, /Creating bot stopped halfway/],
  ["create, killed while the CLI runs", CREATE, { "inbots agent create": { kill: "caller" } }, /^$/, /Creating bot stopped halfway/],
];

for (const [name, args, answers, said, status] of HALFWAY) {
  test(`halfway: ${name}. Status says so, and disconnect or connecting again fixes it`, async () => {
    const folder = runner.project(name.replace(/[^a-z ]/gi, ""));
    const fresh = snapshot(folder);
    const result = await runner.run(folder, args, answers);
    assert.notEqual(result.code, 0);
    assert.match(result.out, said);
    assert.match((await runner.run(folder, ["status"])).out, status);

    assert.match((await runner.run(folder, ["disconnect"])).out, /Removed what was left of an Inbots connection/);
    assert.deepEqual({ ...snapshot(folder), exclude: "" }, { ...fresh, exclude: "" });
    await runner.run(folder, args, answers);
    assert.equal((await runner.run(folder, CONNECT)).code, 0);
    assert.equal(readFolderAgent(folder).kind, "ok");
    assert.equal(readMarker(folder), undefined);
  });
}

test("killed before the CLI ran, and while it wrote the marker: connecting again works", async () => {
  const folder = runner.project("killed early");
  mkdirSync(join(folder, ".codex"));
  writeFileSync(join(folder, `${KEY_FILE}.new`), '{"doing":"conn');
  assert.match((await runner.run(folder, ["status"])).out, /A connect stopped halfway/);
  // Killed right before the rename: the marker holds the key.
  writeFileSync(join(folder, `${KEY_FILE}.new`), JSON.stringify({ agentId: AGENT.id, key: FAKE_KEY }));
  assert.match((await runner.run(folder, ["status"])).out, /A connect to agent agent_1 stopped halfway/);
  assert.equal((await runner.run(folder, CONNECT)).code, 0);
  assert.equal(readFolderAgent(folder).kind, "ok");
});

test("halfway in a subfolder of a connected repo: status shows it, and disconnect there leaves the root alone", async () => {
  const root = runner.project("halfway root");
  connect(root, "root_agent");
  const sub = join(root, "sub");
  mkdirSync(sub);
  const was = snapshot(root);
  await runner.run(sub, CONNECT, { [SETUP]: { kill: "caller" } });
  const { out } = await runner.run(sub, ["status"]);
  assert.ok(out.includes(`Unfinished: in ${sub}: A connect to agent agent_1 stopped halfway.`), out);
  assert.ok(out.includes(`Folder:     ${root}\n`), out);
  assert.match((await runner.run(sub, ["disconnect"])).out, /Removed what was left/);
  assert.deepEqual({ ...snapshot(root), exclude: "" }, { ...was, exclude: "" });
});

test("a failure after an earlier halfway connect keeps what that one left", async () => {
  const folder = runner.project("halfway twice");
  await runner.run(folder, CONNECT, { [SETUP]: { kill: "caller" } });
  const was = snapshot(folder);
  await runner.run(folder, CONNECT, { [SETUP]: failure("unavailable", "Can't reach Inbots.") });
  assert.deepEqual(snapshot(folder), was);
});

test("the new key can't be saved: it says that the old one is dead, and the next status too", async () => {
  for (const [args, said] of [[CONNECT, /bot has a new key, but it couldn't be saved here \(\w+\)\. Its old key no longer works/], [CREATE, /bot was created, but its key couldn't be saved here \(\w+\)/]] as const) {
    const folder = runner.project(`unsaved ${args[0]}`);
    // A folder in the key file's place: the rename fails, on every OS and also for root. The check for a connected
    // folder comes first, so the fake CLI puts it there.
    const block = `data:text/javascript,import{mkdirSync}from"node:fs";if(process.argv.includes("agent"))mkdirSync(${JSON.stringify(join(folder, KEY_FILE, "x"))},{recursive:true})`;
    const { code, out } = await runner.run(folder, [...args], {}, { NODE_OPTIONS: `${runner.env.NODE_OPTIONS} --import=${block.replaceAll(" ", "%20").replaceAll('"', "%22").replaceAll("\\", "%5C")}` });
    assert.equal(code, 1);
    assert.match(out, said);
    rmSync(join(folder, KEY_FILE), { recursive: true });
    assert.match((await runner.run(folder, ["status"])).out, /stopped halfway/);
  }
});

test("from a dead key back to a working folder, by status's own text", async () => {
  const folder = runner.project("dead key");
  connect(folder, AGENT.id);
  runner.server.accepts = new Set([NEW_KEY]);
  const { out } = await runner.run(folder, ["status"]);
  const advice = /Key: +no longer works: .* Type \$inbots:connect (\S+) to use it here again\./.exec(out);
  assert.ok(advice, out);
  const again = await runner.run(folder, ["connect", "--agent", advice[1]!, "--replace-key"]);
  assert.match(again.out, /To finish:\n.*\$inbots:status/s);
  assert.match((await runner.run(folder, ["status"])).out, /Key: +works\n/);
});

test("the config entry is missing: connecting again adds it back", async () => {
  const folder = runner.project("no entry");
  connect(folder, AGENT.id);
  rmSync(join(folder, ".codex", "config.toml"));
  assert.equal((await runner.run(folder, CONNECT)).code, 0);
  assert.equal(readFolderAgent(folder).kind, "ok");
});

test("a subfolder of a connected repo", async () => {
  const root = runner.project("root");
  connect(root, AGENT.id);
  const sub = join(root, "sub");
  mkdirSync(sub);
  const was = snapshot(root);

  // The root's own agent: a new key here would cut off the root.
  const same = await runner.run(sub, CONNECT);
  assert.equal(same.code, 1);
  assert.ok(same.out.includes(`already uses Inbots agent agent_1 through ${root}. Nothing changed.`), same.out);
  assert.ok(same.out.includes("--replace-key --folder"));
  assert.deepEqual([snapshot(root), runner.calls()], [was, []]);
  assert.equal((await runner.run(sub, [...CONNECT, "--folder", root])).code, 0);
  assert.deepEqual(readFolderAgent(sub), { kind: "ok", folder: root, agentId: AGENT.id, key: NEW_KEY });

  // Another agent: the subfolder's own connection.
  connect(root, "root_agent");
  const other = await runner.run(sub, CONNECT);
  assert.equal(other.code, 0);
  assert.ok(other.out.includes(`${root} stays connected to its own agent.`));
  assert.equal((readFolderAgent(sub) as { agentId: string }).agentId, AGENT.id);
  assert.equal((readFolderAgent(root) as { agentId: string }).agentId, "root_agent");
  execFileSync("git", ["check-ignore", "-q", KEY_FILE], { cwd: sub });
});

test("refusals: nothing changes, and Inbots is never asked for a key", async () => {
  const connected = runner.project("already");
  connect(connected, "other_agent");
  const broken = runner.project("broken");
  connect(broken);
  writeFileSync(join(broken, KEY_FILE), `{"key":"${FAKE_KEY}`);
  const tracked = runner.project("tracked");
  writeFileSync(join(tracked, ".gitignore"), "!/.codex/*\n");
  const own = runner.project("own server");
  mkdirSync(join(own, ".codex"));
  writeFileSync(join(own, ".codex", "config.toml"), '[mcp_servers.inbots]\nurl = "https://example.com"\n');
  const empty = runner.project("empty");
  const cases: [folder: string, args: string[], said: RegExp, answers?: Record<string, Answer>, env?: NodeJS.ProcessEnv][] = [
    [connected, CONNECT, /already connected to Inbots agent other_agent\. To change that, type \$inbots:disconnect first/],
    [connected, CREATE, /already connected to Inbots agent other_agent/],
    [broken, CONNECT, /can't be used: it isn't valid JSON\. Delete that file, then connect again/],
    [tracked, CONNECT, /git would commit .*it's already tracked, or a \.gitignore line brings it back/],
    [own, CONNECT, /already has an Inbots server that this plugin didn't add/],
    [empty, CONNECT, /The Inbots CLI here is 0\.1\.1; the plugin needs 0\.1\.2 or newer\. In a terminal run: npm install -g @inbots\/cli@0\.1\.2/, { "inbots --version": { out: "0.1.1" } }],
    [empty, CONNECT, /The Inbots CLI isn't installed/, {}, { PATH: "", Path: "" }],
    [empty, ["connect", "--agent", "../x", "--replace-key"], /isn't an agent id/],
    [empty, [...CONNECT, "--folder", join(empty, "absent")], /isn't a folder/],
    [runner.home, CONNECT, /holds Codex's own settings for all your projects/],
  ];
  for (const [folder, args, said, answers, env] of cases) {
    const was = folder === runner.home ? {} : snapshot(folder);
    const { code, out } = await runner.run(folder, args, answers, env);
    assert.equal(code, 1, out);
    assert.match(out, said);
    assert.match(out, /Nothing changed\.\n$/);
    if (folder !== runner.home) assert.deepEqual(snapshot(folder), was);
    assert.equal(runner.calls().some((call) => call.startsWith("inbots agent")), false);
  }
  assert.equal((await runner.run(empty, ["create", "--name", "x"])).code, 2);
  assert.equal((await runner.run(empty, ["connect", "--agnt", "x"])).code, 2);
});

test("a folder that can't be written, like in Codex's sandbox: nothing changes, and it gives the command for a terminal", { skip: isWindows || isRoot }, async () => {
  const folder = runner.project("locked's");
  mkdirSync(join(folder, ".codex"));
  const was = snapshot(folder);
  chmodSync(join(folder, ".codex"), 0o555);
  const { code, out } = await runner.run(folder, CONNECT);
  chmodSync(join(folder, ".codex"), 0o755);
  assert.equal(code, 1);
  assert.match(out, /Couldn't write .* \(EACCES\)\. Nothing changed\. If Codex's sandbox blocked this/);
  // What a user copies works in a shell, whatever the folder's name.
  const command = out.trim().split("\n").at(-1)!;
  assert.deepEqual(snapshot(folder), was);
  execFileSync("/bin/sh", ["-c", command], { cwd: runner.base, env: runner.env });
  assert.equal(readFolderAgent(folder).kind, "ok");
});

test("agents: names and ids, and the CLI's message when it fails", async () => {
  const answers = {
    "inbots workspace list": { out: [{ id: "w1", name: "Lab", role: "owner" }] },
    "inbots agent list --workspace w1": { out: { workspace: { id: "w1" }, agents: [{ id: "agent_1", username: "bot", description: "x", setUpHere: "set_up" }], damaged: [] } },
  };
  const { out } = await runner.run(runner.base, ["agents"], answers);
  assert.deepEqual(JSON.parse(out), [{ workspace: { id: "w1", name: "Lab" }, agents: [{ id: "agent_1", name: "bot" }] }]);
  const failed = await runner.run(runner.base, ["agents"], { "inbots workspace list": failure("not_signed_in", "You're not signed in to Inbots.") });
  assert.deepEqual(failed, { code: 1, out: "You're not signed in to Inbots. In a terminal run: inbots auth login\n" });
});

test("an entry the user commits: a worktree has the entry, and connecting there leaves the file as it is", async () => {
  const folder = runner.project("committed entry");
  mkdirSync(join(folder, ".codex"));
  writeFileSync(join(folder, ".codex", "config.toml"), ENTRY);
  appendFileSync(join(folder, ".codex", "config.toml"), "\n[features]\n");
  const was = readFileSync(join(folder, ".codex", "config.toml"), "utf8");
  assert.match((await runner.run(folder, ["status"])).out, /has the Inbots server entry but no key/);
  assert.equal((await runner.run(folder, CONNECT)).code, 0);
  assert.equal(readFileSync(join(folder, ".codex", "config.toml"), "utf8"), was);
});
