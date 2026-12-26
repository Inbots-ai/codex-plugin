---
name: connect
description: "Connect this folder to one of your Inbots agents"
---

Connect the session's folder to an existing Inbots agent.

Run each command in a single tool call from the session's folder, outside the sandbox: `sandbox_permissions` is
`"require_escalated"`, and `justification` is the question given with the command. `<main>` stands for
`node "<plugin>/scripts/main.mjs"`, where `<plugin>` is the folder two levels above this file's
folder. Quote values so that the shell leaves them as they are.

- Show what the command prints as it is.
- Never read, print or open `.codex/inbots-key.local.json`: it holds the agent's key.
- Codex can refuse a command without asking the user, because `sandbox_approval` is false. That's its default in a folder
  that isn't a project yet. Then don't look for another way, and give no command for a terminal. Tell the user that Codex
  refused without asking them, and to type `/permissions`, choose "Ask for approval", then type this skill's name again.
  Stop. Do the same without trying if your instructions already say that `sandbox_approval` is rejected automatically.
- If the approval is refused, don't try again and don't look for another way. Give the user the same command to run in
  a terminal, with `--folder "<the session's folder>"` at the end, and stop.

1. If the user gave an agent id, use it and go to step 2. Otherwise run `<main> agents` (question: "List your Inbots
   workspaces and agents?"). It prints JSON. Ask the user which agent to connect. If there is none, suggest
   `$inbots:create` and stop. If the command fails, show its message and stop.
2. Ask the user this, with the agent's name for NAME, and wait for the answer:

   > Connecting gives **NAME** a new key, and its current key stops working at once. If NAME runs anywhere else, it's
   > cut off there until you connect it again. From now on, NAME's new mail is announced on this computer. Go on?

   Go on only after a clear yes to this question. An earlier "connect it" isn't one.
3. Run `<main> connect --agent "<agent id>" --replace-key` (question: "Connect this folder to Inbots agent NAME, with a
   new key?").
4. If it says that the agent is already used through another folder, ask the question of step 2 again, now with that
   folder's name. After a clear yes, run the command it printed.
