import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { FolderAgent } from "../scripts/folder-agent.ts";
import type { Reading } from "../scripts/process-info.ts";
import type { ProgramResult, RunOptions } from "../scripts/run-program.ts";
import { notice, runWaiter } from "../scripts/waiter.ts";
import { addPending, claimThreadLock, readError, readListener, readMark, readPending, readThreadLock, takeListener, writeError, writeMark } from "../scripts/waiter-files.ts";
import { fakeClock } from "./support/clock.ts";
import { FAKE_KEY, tempDir } from "./support/folder-layouts.ts";
import { useHome } from "./support/home.ts";

const AGENT = "agent1";
const FOLDER = "/project";
const MESSAGE = JSON.stringify({ event: "message.created", data: { summary: "SENDER TEXT" } });
const TASK = JSON.stringify({ event: "task.updated", data: { taskId: "t1" } });
const MINUTE = 60_000;
const files = join(tempDir(), "home");

let world: ReturnType<typeof makeWorld>;
let undoHome: () => void;
beforeEach(() => {
  undoHome = useHome(files);
  world = makeWorld();
});
afterEach(async () => {
  await world.stopAll();
  rmSync(files, { recursive: true, force: true });
  undoHome();
});

// A machine with fake processes, a fake `inbots` holding one agent's events, and a fake `codex`.
function makeWorld() {
  const clock = fakeClock();
  const alive = new Map<number, string>([[1, "server"]]);
  const waiting: string[] = []; // the events on disk
  const listening = new Set<() => void>();
  const waiters: { stop: AbortController; done: Promise<void> }[] = [];
  let nextPid = 100;
  const w = {
    clock,
    alive,
    waiting,
    listening,
    unstick: [] as (() => void)[], // ends the stuck calls, one each
    rings: [] as { thread: string; text: string }[],
    keys: [] as (string | undefined)[],
    keySavedAt: 0,
    left: async () => true, // Inbots' answer: does anything still wait for the agent?
    questions: [] as string[], // the key of each time that it was asked
    agent: { kind: "ok", folder: FOLDER, agentId: AGENT, key: FAKE_KEY } as FolderAgent,
    inbots: undefined as ProgramResult | "hangs" | "stuck" | undefined, // what a call answers at once, instead of waiting. "stuck" doesn't even end when it's stopped
    codex: { kind: "exited", code: 0, stdout: "Queued", stderr: "" } as ProgramResult | "never",
    read: (pid: number, _timeoutMs?: number): Reading => {
      const startedAt = alive.get(pid);
      return startedAt === undefined ? "gone" : { pid, startedAt, ppid: 1, name: "node", words: [] };
    },
    start(thread: string, options: { newest?: boolean; version?: string; agentId?: string } = {}) {
      const pid = nextPid++;
      alive.set(pid, `start ${pid}`);
      const stop = new AbortController();
      const deps = {
        pid,
        env: { PATH: "x", INBOTS_AGENT_KEY: "from-outside" },
        now: clock.now,
        sleep: clock.sleep,
        run,
        readAgent: () => w.agent,
        keySavedAt: () => w.keySavedAt,
        read: (other: number, timeoutMs?: number) => w.read(other, timeoutMs),
        anythingWaiting: (key: string) => (w.questions.push(key), w.left()),
        kill: (other: number) => waitersByPid.get(other)?.abort(),
        stop: stop.signal,
      };
      waitersByPid.set(pid, stop);
      const done = runWaiter({ agentId: AGENT, thread, cwd: FOLDER, newest: options.newest ?? true, pluginVersion: options.version ?? "1" }, deps)
        .finally(() => alive.delete(pid));
      const waiter = { pid, stop, done, exited: false };
      void done.then(() => (waiter.exited = true));
      waiters.push(waiter);
      return waiter;
    },
    arrive(...events: string[]) {
      waiting.push(...events);
      for (const wake of [...listening]) wake();
    },
    async stopAll() {
      for (const { stop } of waiters) stop.abort();
      await clock.advance(5 * MINUTE);
      await Promise.all(waiters.map(({ done }) => done));
    },
  };
  const waitersByPid = new Map<number, AbortController>();

  async function run(name: string, args: string[], { env, signal, onStdout }: RunOptions = {}): Promise<ProgramResult> {
    if (name === "codex") {
      assert.equal(env?.INBOTS_AGENT_KEY, undefined, "codex got a key");
      if (w.codex === "never") return new Promise(() => {});
      if (w.codex.kind === "exited" && w.codex.code === 0) w.rings.push({ thread: args[args.indexOf("--thread") + 1]!, text: args[args.indexOf("--message") + 1]! });
      return w.codex;
    }
    w.keys.push(env?.INBOTS_AGENT_KEY);
    const hangs = w.inbots === "hangs" || w.inbots === "stuck";
    const stuck = w.inbots === "stuck";
    if (typeof w.inbots === "object") return w.inbots;
    let stdout = "";
    const take = () => {
      while (waiting.length > 0) stdout += `${waiting.shift()}\n`;
      if (stdout !== "") onStdout?.(stdout);
      return stdout !== "";
    };
    if (!hangs && take()) return { kind: "exited", code: 0, stdout, stderr: "" };
    return new Promise((resolve) => {
      const finish = (result: ProgramResult) => {
        listening.delete(wake);
        signal?.removeEventListener("abort", stopped);
        resolve(result);
      };
      const wake = () => void (take() && finish({ kind: "exited", code: 0, stdout, stderr: "" }));
      const stopped = () => finish({ kind: "stopped", stdout, stderr: "" });
      if (stuck) return void w.unstick.push(stopped);
      signal?.addEventListener("abort", stopped);
      if (hangs) return;
      listening.add(wake);
      void clock.sleep(Number(args[args.indexOf("--wait") + 1]) * 1000).then(() => finish({ kind: "exited", code: 0, stdout, stderr: "" }));
    });
  }
  return w;
}

const seconds = (n: number) => world.clock.advance(n * 1000);
const startSession = (thread: string) => {
  writeMark(AGENT, thread, "SessionStart", { newest: true });
  return world.start(thread);
};
const texts = () => world.rings.map(({ thread, text }) => `${thread}: ${text}`);

test("mail: one notice with counts only, in the waiter's own thread", async () => {
  startSession("t1");
  await seconds(5);
  assert.deepEqual(world.rings, []);
  world.arrive(MESSAGE, TASK, TASK, "not json");
  await seconds(2);
  assert.deepEqual(texts(), ["t1: [Inbots plugin] New mail: 1 message, 2 task updates, 1 other update. Call check_inbox and list_task."]);
  assert.deepEqual(readPending(AGENT), []);
});

test("notice: singular and plural", () => {
  const of = (...kinds: ("message" | "task" | "other")[]) => notice(kinds.map((kind) => ({ file: "", kind })));
  assert.match(of("message"), /New mail: 1 message\. Call/);
  assert.match(of("message", "message", "task"), /New mail: 2 messages, 1 task update\. Call/);
});

test("mail that came before the session rings at once", async () => {
  world.waiting.push(MESSAGE);
  startSession("t1");
  await seconds(3);
  assert.equal(world.rings.length, 1);
});

test("the files hold no key and nothing from a message", async () => {
  world.codex = { kind: "exited", code: 1, stdout: "", stderr: "no" };
  startSession("t1");
  world.arrive(MESSAGE);
  await seconds(3);
  const dir = join(files, ".inbots", "codex", "waiters");
  const all = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => entry.name + readFileSync(join(entry.parentPath, entry.name), "utf8")).join("\n");
  assert.match(all, /\.message/);
  assert.doesNotMatch(all, new RegExp(`${FAKE_KEY}|SENDER TEXT`));
});

test("one ring per turn: the next one waits for Stop", async () => {
  startSession("t1");
  world.arrive(MESSAGE);
  await seconds(2);
  world.arrive(MESSAGE);
  world.arrive(TASK);
  await seconds(60);
  assert.equal(world.rings.length, 1);
  writeMark(AGENT, "t1", "Stop");
  await seconds(2);
  assert.match(texts()[1]!, /1 message, 1 task update/);
});

test("mail that the agent handled in the turn of our notice doesn't ring again", async () => {
  startSession("t1");
  world.arrive(MESSAGE);
  await seconds(2);
  assert.deepEqual([world.rings.length, world.questions], [1, []], "an idle session rings without asking Inbots");
  world.arrive(MESSAGE, TASK);
  await seconds(5);
  world.left = async () => false;
  writeMark(AGENT, "t1", "Stop");
  await seconds(5);
  assert.deepEqual([world.rings.length, world.questions, readPending(AGENT)], [1, [FAKE_KEY], []]);
  world.arrive(MESSAGE);
  await seconds(2);
  assert.deepEqual([world.rings.length, world.questions.length], [2, 1], "idle again, so new mail rings without a question");
});

test("mail in the last moment of a turn, just before Stop: the waiter still asks whether it was handled", async () => {
  startSession("t1");
  world.arrive(MESSAGE);
  await seconds(2);
  world.left = async () => false;
  world.arrive(MESSAGE);
  writeMark(AGENT, "t1", "Stop"); // the waiter hasn't looked since the mail came
  await seconds(5);
  assert.deepEqual([world.rings.length, world.questions, readPending(AGENT)], [1, [FAKE_KEY], []]);
});

test("only the events from before the question are dropped", async () => {
  startSession("t1");
  world.arrive(MESSAGE);
  await seconds(2);
  world.arrive(MESSAGE);
  await seconds(5);
  world.left = () => world.clock.sleep(3000).then(() => false);
  writeMark(AGENT, "t1", "Stop");
  await seconds(2);
  world.arrive(TASK);
  await seconds(5);
  assert.deepEqual(texts().slice(1), ["t1: [Inbots plugin] New mail: 1 task update. Call check_inbox and list_task."]);
});

test("an event of a kind we don't know rings without a question", async () => {
  startSession("t1");
  world.arrive(MESSAGE);
  await seconds(2);
  world.arrive("not json");
  world.left = async () => false;
  await seconds(5);
  writeMark(AGENT, "t1", "Stop");
  await seconds(2);
  assert.deepEqual([world.rings.length, world.questions], [2, []]);
});

test("another session takes over, or the waiter is stopped, during the question: no ring here", async () => {
  startSession("t1");
  world.arrive(MESSAGE);
  await seconds(2);
  world.arrive(MESSAGE);
  await seconds(5);
  world.left = () => world.clock.sleep(4000).then(() => true);
  writeMark(AGENT, "t1", "Stop");
  await seconds(2);
  startSession("t2");
  await seconds(10);
  assert.deepEqual(world.rings.map(({ thread }) => thread), ["t1", "t2"]);
});

// Its id begins with the time it started, as Codex makes them.
const chat = (startedAt: number) => `${startedAt.toString(16).padStart(12, "0").replace(/(.{8})/, "$1-")}-7000-8000-000000000000`;

test("a chat from before the folder was connected isn't woken; the next chat gets the mail, once", async () => {
  const old = chat(world.clock.now());
  await seconds(60);
  world.keySavedAt = world.clock.now(); // connected in the old chat, whose turn then ends
  world.waiting.push(MESSAGE);
  writeMark(AGENT, old, "Stop");
  world.start(old, { newest: false });
  await seconds(30);
  assert.deepEqual([world.rings, world.waiting.length, readListener(AGENT)], [[], 1, undefined]);

  const next = chat(world.clock.now());
  writeMark(AGENT, next, "SessionStart", { newest: true, loadedAt: world.clock.now() });
  world.start(next);
  await seconds(30);
  assert.deepEqual(world.rings.map(({ thread }) => thread), [next]);
});

test("the key changes: a chat with the old one stops taking mail, until Codex opens it again", async () => {
  const mine = chat(world.clock.now());
  writeMark(AGENT, mine, "SessionStart", { newest: true, loadedAt: world.clock.now() });
  world.start(mine);
  await seconds(10);
  assert.equal(readListener(AGENT)?.thread, mine);
  world.agent = { kind: "ok", folder: FOLDER, agentId: AGENT, key: "new key" };
  world.keySavedAt = world.clock.now();
  await seconds(10);
  world.arrive(MESSAGE);
  await seconds(10);
  assert.deepEqual([world.rings, world.waiting.length, readListener(AGENT)], [[], 1, undefined]);
  writeMark(AGENT, mine, "SessionStart", { newest: true, loadedAt: world.clock.now() });
  await seconds(5);
  assert.equal(world.rings.length, 1);
});

test("a plugin update in a chat that was opened again after connecting: it's still woken", async () => {
  const mine = chat(world.clock.now());
  await seconds(60);
  world.keySavedAt = world.clock.now();
  await seconds(60);
  const loadedAt = world.clock.now();
  writeMark(AGENT, mine, "SessionStart", { newest: true, loadedAt });
  world.start(mine);
  await seconds(5);
  world.arrive(MESSAGE);
  await seconds(5);

  writeMark(AGENT, mine, "SessionStart", { newest: true, loadedAt });
  world.start(mine, { version: "2" }); // the old waiter stops, and removes the chat's mark
  await seconds(10);
  assert.equal(readThreadLock(AGENT, mine)?.pluginVersion, "2");
  writeMark(AGENT, mine, "Stop");
  world.arrive(MESSAGE);
  await seconds(5);
  assert.equal(world.rings.length, 2);
});

test("a chat that may have working tools is woken: a mark from version 0.1.0, or an id without a time", async () => {
  const old = chat(world.clock.now());
  world.keySavedAt = world.clock.now() + 1000;
  for (const thread of [old, "t1"]) {
    writeMark(AGENT, thread, "SessionStart", { newest: true });
    world.start(thread);
    await seconds(5);
    world.arrive(MESSAGE);
    await seconds(5);
    assert.equal(world.rings.at(-1)?.thread, thread);
  }
});

test("a new key, then a Codex restart: the chat's tools are loaded anew, so it's woken before any hook ran", async () => {
  const mine = chat(world.clock.now());
  const server = { pid: 1, startedAt: "server" };
  writeMark(AGENT, mine, "SessionStart", { newest: true, loadedAt: world.clock.now(), server });
  world.start(mine);
  await seconds(10);
  world.keySavedAt = world.clock.now();
  await seconds(10);
  assert.equal(readListener(AGENT), undefined);
  writeMark(AGENT, mine, "SessionEnd", { server });
  await seconds(2);
  world.alive.delete(1);
  await seconds(30);
  world.arrive(MESSAGE);
  await seconds(5);
  assert.equal(world.rings.length, 1);
});

test("an interrupted or failed turn runs no Stop: the next ring comes after 10 minutes", async () => {
  startSession("t1");
  world.arrive(MESSAGE);
  await seconds(2);
  world.arrive(MESSAGE);
  await seconds(9 * 60);
  assert.equal(world.rings.length, 1);
  await seconds(62);
  assert.equal(world.rings.length, 2);
});

test("codex queue fails: the count stays, the error keeps its first time, and it rings once when it works", async () => {
  world.codex = { kind: "exited", code: 1, stdout: "", stderr: "Error: no such thread\nmore" };
  startSession("t1");
  world.arrive(MESSAGE);
  await seconds(2);
  const error = readError(AGENT);
  assert.equal(error?.cause, "Error: no such thread");
  await seconds(150);
  assert.deepEqual(readError(AGENT), error);
  assert.equal(readPending(AGENT).length, 1);
  world.codex = { kind: "exited", code: 0, stdout: "", stderr: "" };
  await seconds(60);
  assert.equal(world.rings.length, 1);
  assert.equal(readError(AGENT), undefined);
});

test("codex isn't on PATH, or never returns: an error, and another try", async () => {
  world.codex = { kind: "missing" };
  startSession("t1");
  world.arrive(MESSAGE);
  await seconds(2);
  assert.match(readError(AGENT)!.cause, /codex command isn't on PATH/);
  world.codex = "never";
  await seconds(125);
  assert.match(readError(AGENT)!.cause, /didn't finish within 60 s/);
  world.codex = { kind: "exited", code: 0, stdout: "", stderr: "" };
  await seconds(61);
  assert.equal(world.rings.length, 1);
});

test("inbots fails or is missing: an error, a retry after a minute, and the error goes when waiting works", async () => {
  world.inbots = { kind: "missing" };
  startSession("t1");
  await seconds(3);
  assert.match(readError(AGENT)!.cause, /inbots command isn't on PATH/);
  world.inbots = { kind: "exited", code: 1, stdout: "", stderr: "This agent isn't set up on this machine.\n" };
  await seconds(60);
  assert.match(readError(AGENT)!.cause, /isn't set up/);
  assert.equal(world.keys.length, 2);
  world.inbots = undefined;
  await seconds(70);
  assert.equal(readError(AGENT), undefined);
  world.arrive(MESSAGE);
  await seconds(2);
  assert.equal(world.rings.length, 1);
});

test("inbots hangs: an error within 11 minutes that stays, and once it works again, mail rings and the error goes", async () => {
  world.inbots = "hangs";
  startSession("t1");
  world.arrive(MESSAGE);
  await seconds(11 * 60 + 10);
  const error = readError(AGENT);
  assert.match(error?.cause ?? "", /didn't answer/);
  await seconds(5 * 60);
  assert.deepEqual(readError(AGENT), error, "a hanging CLI counts as working");
  assert.deepEqual(world.rings, []);

  world.inbots = undefined;
  await seconds(130);
  assert.equal(world.rings.length, 1);
  assert.equal(readError(AGENT), undefined);
});

test("inbots can't even be ended: the error shows anyway, nothing is started beside it, and mail rings once it's gone", async () => {
  world.inbots = "stuck";
  startSession("t1");
  world.arrive(MESSAGE);
  await seconds(11 * 60 + 10);
  const error = readError(AGENT);
  assert.match(error?.cause ?? "", /didn't answer/);
  world.inbots = undefined;
  await seconds(60 * 60);
  assert.deepEqual(readError(AGENT), error);
  assert.equal(world.keys.length, 1);

  world.unstick[0]!();
  await seconds(130);
  assert.equal(world.rings.length, 1);
  assert.equal(readError(AGENT), undefined);
});

test("a new key while inbots can't be ended: an error within seconds, and the new key once it's gone", async () => {
  world.inbots = "stuck";
  startSession("t1");
  await seconds(20);
  assert.equal(readError(AGENT), undefined);
  world.agent = { kind: "ok", folder: FOLDER, agentId: AGENT, key: "new key" };
  world.inbots = undefined;
  await seconds(12);
  assert.match(readError(AGENT)?.cause ?? "", /didn't answer/);
  world.unstick[0]!();
  world.arrive(MESSAGE);
  await seconds(130);
  assert.deepEqual([world.keys.at(-1), world.rings.length, readError(AGENT)], ["new key", 1, undefined]);
});

test("another session takes over while inbots can't be ended: mail rings there", async () => {
  world.inbots = "stuck";
  startSession("t1");
  await seconds(20);
  world.inbots = undefined;
  startSession("t2");
  await seconds(5);
  world.arrive(MESSAGE);
  await seconds(5);
  assert.deepEqual(world.rings.map(({ thread }) => thread), ["t2"]);
  await seconds(60);
  assert.equal(readError(AGENT), undefined);
});

test("the waiter is stopped, or the folder disconnected, while inbots can't be ended: it leaves within seconds", async () => {
  world.inbots = "stuck";
  const stopped = world.start("t1");
  await seconds(20);
  stopped.stop.abort();
  await seconds(7);
  assert.deepEqual([stopped.exited, readThreadLock(AGENT, "t1")], [true, undefined]);

  const disconnected = world.start("t2");
  await seconds(20);
  world.agent = { kind: "none" } as FolderAgent;
  await seconds(12);
  assert.deepEqual([disconnected.exited, readThreadLock(AGENT, "t2"), readError(AGENT)], [true, undefined, undefined]);
});

test("after a CLI that hung, the error also goes without mail", async () => {
  world.inbots = "hangs";
  startSession("t1");
  await seconds(12 * 60);
  assert.notEqual(readError(AGENT), undefined);
  world.inbots = undefined;
  await seconds(140);
  assert.equal(readError(AGENT), undefined);
});

test("an idle day is no error, and neither is a night's sleep", async () => {
  startSession("t1");
  for (let hour = 0; hour < 24; hour++) {
    await seconds(3600);
    assert.equal(readError(AGENT), undefined);
  }
  world.clock.jump(8 * 60 * MINUTE);
  await seconds(1);
  assert.equal(readError(AGENT), undefined);
  world.arrive(MESSAGE);
  await seconds(2);
  assert.equal(world.rings.length, 1);
});

test("events that couldn't be marked delivered still ring, and the reason stays", async () => {
  startSession("t1");
  await seconds(1);
  world.inbots = { kind: "exited", code: 0, stdout: `${MESSAGE}\n`, stderr: "Inbots rejected bot's agent key\n" };
  world.arrive("");
  await seconds(1);
  world.inbots = undefined;
  await seconds(20);
  assert.match(readError(AGENT)!.cause, /rejected/);
  // Connected again: the reason was about the old key.
  world.agent = { kind: "ok", folder: FOLDER, agentId: AGENT, key: "second" };
  await seconds(6);
  assert.equal(readError(AGENT), undefined);
});

for (const [name, works] of [["rings", () => world.arrive(MESSAGE)], ["waits for mail", () => {}]] as const) {
  test(`an error that a killed waiter or a failed start left behind goes when a waiter ${name}`, async () => {
    for (const by of [undefined, { pid: 50, startedAt: "dead" }]) {
      writeError(AGENT, "old", new Date(0), by);
      startSession("t1");
      works();
      await seconds(name === "rings" ? 2 : 12);
      assert.equal(readError(AGENT), undefined);
      await world.stopAll();
    }
  });
}

test("the error of another live waiter stays, and this waiter's own shows after it", async () => {
  world.alive.set(50, "alive");
  writeError(AGENT, "theirs", new Date(0), { pid: 50, startedAt: "alive" });
  const waiter = startSession("t1");
  world.arrive(MESSAGE);
  await seconds(20);
  assert.equal(world.rings.length, 1);
  assert.equal(readError(AGENT)?.cause, "theirs");
  world.agent = { kind: "unreadable", path: "/project/key", why: "mine" };
  await seconds(10);
  assert.equal(readError(AGENT)?.cause, "theirs");
  world.alive.delete(50);
  await seconds(6);
  assert.equal(readError(AGENT)?.cause, "/project/key: mine");
  waiter.stop.abort();
  await seconds(2);
  assert.equal(readError(AGENT), undefined);
});

test("a waiter whose codex queue failed drops that error when another session listens", async () => {
  world.codex = { kind: "exited", code: 1, stdout: "", stderr: "no" };
  startSession("t1");
  world.arrive(MESSAGE);
  await seconds(2);
  assert.equal(readError(AGENT)?.cause, "no");
  world.codex = { kind: "exited", code: 0, stdout: "", stderr: "" };
  startSession("t2");
  await seconds(12);
  assert.match(texts()[0]!, /^t2: /);
  assert.equal(readError(AGENT), undefined);
});

test("a computer where the first look at a process takes half a minute: the waiter still starts", async () => {
  const read = world.read;
  world.read = (pid, timeoutMs = 5000) => (timeoutMs < 30_000 ? "cant-read" : read(pid));
  startSession("t1");
  world.arrive(MESSAGE);
  await seconds(3);
  assert.equal(world.rings.length, 1);
  assert.equal(readError(AGENT), undefined);
});

test("one waiter per thread: a second one leaves", async () => {
  const first = startSession("t1");
  await seconds(2);
  const second = world.start("t1", { newest: false });
  await seconds(1);
  assert.deepEqual([first.exited, second.exited], [false, true]);
  assert.equal(readThreadLock(AGENT, "t1")?.pid, first.pid);
});

test("a waiter of another plugin version is replaced", async () => {
  const old = startSession("t1");
  await seconds(2);
  const next = world.start("t1", { version: "2" });
  await seconds(5);
  assert.deepEqual([old.exited, next.exited], [true, false]);
  world.arrive(MESSAGE);
  await seconds(2);
  assert.equal(world.rings.length, 1);
});

test("a dead waiter's locks and pending events are taken over", async () => {
  claimThreadLock(AGENT, "t1", { pid: 50, startedAt: "dead", folder: FOLDER, pluginVersion: "1" });
  takeListener(AGENT, { pid: 50, startedAt: "dead", thread: "t1" });
  world.alive.set(50, "another program");
  addPending(AGENT, "message");
  world.start("t1", { newest: false }); // as the Stop hook does
  await seconds(3);
  assert.equal(world.rings.length, 1);
});

test("a listener that can't be read isn't replaced", async () => {
  takeListener(AGENT, { pid: 50, startedAt: "x", thread: "t0" });
  const read = world.read;
  world.read = (pid) => (pid === 50 ? "cant-read" : read(pid));
  world.start("t1", { newest: false });
  await seconds(20);
  assert.equal(readListener(AGENT)?.pid, 50);
  assert.equal(world.keys.length, 0);
});

test("two sessions: only the listener rings, the newest one, and the other takes over when it goes", async () => {
  startSession("t1");
  await seconds(2);
  const second = startSession("t2");
  await seconds(3);
  world.arrive(MESSAGE);
  addPending(AGENT, "task"); // both can see it
  await seconds(15);
  assert.deepEqual(texts(), ["t2: [Inbots plugin] New mail: 1 message, 1 task update. Call check_inbox and list_task."]);
  assert.equal(world.listening.size, 1);
  second.stop.abort();
  await seconds(8);
  world.arrive(MESSAGE);
  await seconds(2);
  assert.match(texts()[1]!, /^t1: /);
});

test("a waiter that Stop started doesn't take a live listener's place", async () => {
  startSession("t1");
  await seconds(2);
  writeMark(AGENT, "t2", "SessionStart", { newest: true });
  writeMark(AGENT, "t2", "Stop");
  world.start("t2", { newest: false });
  await seconds(20);
  assert.equal(readListener(AGENT)?.thread, "t1");
});

test("a takeover while the old listener's CLI still takes an event: the new listener rings for it, once", async () => {
  startSession("t1");
  await seconds(2);
  startSession("t2");
  await seconds(0);
  assert.equal(readListener(AGENT)?.thread, "t2");
  world.arrive(MESSAGE); // the old listener hasn't looked at its lock yet, and its CLI is first in line
  await seconds(20);
  assert.deepEqual(texts().map((text) => text.slice(0, 3)), ["t2:"]);
});

test("a second start in a thread, whose mark a quick Stop replaced, still makes it the listener", async () => {
  startSession("t1");
  await seconds(2);
  startSession("t2");
  await seconds(3);
  writeMark(AGENT, "t1", "SessionStart", { newest: true });
  writeMark(AGENT, "t1", "Stop");
  await seconds(2);
  assert.equal(readListener(AGENT)?.thread, "t1");
});

test("a compaction doesn't make its session the listener", async () => {
  startSession("t1");
  await seconds(2);
  startSession("t2");
  await seconds(2);
  writeMark(AGENT, "t1", "SessionStart", { newest: false });
  await seconds(10);
  assert.equal(readListener(AGENT)?.thread, "t2");
});

const server = { pid: 1, startedAt: "server" };

test("the session is closed: no ring, another session listens, and it exits after 5 minutes", async () => {
  const closed = startSession("t1");
  await seconds(2);
  writeMark(AGENT, "t1", "SessionEnd", { server });
  await seconds(2);
  assert.equal(readListener(AGENT), undefined);
  world.arrive(MESSAGE);
  await seconds(4 * 60);
  assert.deepEqual([world.rings.length, closed.exited, world.waiting.length], [0, false, 1]);
  await seconds(62);
  assert.equal(closed.exited, true);
  assert.equal(readMark(AGENT, "t1"), undefined);
  assert.equal(readThreadLock(AGENT, "t1"), undefined);
});

test("Codex restarted, but SessionEnd couldn't look up its server in time: the last hook's server decides", async () => {
  const waiter = startSession("t1");
  writeMark(AGENT, "t1", "Stop", { server });
  await seconds(2);
  writeMark(AGENT, "t1", "SessionEnd");
  await seconds(60);
  assert.equal(readListener(AGENT), undefined, "closed, as far as anyone knows");
  world.alive.delete(1);
  await seconds(25);
  world.arrive(MESSAGE);
  await seconds(2);
  assert.deepEqual([world.rings.length, waiter.exited], [1, false]);
});

test("SessionEnd without a server counts as closed", async () => {
  const closed = startSession("t1");
  writeMark(AGENT, "t1", "SessionEnd");
  world.alive.delete(1);
  await seconds(5 * 60 + 5);
  assert.equal(closed.exited, true);
});

test("closed, then a new session: it listens at its first prompt", async () => {
  startSession("t1");
  await seconds(2);
  writeMark(AGENT, "t1", "SessionEnd", { server });
  startSession("t2");
  world.arrive(MESSAGE);
  await seconds(3);
  assert.match(texts()[0]!, /^t2: /);
});

test("Codex restarted: it listens again, rings once, and leaves later events on disk until a hook runs", async () => {
  const waiter = startSession("t1");
  await seconds(2);
  writeMark(AGENT, "t1", "SessionEnd", { server });
  world.alive.delete(1);
  await seconds(25);
  world.arrive(MESSAGE);
  await seconds(2);
  assert.equal(world.rings.length, 1);
  assert.equal(readPending(AGENT).length, 1, "kept until someone has seen the notice");
  world.arrive(TASK);
  await seconds(20 * 60);
  assert.deepEqual([world.rings.length, world.waiting.length, waiter.exited], [1, 1, false]);
  // The notice started a turn, so the hooks run again.
  writeMark(AGENT, "t1", "SessionStart", { newest: true });
  writeMark(AGENT, "t1", "Stop");
  await seconds(3);
  assert.match(texts()[1]!, /New mail: 1 task update\./);
  assert.deepEqual(readPending(AGENT), []);
  assert.deepEqual(world.questions, [], "no event came during a turn");
});

for (const [name, marks] of [["cut off a turn, so no Stop came", ["SessionEnd"]], ["came right after a turn, so SessionEnd replaced its Stop", ["Stop", "SessionEnd"]]] as const) {
  test(`a Codex restart ${name}: the next mail still rings`, async () => {
    startSession("t1");
    world.arrive(MESSAGE);
    await seconds(2);
    assert.equal(world.rings.length, 1);
    for (const event of marks) writeMark(AGENT, "t1", event, { server });
    world.alive.delete(1);
    world.arrive(TASK);
    await seconds(25);
    assert.match(texts()[1]!, /New mail: 1 task update\./);
  });
}

// A new server opens its sessions again by itself. When the terminal reconnects, it closes that copy and opens it once
// more, so SessionEnd also runs there, and no other hook until the next prompt.
for (const [name, first] of [["after", ["SessionEnd"]], ["without", []]] as const) {
  test(`Codex restarted and the terminal reconnected, ${name} a SessionEnd from the old server: mail rings without a prompt`, async () => {
    const waiter = startSession("t1");
    writeMark(AGENT, "t1", "Stop", { server });
    await seconds(2);
    for (const event of first) writeMark(AGENT, "t1", event, { server });
    world.alive.delete(1);
    world.alive.set(2, "server 2");
    const next = { pid: 2, startedAt: "server 2" };
    writeMark(AGENT, "t1", "SessionEnd", { server: next });
    await seconds(25);
    world.arrive(MESSAGE);
    await seconds(2);
    assert.equal(world.rings.length, 1);
    writeMark(AGENT, "t1", "SessionStart", { newest: true, server: next });
    writeMark(AGENT, "t1", "Stop", { server: next });
    await seconds(3);
    assert.deepEqual(readPending(AGENT), []);
    world.arrive(TASK);
    await seconds(2);
    assert.equal(world.rings.length, 2);

    // Closed for real.
    writeMark(AGENT, "t1", "SessionEnd", { server: next });
    await seconds(2);
    world.arrive(TASK);
    await seconds(5 * 60);
    assert.deepEqual([world.rings.length, world.waiting.length, waiter.exited], [2, 1, true]);
  });
}

test("Codex restarted and the terminal never came back: one ring there, and the mail also rings in the next session", async () => {
  const old = startSession("t1");
  writeMark(AGENT, "t1", "Stop", { server });
  await seconds(2);
  writeMark(AGENT, "t1", "SessionEnd", { server });
  world.alive.delete(1);
  world.alive.set(2, "server 2");
  await seconds(60);
  writeMark(AGENT, "t1", "SessionEnd", { server: { pid: 2, startedAt: "server 2" } }); // it unloads the session nobody opened
  await seconds(30);
  world.arrive(MESSAGE);
  await seconds(5);
  assert.deepEqual(world.rings.map(({ thread }) => thread), ["t1"]);
  startSession("t2");
  await seconds(5);
  assert.deepEqual(world.rings.map(({ thread }) => thread), ["t1", "t2"]);
  assert.deepEqual([readPending(AGENT), world.waiting, old.exited], [[], [], true]);
});

test("Codex restarted, then the session is closed without a prompt: no ring, and the waiter exits", async () => {
  const waiter = startSession("t1");
  writeMark(AGENT, "t1", "Stop", { server });
  await seconds(2);
  world.alive.delete(1);
  world.alive.set(2, "server 2");
  for (let n = 0; n < 2; n++) {
    writeMark(AGENT, "t1", "SessionEnd", { server: { pid: 2, startedAt: "server 2" } });
    await seconds(60);
  }
  world.arrive(MESSAGE);
  await seconds(5 * 60);
  assert.deepEqual([world.rings.length, world.waiting.length, waiter.exited], [0, 1, true]);
});

test("Codex restarted while the computer slept: it still listens again", async () => {
  const waiter = startSession("t1");
  await seconds(2);
  writeMark(AGENT, "t1", "SessionEnd", { server });
  await seconds(2);
  world.alive.delete(1);
  world.clock.jump(10 * MINUTE);
  await seconds(25);
  assert.equal(waiter.exited, false);
  world.arrive(MESSAGE);
  await seconds(2);
  assert.equal(world.rings.length, 1);
});

test("Codex quit, then reopened with one prompt: the same waiter goes on as a normal one", async () => {
  const waiter = startSession("t1");
  await seconds(2);
  writeMark(AGENT, "t1", "SessionEnd", { server });
  world.alive.delete(1);
  await seconds(60);
  writeMark(AGENT, "t1", "SessionStart", { newest: true });
  await seconds(3);
  for (const n of [1, 2]) {
    world.arrive(MESSAGE);
    await seconds(2);
    writeMark(AGENT, "t1", "Stop");
    assert.equal(world.rings.length, n);
    await seconds(2);
  }
  assert.equal(waiter.exited, false);
});

test("Codex quit and a new session instead: it also rings for mail announced only in the old thread", async () => {
  startSession("t1");
  await seconds(2);
  writeMark(AGENT, "t1", "SessionEnd", { server });
  world.alive.delete(1);
  await seconds(25);
  world.arrive(MESSAGE);
  await seconds(2);
  world.alive.set(2, "new server");
  startSession("t2");
  await seconds(10);
  assert.deepEqual(texts().map((text) => text.slice(0, 3)), ["t1:", "t2:"]);
});

test("Codex quit with two sessions: one waiter stays", async () => {
  const both = [startSession("t1"), startSession("t2")];
  await seconds(6);
  for (const thread of ["t1", "t2"]) writeMark(AGENT, thread, "SessionEnd", { server });
  world.alive.delete(1);
  await seconds(60);
  assert.equal(both.filter(({ exited }) => exited).length, 1);
});

test("a new key: the CLI starts again with it within seconds", async () => {
  startSession("t1");
  await seconds(2);
  world.agent = { kind: "ok", folder: FOLDER, agentId: AGENT, key: "second" };
  await seconds(7);
  assert.deepEqual(world.keys, [FAKE_KEY, "second"]);
});

for (const [name, agent] of [
  ["disconnected", { kind: "none" }],
  ["connected to another agent", { kind: "ok", folder: FOLDER, agentId: "agent2", key: "k" }],
] as [string, FolderAgent][]) {
  test(`the folder is ${name}: the waiter leaves`, async () => {
    const waiter = startSession("t1");
    await seconds(2);
    world.agent = agent;
    await seconds(6);
    assert.equal(waiter.exited, true);
    assert.equal(world.listening.size, 0);
    assert.equal(readListener(AGENT), undefined);
  });
}

for (const [name, agent, cause] of [
  ["has no Inbots entry", { kind: "no-mcp-entry", folder: FOLDER, agentId: AGENT, key: FAKE_KEY }, /entry in \.codex\/config\.toml/],
  ["can't be read", { kind: "unreadable", path: "/project/key", why: "it isn't valid JSON" }, /isn't valid JSON/],
] as [string, FolderAgent, RegExp][]) {
  test(`the folder ${name}: no events are taken, status can say why, and it goes on when that's fixed`, async () => {
    const waiter = startSession("t1");
    await seconds(2);
    const good = world.agent;
    world.agent = agent;
    await seconds(6);
    world.arrive(MESSAGE);
    await seconds(20);
    assert.deepEqual([world.rings.length, world.waiting.length, waiter.exited], [0, 1, false]);
    assert.match(readError(AGENT)!.cause, cause);
    world.agent = good;
    await seconds(12);
    assert.equal(world.rings.length, 1);
    assert.equal(readError(AGENT), undefined);
  });
}

test("stopped: the CLI is stopped, and the locks and marks are gone", async () => {
  const waiter = startSession("t1");
  await seconds(2);
  waiter.stop.abort();
  await seconds(2);
  assert.equal(waiter.exited, true);
  assert.equal(world.listening.size, 0);
  assert.deepEqual(readdirSync(join(files, ".inbots", "codex", "waiters")), []);
  assert.equal(existsSync(files), true);
});
