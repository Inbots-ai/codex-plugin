// What the five commands a user starts have in common: flags, the folder, and how a refusal ends.
import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

// An expected end: the text for the user, and exit code 1.
export class Refusal extends Error {}

type Flags = Record<string, string | undefined>;

// Runs a command and returns its exit code. `flags` that end with "!" are required; every command takes --folder.
// `--replace-key` is the only one without a value.
export async function runCommand(name: string, args: string[], flags: string[], run: (flags: Flags, folder: string) => Promise<void>): Promise<number> {
  const names = [...flags.map((flag) => flag.replace("!", "")), "folder"];
  let values: Flags;
  try {
    const options = Object.fromEntries(names.map((flag) => [flag, { type: flag === "replace-key" ? "boolean" : "string" } as const]));
    values = Object.fromEntries(Object.entries(parseArgs({ args, options, allowPositionals: false }).values).map(([flag, value]) => [flag, String(value)]));
    const missing = flags.find((flag) => flag.endsWith("!") && !values[flag.slice(0, -1)]);
    if (missing) throw new Error(`Missing --${missing.slice(0, -1)}.`);
  } catch (error) {
    const shown = names.map((flag) => (flag === "replace-key" ? `--${flag}` : flags.includes(`${flag}!`) ? `--${flag} <${flag}>` : `[--${flag} <${flag}>]`));
    console.error(`${(error as Error).message}\nUsage: main.mjs ${[name, ...shown].join(" ")}`);
    return 2;
  }
  try {
    await run(values, realFolder(values.folder ?? process.cwd()));
    return 0;
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    console.error(error.message);
    return 1;
  }
}

// As Codex and the waiter see it: absolute, without links.
function realFolder(folder: string): string {
  try {
    const path = realpathSync.native(resolve(folder));
    if (statSync(path).isDirectory()) return path;
  } catch {
    // Refused below.
  }
  throw new Refusal(`${folder} isn't a folder. Nothing changed.`);
}

// The same command for the user's own terminal.
export function terminalCommand(...args: string[]): string {
  const main = fileURLToPath(new URL("./main.mjs", import.meta.url));
  return ["node", "--disable-warning=ExperimentalWarning", main, ...args].map(quote).join(" ");
}

function quote(word: string): string {
  if (/^[\w./:@=-]+$/.test(word)) return word;
  return process.platform === "win32" ? `"${word}"` : `'${word.replaceAll("'", "'\\''")}'`;
}

export function cannotWrite(error: unknown, command: string): Refusal {
  const { code, path, message } = error as NodeJS.ErrnoException;
  return new Refusal(`Couldn't write ${path ?? "a file"} (${code ?? message}). Nothing changed. If Codex's sandbox blocked this, approve the command, or run it in a terminal:\n${command}`);
}
