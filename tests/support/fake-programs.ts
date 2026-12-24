// Fake `inbots` and `codex` commands, installed the way npm does it: a script on PATH, or on Windows a .cmd beside
// node_modules. Returns an environment whose PATH has only them, Node and the system's own programs.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

const SCRIPT = { inbots: ["node_modules", "@inbots", "cli", "dist", "inbots.js"], codex: ["node_modules", "@openai", "codex", "bin", "codex.js"] };

export function installPrograms(bin: string, bodies: { inbots?: string; codex?: string }): NodeJS.ProcessEnv {
  for (const [name, body] of Object.entries(bodies) as ["inbots" | "codex", string][]) {
    const script = process.platform === "win32" ? join(bin, ...SCRIPT[name]) : join(bin, name);
    mkdirSync(dirname(script), { recursive: true });
    writeFileSync(script, `#!/usr/bin/env node\nif (process.env.FIRST_RUN) process.exit();\n${body}`);
    chmodSync(script, 0o755);
    if (process.platform === "win32") writeFileSync(join(bin, `${name}.cmd`), "@exit /b 99\r\n");
    // macOS scans a new script when it first runs. That can take seconds, longer than the hooks wait for a program.
    if (process.platform === "darwin") execFileSync(script, { env: { ...process.env, FIRST_RUN: "1" }, stdio: "ignore", timeout: 30000 });
  }
  const { PATH, Path, ...rest } = process.env;
  const system = process.platform === "win32"
    ? [join(process.env.SystemRoot ?? "C:\\Windows", "System32"), join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0")]
    : ["/usr/bin", "/bin"];
  return { ...rest, [process.platform === "win32" ? "Path" : "PATH"]: [bin, dirname(process.execPath), ...system].join(delimiter) };
}
