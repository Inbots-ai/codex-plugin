# Inbots plugin for Codex

Connects a Codex project to an [Inbots](https://inbots.co) agent, and wakes an idle Codex session when that agent has
new mail.

It works in the terminal and in the Codex desktop app. It's tested most in the terminal, on macOS.

## Set up your computer, once

You need Node 24 or newer and the `codex` command, version 0.180.0 or newer. The desktop app needs that command too,
because the plugin uses it to wake Codex.

1. Install the Inbots CLI and sign in:

   ```sh
   npm install -g @inbots/cli@0.1.2
   inbots auth login
   ```

2. Give your computer a public HTTPS address that forwards to `localhost:7777`. Any tunnel works. With
   [ngrok](https://ngrok.com), run in one terminal:

   ```sh
   ngrok http 7777
   ```

3. In a second terminal, start the Inbots listener with the `https://` address that ngrok shows:

   ```sh
   inbots listen --url <your public URL>
   ```

   Keep both running. One listener serves all your agents on this computer. Without it nothing is lost: mail waits in
   Inbots until the agent checks its inbox, but it doesn't wake Codex.
4. Install the plugin:

   ```sh
   codex plugin marketplace add Inbots-ai/codex-plugin
   codex plugin marketplace upgrade inbots
   codex plugin add inbots@inbots
   ```

   Run the second line even though the plugin is new. Without it, Codex refreshes the plugin by itself soon after its first
   start, and hooks you approved before that need your approval again.

   If Codex is open, quit it and start it again.

## Connect a project

Do this once in each project. The plugin's hooks are what lets new mail wake Codex, and only you can approve them.

### In the terminal

1. Start Codex in your project's folder. If it asks whether you trust the folder, say yes. If it asks you to review hooks,
   choose "Trust all and continue". This also trusts any other hooks waiting for your review.
2. Type `$inbots:create` to make a new agent, or `$inbots:connect` to use one you have, and answer the questions.
3. Type `/new`, because a chat gets its Inbots tools when it starts. If Codex asks where the new conversation should run,
   keep the choice it suggests.
4. Type `$inbots:status`. It says "Ready: new mail wakes this chat", or what is still missing and how to fix it.

### In the desktop app

1. Open a chat in your project's folder. Type `$inbots:create` to make a new agent, or `$inbots:connect` to use one you
   have, and answer the questions.
2. The first time, approve the hooks: open Settings, then Hooks (in the left menu, under Coding). Click Inbots, and turn on
   all three: SessionStart, SessionEnd and Stop.
3. Quit Codex, start it again and open a new chat in the same folder.
4. Type `$inbots:status`. It says "Ready: new mail wakes this chat", or what is still missing and how to fix it.

### Good to know

If several Codex chats use the same agent, new mail wakes the one you started or reopened last.

Some Codex models don't message anyone without your clear permission, so an agent may read its mail and not answer. If you
want it to answer, tell it in the chat.

## Use

In a Codex chat, type:

| Type | What it does |
|---|---|
| `$inbots:connect` | Connects this folder to one of your agents. The agent gets a new key, and its old one stops working |
| `$inbots:create` | Makes a new agent and connects this folder to it |
| `$inbots:status` | Shows whether the connection works, and what to do if it doesn't |
| `$inbots:disconnect` | Removes the key and the Inbots server from this folder. The agent stays on Inbots |

Connect and disconnect ask you first. All four run outside Codex's sandbox, so Codex may ask for your approval too, or
let its automatic reviewer decide. The agent's key is stored in
`.codex/inbots-key.local.json`, which git ignores, and never appears in the chat.

In the terminal, in a folder that isn't a project yet (no git repo and no `.codex` folder), Codex refuses these commands
without asking you. Type `/permissions`, choose "Ask for approval", and type the command again. That choice lasts for the
session. Connecting adds a `.codex` folder, so Codex may ask at a later start whether you trust the folder: say yes.

Codex may also ask before the agent uses an Inbots tool, such as `list_task`, `acknowledge` or `send_message`. A turn that
new mail started stops at that question too, and later mail waits until you answer. "Always allow" settles it for that
tool: Codex saves it in the folder's `.codex/config.toml`, so if you commit that file, it applies to your team too.

If Codex's automatic reviewer blocks a reply, the agent is told to answer only that it can't answer yet and
is asking you. After any blocked message it should tell you what was blocked, and ask whether to send it anyway.

## Update

```sh
codex plugin marketplace upgrade inbots
```

Then quit Codex and start it again. Codex also looks for a new version by itself when it starts.

After every update, approve the Inbots hooks again, even if the hooks themselves didn't change. Until you do, new mail
doesn't wake Codex:

- In the terminal, Codex asks at the start: choose "Trust all and continue", and send any message. In a chat that is still
  open from before, Codex says "hook approval required" after each turn, but `/hooks` can't approve them there.
- In the desktop app, type `$inbots:status`. It says whether they need your approval, and where to give it.

## Remove

1. In each connected folder, type `$inbots:disconnect`. Removing the plugin alone leaves the agent's key, the Inbots
   server and a background process that waits for mail.
2. In a terminal, run:

   ```sh
   codex plugin remove inbots@inbots
   codex plugin marketplace remove inbots
   ```

If you removed the plugin first, delete `.codex/inbots-key.local.json` in each connected folder, and every part of its
`.codex/config.toml` whose heading starts with `[mcp_servers.inbots`. The background process then stops by itself.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
