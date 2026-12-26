// Runs the user's own `inbots` or `codex` from PATH. The output can hold a new agent key, so it only goes to the
// caller; nothing is printed or logged here.
import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

// The script behind npm's .cmd wrapper on Windows. Node can start a .cmd only through a shell, which would
// interpret the arguments, so we start the script itself.
const NPM_SCRIPT = {
  inbots: join("node_modules", "@inbots", "cli", "dist", "inbots.js"),
  codex: join("node_modules", "@openai", "codex", "bin", "codex.js"),
};

export type ProgramName = keyof typeof NPM_SCRIPT;

export type ProgramResult =
  | { kind: "missing" }
  | { kind: "stopped"; stdout: string; stderr: string }
  // A child killed by someone else's signal has no code: it counts as 1.
  | { kind: "exited"; code: number; stdout: string; stderr: string };

const FORCE_MS = 3000;

export type RunOptions = {
  cwd?: string;
  // The whole environment, not additions. Keys go here, never in args.
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  onStdout?: (chunk: string) => void;
  // For a program that ends when its input does. `closeWhen` gets everything printed so far. Without this, no input.
  input?: { text: string; closeWhen: (stdout: string) => boolean };
};

export function runProgram(name: ProgramName, args: string[], options: RunOptions = {}): Promise<ProgramResult> {
  const { cwd, env = process.env, signal, onStdout, input } = options;
  const command = findProgram(name, env);
  if (command === undefined) return Promise.resolve({ kind: "missing" });
  if (signal?.aborted) return Promise.resolve({ kind: "stopped", stdout: "", stderr: "" });

  return new Promise((resolve, reject) => {
    const [file, ...first] = command;
    const child = spawn(file, [...first, ...args], { cwd, env, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], shell: false, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdin?.on("error", () => {}); // it ended without reading everything, which its exit code tells
    if (input !== undefined) child.stdin!.write(input.text);
    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      onStdout?.(chunk);
      if (input?.closeWhen(stdout)) child.stdin!.end();
    });
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    let force: NodeJS.Timeout | undefined;
    const stop = () => {
      child.kill();
      force = setTimeout(() => child.kill("SIGKILL"), FORCE_MS); // one that's stuck never handles the first signal
    };
    signal?.addEventListener("abort", stop, { once: true });
    child.on("error", (error) => {
      signal?.removeEventListener("abort", stop);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(force);
      signal?.removeEventListener("abort", stop);
      resolve(signal?.aborted ? { kind: "stopped", stdout, stderr } : { kind: "exited", code: code ?? 1, stdout, stderr });
    });
  });
}

// ponytail: on Windows this knows .exe files and npm's layout. Another package manager's wrapper counts as missing.
function findProgram(name: ProgramName, env: NodeJS.ProcessEnv): [string, ...string[]] | undefined {
  // Windows writes it Path, and a copied environment is case-sensitive.
  const path = Object.entries(env).find(([key]) => key === "PATH" || (process.platform === "win32" && key.toUpperCase() === "PATH"))?.[1] ?? "";
  for (const dir of path.split(delimiter)) {
    if (dir === "") continue;
    if (process.platform !== "win32") {
      if (isProgram(join(dir, name))) return [join(dir, name)];
      continue;
    }
    if (isProgram(join(dir, `${name}.exe`))) return [join(dir, `${name}.exe`)];
    if (isProgram(join(dir, `${name}.cmd`)) && isProgram(join(dir, NPM_SCRIPT[name]))) return [process.execPath, join(dir, NPM_SCRIPT[name])];
  }
  return undefined;
}

function isProgram(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
