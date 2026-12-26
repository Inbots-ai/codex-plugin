// Facts about other processes. A process id alone isn't enough to recognise one: after a crash or a restart another
// program can get the same id. The id with its start time is, so every reading of a start time must give the same
// text, whoever reads it.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export type ProcessId = { pid: number; startedAt: string };
export type ProcessInfo = ProcessId & {
  ppid: number;
  name: string;
  // The command line after the program. ps doesn't show where one argument ends, so on macOS and Windows an
  // argument with spaces counts as several words.
  words: string[];
};
// "cant-read": it may well be running. Codex's sandbox blocks these readings, for example.
export type Reading = ProcessInfo | "gone" | "cant-read";
export type ReadProcess = (pid: number, timeoutMs?: number) => Reading;

export function sameProcess(id: ProcessId, read: ReadProcess = readProcess): "same" | "other" | "gone" | "cant-read" {
  const now = read(id.pid);
  if (typeof now === "string") return now;
  return now.startedAt === id.startedAt ? "same" : "other";
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "cmd", "powershell", "pwsh"]);
const MAX_HOPS = 4;

// The Codex process that ran this hook: the first one above it that isn't a shell. Codex runs hooks through the user's
// own shell, so that one counts too, whatever it is. Undefined when it can't be read in time.
export function findCodex(ppid: number, timeoutMs: number, read: ReadProcess = readProcess, shell = process.env.SHELL ?? ""): ProcessInfo | undefined {
  const deadline = Date.now() + timeoutMs;
  let pid = ppid;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const left = deadline - Date.now();
    if (left <= 0) return undefined;
    const info = read(pid, left);
    if (typeof info === "string") return undefined;
    if (!isShell(info.name) && programName(info.name) !== programName(shell)) return info;
    pid = info.ppid;
  }
  return undefined;
}

export type CodexApp = "terminal" | "desktop" | "none" | "unknown";

// Which Codex app the user is in, by the Codex process above us. "none": a plain terminal. "unknown": an editor's Codex,
// what we can't read, and every Codex on Windows, where we don't see the program's folder.
export function findCodexApp(read: ReadProcess = readProcess): CodexApp {
  const codex = findCodex(process.ppid, 3000, read);
  if (codex === undefined) return "unknown";
  if (codex.name.includes("/ChatGPT.app/")) return "desktop";
  // Codex gives the commands it runs its chat's id, also those that another program starts for it.
  if (programName(codex.name) !== "codex") return process.env.CODEX_THREAD_ID === undefined ? "none" : "unknown";
  if (process.platform === "win32") return "unknown";
  // The terminal runs its chats itself or in its background server.
  return !codex.words.includes("app-server") || codex.words.includes("--managed-daemon") ? "terminal" : "unknown";
}

export function isShell(name: string): boolean {
  return SHELLS.has(programName(name));
}

// "/bin/zsh", "-zsh" (a login shell), "cmd.exe" → zsh, zsh, cmd
function programName(name: string): string {
  return name.trim().split(/[\\/]/).pop()!.replace(/^-/, "").replace(/\.exe$/i, "").toLowerCase();
}

export const readProcess: ReadProcess = (pid, timeoutMs = 5000) => {
  if (process.platform === "linux") return readLinux(pid);
  return process.platform === "win32" ? readWindows(pid, timeoutMs) : readPs(pid, timeoutMs);
};

function readPs(pid: number, timeoutMs: number): Reading {
  const deadline = Date.now() + timeoutMs; // for both calls
  const ps = (...columns: string[]) =>
    execFileSync("ps", ["-ww", ...columns.flatMap((column) => ["-o", `${column}=`]), "-p", String(pid)], {
      encoding: "utf8",
      timeout: Math.max(1, deadline - Date.now()), // 0 would be no limit
      stdio: ["ignore", "pipe", "ignore"],
      // The start time is printed in the caller's time zone and language.
      env: { ...process.env, TZ: "UTC", LC_ALL: "C" },
    });
  try {
    return parsePs(pid, ps("ppid", "lstart", "comm"), ps("command"));
  } catch (error) {
    // ps exits 1 without output when there is no such process. Anything else (blocked, too slow) says nothing about it.
    const { status, stdout } = error as { status?: number | null; stdout?: string };
    return status === 1 && stdout === "" ? "gone" : "cant-read";
  }
}

export function parsePs(pid: number, line: string, command: string): Reading {
  const match = /^\s*(\d+)\s+(\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4})\s+(.+?)\s*$/.exec(line);
  if (match === null) return "cant-read";
  return { pid, ppid: Number(match[1]), startedAt: match[2]!, name: match[3]!, words: toWords(command).slice(1) };
}

// Ticks since boot, and which boot: unlike a date, neither changes when the clock is set.
function readLinux(pid: number): Reading {
  let boot;
  try {
    boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  } catch {
    return "cant-read";
  }
  try {
    return parseProc(pid, boot, readFileSync(`/proc/${pid}/stat`, "utf8"), readFileSync(`/proc/${pid}/cmdline`, "utf8"));
  } catch (error) {
    return ["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "") ? "gone" : "cant-read";
  }
}

export function parseProc(pid: number, boot: string, stat: string, cmdline: string): Reading {
  // "123 (name) S 1 …": the name can hold spaces and brackets, so count the fields from its last bracket.
  const match = /^\d+ \((.*)\) (.*)$/s.exec(stat.trim());
  const fields = match?.[2]?.split(" ") ?? [];
  if (match === null || fields[19] === undefined) return "cant-read";
  if (fields[0] === "Z") return "gone"; // it has ended, and its parent hasn't noticed
  return { pid, ppid: Number(fields[1]), startedAt: `${boot} ${fields[19]}`, name: match[1]!, words: cmdline.split("\0").slice(1, -1) };
}

// ponytail: one PowerShell start (0.5-1 s) per reading. Replace it if Windows becomes supported and this shows.
function readWindows(pid: number, timeoutMs: number): Reading {
  const script =
    `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction Stop; if ($p) { ` +
    `@{ ppid = $p.ParentProcessId; start = [string]$p.CreationDate.ToUniversalTime().Ticks; name = $p.Name; command = [string]$p.CommandLine } | ConvertTo-Json -Compress } else { 'gone' }`;
  try {
    const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    return parseWindows(pid, out);
  } catch {
    return "cant-read";
  }
}

export function parseWindows(pid: number, out: string): Reading {
  if (out.trim() === "gone") return "gone";
  try {
    const { ppid, start, name, command } = JSON.parse(out) as { ppid: number; start: string; name: string; command: string };
    return { pid, ppid, startedAt: start, name, words: toWords(command.replace(/^"[^"]*"/, "program").replaceAll('"', "")).slice(1) };
  } catch {
    return "cant-read";
  }
}

function toWords(command: string): string[] {
  return command.trim().split(/\s+/);
}
