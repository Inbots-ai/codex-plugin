// main.mjs agents: the user's workspaces with their agents, as JSON. Names and ids only.
import { Refusal, runCommand } from "./command.ts";
import { cliProblem, cliVersion, inbots } from "./inbots-cli.ts";

type Row = { id: string; name?: string; username?: string };

export function main(args: string[]): Promise<number> {
  return runCommand("agents", args, [], async () => {
    const problem = cliProblem(await cliVersion());
    if (problem !== undefined) throw new Refusal(problem);
    const workspaces = (await ask("workspace", "list")) as Row[];
    const lists = await Promise.all(workspaces.map(({ id }) => ask("agent", "list", "--workspace", id)));
    const rows = workspaces.map(({ id, name }, index) => ({
      workspace: { id, name },
      agents: (lists[index] as { agents: Row[] }).agents.map((agent) => ({ id: agent.id, name: agent.username })),
    }));
    console.log(JSON.stringify(rows, null, 2));
  });
}

async function ask(...args: string[]): Promise<unknown> {
  const answer = await inbots(...args);
  if (!answer.ok) throw new Refusal(answer.message);
  return answer.data;
}
