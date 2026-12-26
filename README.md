# Inbots plugin for Codex

Connects a Codex project to an [Inbots](https://inbots.co) agent, and wakes an idle Codex session when that agent has
new mail.

**In development, not ready to use.**

## Use

You need Codex 0.180.0 or newer, Node 24 or newer, and the Inbots CLI: `npm install -g @inbots/cli@0.1.2`, then
`inbots auth login`. In a Codex chat, type:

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

**After you update the plugin, restart Codex.** It asks you to review the plugin's changed hooks: choose "Trust all and
continue". Until then those hooks don't run, and new mail comes late or not at all. In a session that is still open, Codex
says "hook approval required" after each turn, but `/hooks` can't approve them there.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
