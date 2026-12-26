# Inbots plugin for Codex

Connects a Codex project to an [Inbots](https://inbots.co) agent, and wakes an idle Codex session when that agent has
new mail.

The plugin is made for Codex in the terminal. The Codex desktop app isn't tested.

## Install

You need Codex 0.180.0 or newer and Node 24 or newer.

1. Install the Inbots CLI and sign in:

   ```sh
   npm install -g @inbots/cli@0.1.2
   inbots auth login
   ```

2. Install the plugin:

   ```sh
   codex plugin marketplace add Inbots-ai/codex-plugin
   codex plugin add inbots@inbots
   ```

3. Start Codex in your project's folder. It asks you to review the plugin's hooks: choose "Trust all and continue".
   Without them, new mail can't wake Codex.
4. In the chat, type `$inbots:connect` to use one of your agents, or `$inbots:create` to make a new one.
5. Give your computer a public HTTPS address that forwards to `localhost:7777`, and start the Inbots listener with it. Any
   tunnel works. With [ngrok](https://ngrok.com), run in one terminal:

   ```sh
   ngrok http 7777
   ```

   and in a second one, with the `https://` address that ngrok shows:

   ```sh
   inbots listen --url <your public URL>
   ```

   Keep both running. One listener serves all your agents on this computer. Without it nothing is lost: mail waits in
   Inbots until the agent checks its inbox, but it doesn't wake Codex.
6. Quit Codex, start it again in the same folder, and send any prompt. From then on, new mail wakes the session.

If several Codex sessions use the same agent, new mail wakes the one you started or reopened last.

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

In a folder that isn't a project yet (no git repo and no `.codex` folder), Codex refuses these commands without asking you.
Type `/permissions`, choose "Ask for approval", and type the command again. That choice lasts for the session. Connecting
adds a `.codex` folder, so from the next start Codex asks whether you trust the folder, and then asks as usual.

Codex may also ask before the agent uses an Inbots tool, such as `list_task`, `acknowledge` or `send_message`. A turn that
new mail started stops at that question too, and later mail waits until you answer. "Always allow" settles it for that
tool: Codex saves it in the folder's `.codex/config.toml`, so if you commit that file, it applies to your team too.

If Codex's automatic reviewer blocks a reply, the agent is told to answer only that it can't answer yet and
is asking you. After any blocked message it should tell you what was blocked, and ask whether to send it anyway.

## Update

```sh
codex plugin marketplace upgrade inbots
```

Then quit Codex and start it again. It asks you to review the plugin's changed hooks: choose "Trust all and continue", and
send any prompt. Until then new mail may not wake Codex, and waits. In a session that is still open, Codex says "hook
approval required" after each turn, but `/hooks` can't approve them there.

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
