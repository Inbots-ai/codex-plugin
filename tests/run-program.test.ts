import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { runProgram } from "../scripts/run-program.ts";
import { tempDir } from "./support/folder-layouts.ts";

const base = tempDir();

// Installs a fake `inbots` the way npm does: a script on PATH, or on Windows a .cmd beside node_modules.
function install(name: string, body: string): NodeJS.ProcessEnv {
  const bin = join(base, name);
  const script = process.platform === "win32" ? join(bin, "node_modules", "@inbots", "cli", "dist", "inbots.js") : join(bin, "inbots");
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(script, `#!/usr/bin/env node\n${body}`);
  chmodSync(script, 0o755);
  if (process.platform === "win32") writeFileSync(join(bin, "inbots.cmd"), "@exit /b 99\r\n");
  const { PATH, Path, ...rest } = process.env;
  return { ...rest, [process.platform === "win32" ? "Path" : "PATH"]: [join(base, "absent"), bin, dirname(process.execPath)].join(delimiter) };
}

test("a program that isn't on PATH: missing", async () => {
  const env = { ...install("other", ""), PATH: base, Path: base };
  assert.deepEqual(await runProgram("inbots", [], { env }), { kind: "missing" });
  assert.deepEqual(await runProgram("inbots", [], { env: {} }), { kind: "missing" });
});

test("a folder with the program's name doesn't count", async () => {
  mkdirSync(join(base, "folder", "inbots"), { recursive: true });
  assert.deepEqual(await runProgram("inbots", [], { env: { PATH: join(base, "folder") } }), { kind: "missing" });
});

test("arguments arrive unchanged, and the output and the exit code come back", async () => {
  const env = install("echo", `process.stdout.write(JSON.stringify([process.argv.slice(2), process.cwd(), process.env.EXTRA])); console.error("oops"); process.exitCode = 3;`);
  const args = ["two words", `"quoted" 'single'`, "a&b|c>d", "%PATH% $HOME `x`", "", "é✓"];
  const result = await runProgram("inbots", args, { env: { ...env, EXTRA: "yes" }, cwd: base });
  assert.deepEqual(result, { kind: "exited", code: 3, stdout: JSON.stringify([args, base, "yes"]), stderr: "oops\n" });
});

test("onStdout gets output while the program runs; stopping it keeps what it printed", async () => {
  const env = install("wait", `console.log("event 1"); setInterval(() => {}, 1000);`);
  const stop = new AbortController();
  const chunks: string[] = [];
  const result = await runProgram("inbots", [], {
    env,
    // The time limit stops the program if onStdout never does, so a failure can't hang the run.
    signal: AbortSignal.any([stop.signal, AbortSignal.timeout(10000)]),
    onStdout: (chunk) => {
      chunks.push(chunk);
      stop.abort();
    },
  });
  assert.deepEqual(result, { kind: "stopped", stdout: "event 1\n", stderr: "" });
  assert.deepEqual(chunks, ["event 1\n"]);
});

test("a program that ignores being stopped is ended anyway", { timeout: 20_000 }, async () => {
  const env = install("stuck", `process.on("SIGTERM", () => {}); console.log("started"); setInterval(() => {}, 1000);`);
  const stop = new AbortController();
  const result = await runProgram("inbots", [], { env, signal: stop.signal, onStdout: () => stop.abort() });
  assert.deepEqual(result, { kind: "stopped", stdout: "started\n", stderr: "" });
});

test("already stopped: the program never starts", async () => {
  const env = install("never", `console.log("started");`);
  assert.deepEqual(await runProgram("inbots", [], { env, signal: AbortSignal.abort() }), { kind: "stopped", stdout: "", stderr: "" });
});

test("input: the program gets the text, and its input closes once it has said enough", async () => {
  const env = install("asks", `process.stdin.setEncoding("utf8").on("data", (text) => console.log("got " + text)).on("end", () => console.log("end"));`);
  const signal = AbortSignal.timeout(10_000);
  const result = await runProgram("inbots", [], { env, signal, input: { text: "hello", closeWhen: (stdout) => stdout.includes("got hello") } });
  assert.deepEqual(result, { kind: "exited", code: 0, stdout: "got hello\nend\n", stderr: "" });
  assert.deepEqual(await runProgram("inbots", [], { env, signal }), { kind: "exited", code: 0, stdout: "end\n", stderr: "" });
});
