import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { utimesSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import { readProcess, type ProcessInfo } from "../scripts/process-info.ts";
import { claimThreadLock, lockedThreads, readListener, readThreadLock, signOfLife, takeListener, writeMark } from "../scripts/waiter-files.ts";
import { listWaiters, stopWaiters } from "../scripts/waiters.ts";
import { tempDir } from "./support/folder-layouts.ts";
import { useHome } from "./support/home.ts";

const home = tempDir();
after(useHome(home));
const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
});

// A process that stands for a waiter, with its lock. It doesn't clean up after itself, like a crashed one.
function standIn(thread: string, folder: string, startedAt?: string): number {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  children.push(child);
  const info = readProcess(child.pid!, 30000) as ProcessInfo;
  claimThreadLock("a", thread, { pid: child.pid!, startedAt: startedAt ?? info.startedAt, folder, pluginVersion: "1" });
  return child.pid!;
}
const age = (thread: string, seconds: number) => {
  const at = new Date(Date.now() - seconds * 1000);
  utimesSync(join(home, ".inbots", "codex", "waiters", `a.${thread}.lock`), at, at);
};
// Not kill(pid, 0): on Linux that still finds a child that has ended until Node collects it.
const isAlive = (pid: number) => readProcess(pid, 30000) !== "gone";

test("listWaiters: a recent sign of life is enough; otherwise the process decides", { timeout: 60000 }, () => {
  const pid = standIn("t1", "/p");
  takeListener("a", { pid, startedAt: readThreadLock("a", "t1")!.startedAt, thread: "t1" });
  age("t1", 60);
  standIn("t2", "/p", "another start");
  writeMark("a", "t2", "SessionEnd");
  const state = () => Object.fromEntries(listWaiters("a").map((waiter) => [waiter.thread, waiter]));
  assert.deepEqual(state().t1, { thread: "t1", folder: "/p", pid, state: "running", listening: true, pluginVersion: "1", leftBehind: false });
  assert.deepEqual([state().t2?.state, state().t2?.leftBehind], ["running", true], "seen a moment ago");
  age("t2", 60);
  assert.equal(state().t2?.state, "not-running");
});

test("stopWaiters: only this folder's, only the same process, and it waits until they are gone", { timeout: 60000 }, async () => {
  const stopped = standIn("t3", "/q");
  const reused = standIn("t4", "/q", "another start");
  const elsewhere = standIn("t5", "/r");
  for (const thread of ["t3", "t4"]) age(thread, 60);
  assert.deepEqual(await stopWaiters("a", "/q"), []);
  assert.deepEqual([stopped, reused, elsewhere].map(isAlive), [false, true, true]);
  assert.equal(lockedThreads("a").includes("t3"), false);
  assert.equal(lockedThreads("a").includes("t4"), false);
  assert.equal(readThreadLock("a", "t5")?.pid, elsewhere);
  assert.equal(readListener("a")?.thread, "t1", "another waiter's");
});

test("a process that looks gone but still gives signs of life is reported", { timeout: 60000 }, async () => {
  claimThreadLock("a", "t6", { pid: 999999, startedAt: "x", folder: "/s", pluginVersion: "1" });
  const timer = setInterval(() => signOfLife("a", "t6"), 1000);
  try {
    assert.deepEqual(await stopWaiters("a", "/s"), [{ thread: "t6", pid: 999999 }]);
  } finally {
    clearInterval(timer);
  }
  assert.ok(readThreadLock("a", "t6"));
});
