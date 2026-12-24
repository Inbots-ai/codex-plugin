// main.mjs connect --agent <id> --replace-key: gives the folder's sessions an existing agent, with a new key. The key
// goes from the CLI straight into the key file and is never printed.
import { Refusal, runCommand, terminalCommand } from "./command.ts";
import { NO_LISTENER, prepareFolder, printConnected, refuseUnreadable, saveNewKey } from "./connect-folder.ts";
import { readFolderAgent } from "./folder-agent.ts";
import { inbots, readAgent, type CliAnswer } from "./inbots-cli.ts";

export function main(args: string[]): Promise<number> {
  return runCommand("connect", args, ["agent!", "replace-key"], async (flags, folder) => {
    const agentId = flags.agent!;
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(agentId)) throw new Refusal("That isn't an agent id. Nothing changed.");
    const now = readFolderAgent(folder);
    refuseUnreadable(now);
    const connected = now.kind === "none" ? undefined : now;
    if (connected !== undefined && connected.folder !== folder && connected.agentId === agentId) {
      throw new Refusal(
        `This folder already uses Inbots agent ${agentId} through ${connected.folder}. Nothing changed.\n` +
          `To give it a new key there, run:\n${terminalCommand("connect", "--agent", agentId, "--replace-key", "--folder", connected.folder)}`,
      );
    }
    if (connected?.folder === folder && connected.agentId !== agentId) {
      throw new Refusal(`${folder} is already connected to Inbots agent ${connected.agentId}. To change that, type $inbots:disconnect first. Nothing changed.`);
    }
    const command = terminalCommand("connect", "--agent", agentId, "--replace-key", "--folder", folder);
    if (flags["replace-key"] === undefined) {
      throw new Refusal(
        `Connecting gives agent ${agentId} a new key, and its current key stops working at once. If the agent runs anywhere else, it's cut off there until you connect it again. ` +
          `From now on, its new mail is announced on this computer. Nothing changed yet. To go on, run:\n${command}`,
      );
    }

    const { ignored, undo } = await prepareFolder(folder, { doing: "connect", agentId }, command);
    const answer = await inbots("agent", "setup", "--agent", agentId, "--new-key").catch(() => undefined);
    if (answer !== undefined && !answer.ok && !["key_outcome_unknown", "no-answer"].includes(answer.reason)) {
      undo();
      throw new Refusal(`${answer.message}${agentNote(answer)} This folder didn't change.`);
    }
    const agent = answer?.ok ? readAgent(answer.data) : undefined;
    if (agent?.id !== agentId) {
      throw new Refusal(`Inbots may have made a new key for agent ${agentId}, but it didn't arrive. The agent's old key may have stopped working. Type $inbots:connect ${agentId} to try again.`);
    }
    saveNewKey(folder, agent, (cause) => `${agent.name} has a new key, but it couldn't be saved here (${cause}). Its old key no longer works. Type $inbots:connect ${agentId} to try again.`);

    const above = connected?.folder === folder ? undefined : (connected?.folder ?? (now.kind === "none" ? now.connectedAbove : undefined));
    await printConnected({
      folder,
      ignored,
      done: [`Connected ${folder} to Inbots agent ${agent.name} (workspace ${agent.workspace}).`, `${agent.name} has a new key. Its old key no longer works.`],
      listenerLine: agent.listens ? undefined : NO_LISTENER,
      above,
      again: connected?.folder === folder,
    });
  });
}

// `agent setup` sets the agent up on this computer before it asks for the key. The CLI's messages say how far it got,
// except these.
function agentNote({ reason }: Extract<CliAnswer, { ok: false }>): string {
  if (reason === "not_saved:secret") return " Its key is unchanged.";
  if (reason === "sign_in_invalid" || reason === "malformed") return " The agent may already be set up on this computer. Its key is unchanged.";
  return "";
}
