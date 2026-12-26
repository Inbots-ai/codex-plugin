// The end of status: does new mail wake this chat, and if not, what is the first thing to do about it?
import type { AgentState } from "./agent-state.ts";
import { hookSteps, numberedSteps } from "./hook-steps.ts";
import type { HookTrust } from "./hook-trust.ts";
import type { CodexApp } from "./process-info.ts";

export type Facts = {
  agentId: string;
  app: CodexApp;
  cliProblem: string | undefined;
  key: "works" | "rejected" | "unknown";
  tools: "loaded" | "not-loaded" | "no-entry" | "unknown";
  agent: AgentState["kind"];
  listener: "running" | "stopped" | "unknown";
  address: "works" | "dead" | "unknown";
  // The listener's own, for the user's next steps.
  listensOn: { url: string; port: number } | undefined;
  hooks: HookTrust;
  chatHasTools: boolean;
  // The chat we are in, and the one that new mail wakes.
  thread: string | undefined;
  wakes: { thread: string } | "none" | "unknown";
  waitingFails: string | undefined;
  // Status, for the user's own terminal.
  command: string;
};

type Missing = { cause: string; steps: string[] | ((app: "terminal" | "desktop") => string[]) };

const STATUS_STEP = "Type $inbots:status";
const SEND_STEP = 'Send any message, for example "hi"';

export function readiness(facts: Facts): string {
  const missing = firstMissing(facts);
  if (missing !== undefined) {
    const { cause, steps } = missing;
    return `Not ready: ${cause}\n${numberedSteps(facts.app, typeof steps === "function" ? steps : () => steps)}`;
  }
  const { app, command, thread, wakes } = facts;
  const unchecked = firstUnchecked(facts);
  if (unchecked !== undefined || typeof wakes === "string") {
    return `Can't tell yet: couldn't check ${unchecked ?? "which chat new mail wakes"}.\n1. Run this ${app === "none" ? "again" : "in a terminal"}: ${command}`;
  }
  if (thread === undefined) return `New mail wakes the chat ${wakes.thread}.`;
  return wakes.thread === thread ? "Ready: new mail wakes this chat." : "New mail wakes another chat with this agent. To move it here, start a new chat.";
}

// In the order in which a user can fix them.
function firstMissing(facts: Facts): Missing | undefined {
  const { agentId, cliProblem, hooks, listensOn, waitingFails } = facts;
  if (cliProblem !== undefined) return { cause: cliProblem, steps: [STATUS_STEP] };
  if (facts.key === "rejected") return { cause: "the agent's key no longer works here.", steps: [`Type $inbots:connect ${agentId}`] };
  if (facts.tools === "no-entry") {
    return { cause: "the Inbots entry in .codex/config.toml is missing or was changed.", steps: ["Remove what is left of it", `Type $inbots:connect ${agentId}`] };
  }
  if (facts.tools === "not-loaded") {
    return { cause: "Codex doesn't load this folder's Inbots tools.", steps: ["Quit Codex and start it again in this folder", "If Codex asks whether you trust this folder, say yes", STATUS_STEP] };
  }
  if (facts.agent === "not-set-up") {
    return { cause: "the agent isn't set up on this computer.", steps: [`In a terminal, run: inbots agent setup --agent ${agentId}`, STATUS_STEP] };
  }
  if (facts.listener === "stopped") {
    return {
      cause: "no Inbots listener runs on this computer.",
      steps: ["In a terminal, start a tunnel, for example: ngrok http 7777", "In another terminal, run: inbots listen --url <the tunnel's address>", STATUS_STEP],
    };
  }
  if (facts.address === "dead" && listensOn !== undefined) {
    const { port, url } = listensOn;
    return {
      cause: "your public address doesn't reach the Inbots listener.",
      steps: [
        `In a terminal, start your tunnel again, for example: ngrok http ${port}`,
        `If it shows another address than ${url}, run: inbots listen --url <the new address> --force${port === 7777 ? "" : ` --port ${port}`}`,
        STATUS_STEP,
      ],
    };
  }
  if (hooks !== "approved" && hooks !== "unknown") {
    return {
      cause: {
        "not-approved": "new mail can't wake Codex yet, because the Inbots hooks aren't approved.",
        changed: "new mail may not wake Codex, because the Inbots hooks changed since you approved them.",
        off: "new mail can't wake Codex, because the Inbots hooks are switched off.",
      }[hooks],
      steps: (app) => [...hookSteps(hooks, app), app === "desktop" ? 'Come back to this chat and send any message, for example "hi"' : SEND_STEP],
    };
  }
  if (!facts.chatHasTools) {
    return {
      cause: "this chat started before the folder was connected, so it has no Inbots tools.",
      steps: (app) => [app === "desktop" ? "Start a new chat in this folder" : "Type /new", STATUS_STEP],
    };
  }
  if (waitingFails !== undefined) return { cause: `waiting for new mail fails: ${waitingFails}`, steps: ["Fix that", STATUS_STEP] };
  if (facts.wakes === "none") return { cause: "no chat is waiting for new mail yet.", steps: [`In Codex, in this folder: ${SEND_STEP.replace("Send", "send")}`, STATUS_STEP] };
  return undefined;
}

function firstUnchecked(facts: Facts): string | undefined {
  if (facts.key === "unknown") return "the agent's key";
  if (facts.tools === "unknown") return "whether Codex loads the Inbots tools";
  if (facts.listener === "unknown") return "the Inbots listener";
  if (facts.address === "unknown") return "your public address";
  if (facts.hooks === "unknown") return "whether the Inbots hooks are approved";
  return undefined;
}
