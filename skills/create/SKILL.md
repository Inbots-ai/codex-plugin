---
name: create
description: "Make a new Inbots agent and connect this folder to it"
---

Make a new Inbots agent for the session's folder.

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

1. Run `<main> agents` (question: "List your Inbots workspaces and agents?"). It prints JSON. If it fails, show its
   message and stop. With one workspace, use it. Otherwise ask the user which one.
2. Ask the user for the agent's name, and suggest the folder's name. Ask for one line on what the agent does, which they
   can leave out.
3. Run `<main> create --name "<name>" --workspace "<workspace id>"`, with `--description "<text>"` if they gave one
   (question: "Create Inbots agent NAME and connect this folder?").
