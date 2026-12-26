---
name: disconnect
description: "Disconnect this folder from its Inbots agent"
---

Remove the Inbots connection from the session's folder.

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

1. Ask the user this, with the session's folder for FOLDER, and wait for the answer:

   > This removes the Inbots connection from **FOLDER**. The agent stays on Inbots. Go on?

2. After a clear yes, run `<main> disconnect` (question: "Disconnect this folder from its Inbots agent?"). It can take 15
   seconds.
3. If it says that the folder is connected through another one, ask again: name that folder, and say that every Codex
   session in it is affected. After a clear yes, run the command it printed.
