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

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
