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
- To ask the user something, use the `request_user_input_async` tool if you have it, with every open question in one call.
  The answers come one by one, as messages. Keep your turn going until you have them all: when it ends, the open questions
  disappear. If the questions are gone before you have every answer, ask the missing ones in plain text. Never fill in an
  answer yourself. Without that tool, ask one plain question per message and name the possible answers in it. Never build a
  page or a form for it.
- Never read, print or open `.codex/inbots-key.local.json`: it holds the agent's key.
- If Codex refuses without asking the user because `sandbox_approval` is false, or you already know that it would, don't
  try another way. Tell the user: "Codex is set to refuse this without asking you. It does that by default in a folder
  that isn't a project yet. Type `/permissions`, choose "Ask for approval", then type `$inbots:connect` again." Then stop.
- If the approval is refused, don't try again and don't look for another way. Give the user the same command to run in
  a terminal, with `--folder "<the session's folder>"` at the end, and stop.

1. If the user gave an agent id, use it and go to step 2. Otherwise run `<main> agents` (question: "List your Inbots
   workspaces and agents?"). It prints JSON. If the command fails, show its message and stop. If there is no
   agent, suggest `$inbots:create` and stop. Otherwise ask the user: "Which Inbots agent should I connect to this
   folder?" Offer the agents' names, each with its workspace if there are several.
2. Ask the user this, with the agent's name for NAME, and wait for the answer:

   > Connecting gives **NAME** a new key, and its current key stops working at once. If NAME runs anywhere else, it's
   > cut off there until you connect it again. From now on, NAME's new mail is announced on this computer. Go on?

   With the tool, offer "No, change nothing" first, because the first answer is preselected, and then "Yes, give NAME a
   new key". Go on only after a clear yes to this question. An earlier "connect it" isn't one.
3. Run `<main> connect --agent "<agent id>" --replace-key` (question: "Connect this folder to Inbots agent NAME, with a
   new key?").
4. If it says that the agent is already used through another folder, ask the question of step 2 again, now with that
   folder's name. After a clear yes, run the command it printed.
