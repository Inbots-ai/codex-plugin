// The numbered steps for the user, in the words of the Codex app they are in. When we can't tell which, they get both.
import type { HookTrust } from "./hook-trust.ts";
import type { CodexApp } from "./process-info.ts";

// How the user approves the plugin's hooks, until new mail can wake the chat. Only the user can do this.
export function hookSteps(trust: Exclude<HookTrust, "approved" | "unknown">, app: CodexApp): string[] {
  const terminal = {
    "not-approved": ["Type /hooks", "Press t to trust them"],
    // /hooks can't approve these in a chat that was open during the change.
    changed: ["Quit Codex and start it again in this folder", 'Choose "Trust all and continue"'],
    off: ["Type /hooks", "Switch the Inbots hooks on"],
  }[trust];
  const desktop = ["Open Settings, then Plugins, then Inbots", `Under Hooks, ${trust === "off" ? "switch the Inbots hooks on" : "trust the Inbots hooks"}`];
  return stepLines(app, [...terminal, 'Send any message, for example "hi"'], [...desktop, 'Come back to this chat and send any message, for example "hi"']);
}

export function stepLines(app: CodexApp, terminal: string[], desktop = terminal): string[] {
  const numbered = (steps: string[]) => steps.map((step, index) => `${index + 1}. ${step}`);
  if (app === "desktop") return numbered(desktop);
  if (app === "terminal" || desktop === terminal) return numbered(terminal);
  return ["In the terminal:", ...numbered(terminal), "In the desktop app:", ...numbered(desktop)];
}
