---
name: status
description: "Show whether this folder's Inbots connection works: its agent, key, tools, mail listener and waiter. Use it when the user asks about the state of Inbots here, or when Inbots tools or new mail don't arrive."
---

Show the state of this folder's Inbots connection. It changes nothing.

Run each command in a single tool call from the session's folder, outside the sandbox: `sandbox_permissions` is
`"require_escalated"`, and `justification` is the question given with the command. `<main>` stands for
`node --disable-warning=ExperimentalWarning "<plugin>/scripts/main.mjs"`, where `<plugin>` is the folder two levels
above this file's folder. Quote values so that the shell leaves them as they are.

- Show what the command prints as it is.
- Never read, print or open `.codex/inbots-key.local.json`: it holds the agent's key.
- If the approval is refused, don't try again and don't look for another way. Give the user the same command to run in
  a terminal, with `--folder "<the session's folder>"` at the end, and stop.

Run `<main> status` (question: "Check this folder's Inbots connection?").
