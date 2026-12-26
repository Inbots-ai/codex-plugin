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
- To ask the user something, use the `request_user_input_async` tool if you have it, with every open question in one call.
  The answers come one by one, as messages. Keep your turn going until you have them all: when it ends, the open questions
  disappear. If the questions are gone before you have every answer, ask the missing ones in plain text. Never fill in an
  answer yourself. Without that tool, ask one plain question per message and name the possible answers in it. Never build a
  page or a form for it.
- Never read, print or open `.codex/inbots-key.local.json`: it holds the agent's key.
- If Codex refuses without asking the user because `sandbox_approval` is false, or you already know that it would, don't
  try another way. Tell the user: "Codex is set to refuse this without asking you. It does that by default in a folder
  that isn't a project yet. Type `/permissions`, choose "Ask for approval", then type `$inbots:create` again." Then stop.
- If the approval is refused, don't try again and don't look for another way. Give the user the same command to run in
  a terminal, with `--folder "<the session's folder>"` at the end, and stop.

1. Run `<main> agents` (question: "List your Inbots workspaces and agents?"). It prints JSON. If it fails, show its
   message and stop.
2. Ask the user what they haven't told you yet:
   - "In which workspace should I make the new Inbots agent for this folder?" Offer the workspaces' names. With one
     workspace, use it and don't ask.
   - "What should the new Inbots agent be called?" Offer the folder's name.
   - "What does this agent do? One line for your other agents, or skip it." Offer "Skip".
3. Run `<main> create --name "<name>" --workspace "<workspace id>"`, with `--description "<text>"` if they gave one
   (question: "Create Inbots agent NAME and connect this folder?").
