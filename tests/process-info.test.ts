import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findCodex, findCodexApp, isShell, parseProc, parsePs, parseWindows, readProcess, sameProcess, type ProcessInfo, type Reading } from "../scripts/process-info.ts";
import { tempDir } from "./support/folder-layouts.ts";

const MODULE = new URL("../scripts/process-info.ts", import.meta.url).href;

test("this process, and a program that has ended", { timeout: 60000 }, async () => {
  const me = readProcess(process.pid, 30000);
  assert.ok(typeof me === "object", String(me));
  assert.equal(me.ppid, process.ppid);
  assert.ok(me.words.some((word) => word.includes("process-info.test.ts")), me.words.join(" "));
  assert.equal(sameProcess(me), "same");
  assert.equal(sameProcess({ pid: process.pid, startedAt: "another time" }), "other");

  const child = spawn(process.execPath, ["-e", ""], { timeout: 20000 });
  await once(child, "close");
  assert.equal(sameProcess({ pid: child.pid!, startedAt: "x" }), "gone");
});

test("the start time doesn't depend on the reader's time zone or language", { timeout: 60000 }, () => {
  const me = readProcess(process.pid, 30000) as ProcessInfo;
  for (const env of [{ TZ: "Asia/Tokyo" }, { TZ: "UTC", LC_ALL: "de_DE.UTF-8", LANG: "de_DE.UTF-8" }, { TZ: "America/New_York", LC_ALL: "fr_FR.UTF-8" }]) {
    const script = `import(${JSON.stringify(MODULE)}).then((m) => process.stdout.write(m.readProcess(${process.pid}, 15000).startedAt))`;
    assert.equal(execFileSync(process.execPath, ["-e", script], { env: { ...process.env, ...env }, encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "ignore"] }), me.startedAt);
  }
});

test("ps that can't be run says nothing about the process", { skip: process.platform !== "darwin" && "ps is only used on macOS" }, () => {
  const script = `import(${JSON.stringify(MODULE)}).then((m) => process.stdout.write(String(m.readProcess(${process.pid}))))`;
  const out = execFileSync(process.execPath, ["-e", script], { env: { PATH: fileURLToPath(new URL(".", import.meta.url)) }, encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "ignore"] });
  assert.equal(out, "cant-read");
});

test("a slow ps: the time limit is for the whole reading", { skip: process.platform !== "darwin" && "ps is only used on macOS" }, () => {
  const bin = tempDir();
  writeFileSync(join(bin, "ps"), '#!/bin/sh\nsleep 1\nexec /bin/ps "$@"\n');
  chmodSync(join(bin, "ps"), 0o755);
  const script = `import(${JSON.stringify(MODULE)}).then((m) => process.stdout.write(String(m.readProcess(${process.pid}, 1500))))`;
  assert.equal(execFileSync(process.execPath, ["-e", script], { env: { PATH: `${bin}:/usr/bin:/bin` }, encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "ignore"] }), "cant-read");
});

test("macOS: ps output", () => {
  assert.deepEqual(parsePs(7, "    1 Thu Dec  3 06:45:57 2026     /Applications/My Codex/codex\n", "codex exec say hi\n"), {
    pid: 7, ppid: 1, startedAt: "Thu Dec  3 06:45:57 2026", name: "/Applications/My Codex/codex", words: ["exec", "say", "hi"],
  });
  assert.equal(parsePs(7, "something else", ""), "cant-read");
});

test("Linux: /proc", () => {
  const stat = (state: string) => `7 (a) b (c) ${state} 3 7 7 0 -1 4194560 1 0 0 0 1 2 0 0 20 0 1 0 98765 1000 200`;
  assert.deepEqual(parseProc(7, "boot", stat("S"), "codex\0exec\0two words\0"), { pid: 7, ppid: 3, startedAt: "boot 98765", name: "a) b (c", words: ["exec", "two words"] });
  assert.equal(parseProc(7, "boot", stat("Z"), ""), "gone");
  assert.equal(parseProc(7, "boot", "7 (x) S 1", ""), "cant-read");
});

test("Windows: PowerShell's answer", () => {
  const out = JSON.stringify({ ppid: 3, start: "639000000000000000", name: "codex.exe", command: `"C:\\Program Files\\codex.exe" exec "say hi"` });
  assert.deepEqual(parseWindows(7, out), { pid: 7, ppid: 3, startedAt: "639000000000000000", name: "codex.exe", words: ["exec", "say", "hi"] });
  assert.equal(parseWindows(7, "gone\r\n"), "gone");
  assert.equal(parseWindows(7, ""), "cant-read");
});

test("findCodex: the first process above the hook that isn't a shell, within the time limit", () => {
  const processes: Record<number, Reading> = {
    9: { pid: 9, ppid: 8, startedAt: "c", name: "-zsh", words: [] },
    8: { pid: 8, ppid: 7, startedAt: "b", name: "cmd.exe", words: [] },
    7: { pid: 7, ppid: 1, startedAt: "a", name: "/x/codex", words: ["app-server"] },
    5: { pid: 5, ppid: 4, startedAt: "d", name: "sh", words: [] },
    4: "cant-read",
  };
  const read = (pid: number) => processes[pid] ?? "gone";
  assert.equal(findCodex(9, 1000, read)?.pid, 7);
  assert.equal(findCodex(5, 1000, read), undefined);
  assert.equal(findCodex(9, 0, read), undefined);
  processes[9] = { pid: 9, ppid: 7, startedAt: "c", name: "nu", words: [] };
  assert.equal(findCodex(9, 1000, read, "/opt/bin/nu")?.pid, 7, "the user's own shell");
});

test("shells", () => {
  for (const name of ["/bin/zsh", "-bash", "cmd.exe", "C:\\Windows\\PowerShell.exe"]) assert.equal(isShell(name), true, name);
  for (const name of ["codex", "node", "/x/shell/codex"]) assert.equal(isShell(name), false, name);
});

test("which Codex app the user is in", { skip: process.platform === "win32" }, () => {
  const app = (name: string, ...words: string[]) => findCodexApp(() => ({ pid: 1, ppid: 0, startedAt: "x", name, words }));
  assert.equal(app("/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex", "app-server"), "desktop");
  assert.equal(app("/opt/homebrew/bin/codex"), "terminal");
  assert.equal(app("codex", "app-server", "--managed-daemon"), "terminal");
  assert.equal(app("codex", "app-server"), "unknown", "an editor");
  delete process.env.CODEX_THREAD_ID;
  assert.equal(app("login"), "none");
  process.env.CODEX_THREAD_ID = "t1";
  assert.equal(app("login"), "unknown");
  delete process.env.CODEX_THREAD_ID;
  assert.equal(findCodexApp(() => "cant-read"), "unknown");
});
