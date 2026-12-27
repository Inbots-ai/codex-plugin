import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import type { Reading } from "../scripts/process-info.ts";
import {
  addPending, claimListener, claimThreadLock, clearError, isSafeId, lockedThreads, readError, readListener, readMark, removeMark, restoreMark, readPending, readThreadLock,
  releaseListener, releaseThreadLock, removePending, takeListener, writeError, writeMark,
} from "../scripts/waiter-files.ts";
import { tempDir } from "./support/folder-layouts.ts";
import { useHome } from "./support/home.ts";

const home = tempDir();
const dir = join(home, ".inbots", "codex", "waiters");
after(useHome(home));
beforeEach(() => rmSync(join(home, ".inbots"), { recursive: true, force: true }));

const lock = (pid: number, startedAt = `start ${pid}`) => ({ pid, startedAt, folder: "/p", pluginVersion: "1" });
const listener = (pid: number) => ({ pid, startedAt: `start ${pid}`, thread: `t${pid}` });
const running = (...pids: number[]) => (pid: number): Reading => (pids.includes(pid) ? { pid, startedAt: `start ${pid}`, ppid: 1, name: "node", words: [] } : "gone");

test("a lock is held by a live waiter, and freed when that has ended or its id belongs to another program", () => {
  assert.equal(claimThreadLock("a", "t", lock(1), running(1)), undefined);
  assert.equal(claimThreadLock("a", "t", lock(1), running(1)), undefined, "claiming it again");
  assert.deepEqual(claimThreadLock("a", "t", lock(2), running(1, 2)), lock(1));
  assert.equal(claimThreadLock("a", "t", lock(2), running(2)), undefined, "gone");
  assert.equal(claimThreadLock("a", "t", lock(3), () => ({ pid: 2, startedAt: "later", ppid: 1, name: "vim", words: [] })), undefined, "id reused");
  assert.equal(readThreadLock("a", "t")?.pid, 3);
  assert.deepEqual(readdirSync(dir), ["a.t.lock"]);
});

test("a waiter that can't be read keeps its locks", () => {
  claimListener("a", listener(1), running(1));
  assert.deepEqual(claimListener("a", listener(2), () => "cant-read"), listener(1));
});

test("a damaged lock is replaced", () => {
  mkdirSync(dir, { recursive: true });
  for (const text of ["", "{", "null", '{"pid":-1,"startedAt":"x"}']) {
    writeFileSync(join(dir, "a.lock"), text);
    assert.equal(readListener("a"), undefined);
    assert.equal(claimListener("a", listener(1), running(1)), undefined);
  }
});

test("two takeovers: the last one holds the lock, and only the holder can release it", () => {
  claimListener("a", listener(1), running(1));
  takeListener("a", listener(2));
  takeListener("a", listener(3));
  releaseListener("a", listener(2));
  assert.equal(readListener("a")?.pid, 3);
  releaseListener("a", listener(3));
  assert.equal(readListener("a"), undefined);
  claimThreadLock("a", "t", lock(1), running(1));
  releaseThreadLock("a", "t", lock(1, "another start"));
  assert.equal(readThreadLock("a", "t")?.pid, 1);
});

test("lockedThreads: only this agent's threads", () => {
  for (const [agent, thread] of [["a", "t1"], ["a", "t2"], ["ab", "t3"]] as const) claimThreadLock(agent, thread, lock(1), running(1));
  claimListener("a", listener(1), running(1));
  assert.deepEqual(lockedThreads("a").sort(), ["t1", "t2"]);
});

test("marks: each has its own id, and later ones carry the last new start along", () => {
  assert.equal(readMark("a", "t"), undefined);
  writeMark("a", "t", "SessionStart", { newest: true });
  const first = readMark("a", "t")!;
  assert.equal(first.start, first.id);
  writeMark("a", "t", "SessionStart", { newest: false });
  writeMark("a", "t", "Stop");
  const stop = readMark("a", "t")!;
  assert.deepEqual([stop.event, stop.start], ["Stop", first.id]);
  assert.notEqual(stop.id, first.id);
  writeMark("a", "t", "SessionEnd", { server: { pid: 5, startedAt: "x" } });
  assert.deepEqual(readMark("a", "t")?.server, { pid: 5, startedAt: "x" });
  // Each mark remembers the last server before it that could be read.
  writeMark("a", "t", "Stop");
  writeMark("a", "t", "SessionEnd", { server: { pid: 6, startedAt: "y" } });
  assert.deepEqual([readMark("a", "t")?.server?.pid, readMark("a", "t")?.before?.pid], [6, 5]);
  writeFileSync(join(dir, "a.t.mark"), '{"id":"1","event":"Other"}');
  assert.equal(readMark("a", "t"), undefined);
});

test("a removed mark comes back, also into one that a hook has written since", () => {
  writeMark("a1", "t9", "SessionStart", { newest: true, loadedAt: 5 });
  const before = readMark("a1", "t9");
  removeMark("a1", "t9");
  restoreMark("a1", "t9", before);
  assert.deepEqual(readMark("a1", "t9"), before);

  removeMark("a1", "t9");
  writeMark("a1", "t9", "Stop");
  restoreMark("a1", "t9", before);
  const { event, start, loadedAt } = readMark("a1", "t9")!;
  assert.deepEqual([event, start, loadedAt], ["Stop", before!.start, 5]);

  writeMark("a1", "t9", "SessionStart", { newest: true, loadedAt: 6 });
  restoreMark("a1", "t9", before);
  assert.equal(readMark("a1", "t9")?.loadedAt, 6, "a newer start stays");
});

test("pending events: counted by kind, removed one by one", () => {
  assert.deepEqual(readPending("a"), []);
  for (const kind of ["message", "task", "other"] as const) addPending("a", kind);
  const pending = readPending("a");
  assert.deepEqual(pending.map(({ kind }) => kind).sort(), ["message", "other", "task"]);
  addPending("a", "message");
  removePending("a", pending);
  assert.deepEqual(readPending("a").map(({ kind }) => kind), ["message"]);
});

test("the error: one line with its time and its waiter; clearing it twice is fine", () => {
  writeError("a", "first\nsecond  line", new Date(0));
  assert.deepEqual(readError("a"), { since: "1970-01-01T00:00:00.000Z", cause: "first second line" });
  writeError("a", "x", new Date(0), { pid: 5, startedAt: "y" });
  assert.deepEqual(readError("a")?.by, { pid: 5, startedAt: "y" });
  clearError("a");
  clearError("a");
  assert.equal(readError("a"), undefined);
});

test("only the user can open the folder", { skip: process.platform === "win32" && "Windows has no file modes" }, () => {
  writeError("a", "x");
  assert.equal(statSync(dir).mode & 0o777, 0o700);
});

test("ids that would make another path aren't safe", () => {
  for (const id of ["..", "a/b", "a.b", "", undefined, "x".repeat(129)]) assert.equal(isSafeId(id), false, String(id));
  assert.equal(isSafeId("01a2a6c7-b6a1-7770-8272-ca47e33e1501"), true);
});
