// The numbered steps for the user, in the words of the Codex app they are in.
import type { HookTrust } from "./hook-trust.ts";
import type { CodexApp } from "./process-info.ts";

type App = "terminal" | "desktop";

// How the user approves the plugin's hooks. Only the user can do this. The waiter starts at the next message after it.
export function hookSteps(trust: Exclude<HookTrust, "approved" | "unknown">, app: App): string[] {
  if (app === "desktop") return ["Open Settings, then Hooks (in the left menu, under Coding)", "Click Inbots, and turn on all three: SessionStart, SessionEnd and Stop"];
  if (trust === "off") {
    return [
      "Type /hooks",
      "Go to SessionStart with the arrow keys and press Enter",
      'Select the hook with the source "Plugin - inbots@inbots", press Space so that it shows [x], then press Esc',
      "Do the same for SessionEnd and Stop, then press Esc",
    ];
  }
  // /hooks can't approve these in a chat that was open during the change.
  if (trust === "changed") return ["Quit Codex and start it again in this folder", 'Choose "Trust all and continue"'];
  return ["Type /hooks", "Press t to trust them. This also trusts any other hooks waiting for your review.", "Press Esc to close the list"];
}

// Both lists, each with its app's name, when they differ and we can't tell which app the user is in.
export function numberedSteps(app: CodexApp, steps: (app: App) => string[]): string {
  const [terminal, desktop] = (["terminal", "desktop"] as const).map((each) => steps(each).map((step, index) => `${index + 1}. ${step}`).join("\n")) as [string, string];
  if (app === "desktop") return desktop;
  if (app === "terminal" || terminal === desktop) return terminal;
  return `In the terminal:\n${terminal}\nIn the desktop app:\n${desktop}`;
}
