// main.mjs create --name <name> --workspace <id>: makes an agent and connects the folder to it.
import { Refusal, runCommand, terminalCommand } from "./command.ts";
import { NO_LISTENER, prepareFolder, printConnected, refuseUnreadable, saveNewKey } from "./connect-folder.ts";
import { readFolderAgent } from "./folder-agent.ts";
import { inbots, readAgent } from "./inbots-cli.ts";

export function main(args: string[]): Promise<number> {
  return runCommand("create", args, ["name!", "workspace!", "description"], async (flags, folder) => {
    const name = flags.name!;
    const now = readFolderAgent(folder);
    refuseUnreadable(now);
    if (now.kind !== "none" && now.folder === folder) {
      throw new Refusal(`${folder} is already connected to Inbots agent ${now.agentId}. To change that, type $inbots:disconnect first. Nothing changed.`);
    }
    // With "=", so a value may start with a dash.
    const request = [`--name=${name}`, `--workspace=${flags.workspace}`, ...(flags.description ? [`--description=${flags.description}`] : [])];
    const { ignored, undo } = await prepareFolder(folder, { doing: "create", name }, terminalCommand("create", ...request, "--folder", folder));

    const answer = await inbots("agent", "create", ...request).catch(() => undefined);
    if (answer !== undefined && !answer.ok && !["outcome_unknown", "no-answer"].includes(answer.reason)) {
      undo();
      throw new Refusal(`${answer.message} This folder didn't change.`);
    }
    const agent = answer?.ok ? readAgent(answer.data) : undefined;
    if (agent === undefined) {
      throw new Refusal(`Creating ${name} stopped halfway. The agent may exist on Inbots. Type $inbots:connect and look for it. If it isn't there, type $inbots:create again.`);
    }
    saveNewKey(folder, agent, (cause) => `${agent.name} was created, but its key couldn't be saved here (${cause}). Type $inbots:connect ${agent.id} to give it a new one.`);

    // Tells a running listener about the agent. The folder works without it.
    const setup = await inbots("agent", "setup", "--agent", agent.id).catch(() => undefined);
    const listens = setup?.ok === true && (setup.data as { webhook?: unknown }).webhook === "on";
    await printConnected({
      folder,
      ignored,
      done: [`Created Inbots agent ${agent.name} (workspace ${agent.workspace}) and connected ${folder} to it.`],
      listenerLine: listens ? undefined : setup?.ok ? NO_LISTENER : `${agent.name} isn't set up on this computer yet, so new mail can't wake Codex. In a terminal run: inbots agent setup --agent ${agent.id}`,
      above: now.kind === "none" ? now.connectedAbove : now.folder,
      again: false,
    });
  });
}
