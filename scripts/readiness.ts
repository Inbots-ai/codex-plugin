// The end of status: does new mail wake this chat, and if not, what is the first thing to do about it?
import type { AgentState } from "./agent-state.ts";
import { hookSteps, stepLines } from "./hook-steps.ts";
import type { HookTrust } from "./hook-trust.ts";
import type { CodexApp } from "./process-info.ts";

const STATUS_STEP = "Type $inbots:status";

export type Facts = {
  agentId: string;
  app: CodexApp;
  cliProblem: string | undefined;
  key: "works" | "rejected" | "unknown";
  tools: "loaded" | "not-loaded" | "no-entry" | "unknown";
  agent: AgentState["kind"];
  listener: "running" | "stopped" | "unknown";
  address: "works" | "dead" | "unknown";
  hooks: HookTrust;
  chatHasTools: boolean;
  // Which chat new mail wakes. "some": one in this folder, but we don't know which chat we are in.
  wakes: "this" | "another" | "some" | "none" | "unknown";
  waitingFails: string | undefined;
  // Status, for the user's own terminal.
  command: string;
};

export function readiness(facts: Facts): string {
  const missing = firstMissing(facts);
  if (missing !== undefined) return `Not ready: ${missing.cause}\n${missing.steps.join("\n")}`;
  const unchecked = firstUnchecked(facts);
  if (unchecked !== undefined) return `Can't tell yet: couldn't check ${unchecked}.\n1. Run this in a terminal: ${facts.command}`;
  if (facts.wakes === "another") return "New mail wakes another chat with this agent. To move it here, start a new chat.";
  return facts.wakes === "this" ? "Ready: new mail wakes this chat." : "New mail wakes a chat in this folder.";
}

// In the order in which a user can fix them.
function firstMissing(facts: Facts): { cause: string; steps: string[] } | undefined {
  const { agentId, app, hooks } = facts;
  if (facts.cliProblem !== undefined) return { cause: facts.cliProblem, steps: stepLines(app, [STATUS_STEP]) };
  if (facts.key === "rejected") return { cause: "the agent's key no longer works here.", steps: stepLines(app, [`Type $inbots:connect ${agentId}`]) };
  if (facts.tools === "no-entry") {
    return { cause: "the Inbots entry in .codex/config.toml is missing or was changed.", steps: stepLines(app, ["Remove what is left of it", `Type $inbots:connect ${agentId}`]) };
  }
  if (facts.tools === "not-loaded") {
    return {
      cause: "Codex doesn't load this folder's Inbots tools.",
      steps: stepLines(app, ["Quit Codex and start it again in this folder", "If Codex asks whether you trust this folder, say yes", STATUS_STEP]),
    };
  }
  if (facts.agent === "not-set-up") {
    return { cause: "the agent isn't set up on this computer.", steps: stepLines(app, [`In a terminal, run: inbots agent setup --agent ${agentId}`, STATUS_STEP]) };
  }
  if (facts.listener === "stopped") {
    return {
      cause: "no Inbots listener runs on this computer.",
      steps: stepLines(app, ["In a terminal, start a tunnel, for example: ngrok http 7777", "In another terminal, run: inbots listen --url <the tunnel's address>", STATUS_STEP]),
    };
  }
  if (facts.address === "dead") {
    return {
      cause: "your public address doesn't reach the Inbots listener.",
      steps: stepLines(app, ["In a terminal, start your tunnel again, for example: ngrok http 7777", "If its address is new, run: inbots listen --url <the new address> --force", STATUS_STEP]),
    };
  }
  if (hooks === "not-approved") return { cause: "new mail can't wake Codex yet, because the Inbots hooks aren't approved.", steps: hookSteps(hooks, app) };
  if (hooks === "changed") return { cause: "new mail may not wake Codex, because the Inbots hooks changed since you approved them.", steps: hookSteps(hooks, app) };
  if (hooks === "off") return { cause: "new mail can't wake Codex, because the Inbots hooks are switched off.", steps: hookSteps(hooks, app) };
  if (!facts.chatHasTools) return { cause: "this chat started before the folder was connected, so it has no Inbots tools.", steps: stepLines(app, ["Type /new", STATUS_STEP], ["Start a new chat in this folder", STATUS_STEP]) };
  if (facts.waitingFails !== undefined) return { cause: `waiting for new mail fails: ${facts.waitingFails}`, steps: stepLines(app, ["Fix that", STATUS_STEP]) };
  if (facts.wakes === "none") return { cause: "no chat is waiting for new mail yet.", steps: stepLines(app, ['Send any message, for example "hi"', STATUS_STEP]) };
  return undefined;
}

function firstUnchecked(facts: Facts): string | undefined {
  if (facts.key === "unknown") return "the agent's key";
  if (facts.tools === "unknown") return "whether Codex loads the Inbots tools";
  if (facts.listener === "unknown") return "the Inbots listener";
  if (facts.address === "unknown") return "your public address";
  if (facts.hooks === "unknown") return "whether the Inbots hooks are approved";
  if (facts.wakes === "unknown") return "which chat new mail wakes";
  return undefined;
}
