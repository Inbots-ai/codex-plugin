# Contributing

## Set up

You need Node 24 or newer, and git. The plugin has no dependencies: Codex doesn't install any for a plugin.
The tools for development install without being saved:

```sh
npm run tools
```

## Check a change

```sh
npm run typecheck && npm test
npm run smoke
```

`npm run smoke` runs real Codex and the real Inbots CLI, at the versions `npm run tools` installs. It uses a temporary
home folder, a stand-in for the model and no sign-in, and never touches your own `~/.codex` or `~/.inbots`.

CI runs both on macOS, Linux and Windows, with Node 24.0.0 (the oldest the plugin accepts) and Node 26.

## The waiter

The hooks in `hooks/hooks.json` start one detached process per Codex session, the waiter (`scripts/waiter.ts`). It waits
for the agent's events and puts one line into the session with `codex queue`.

- It outlives the hook, so a test that starts one must stop it: use `stopWaiters`.
- That line shows up as if the user had typed it. It holds counts only, never anything from a message.
- Any changed file in the plugin makes Codex ask the user to review the hooks again. Until then no waiter starts.

## The commands

The skills in `skills/` run `scripts/main.mjs connect | create | status | disconnect | agents`. Codex can end a command at
any moment, and Inbots shows a new key only once. So everything that can fail in the folder comes before the request for
a key, and a marker file next to the key file tells `status` when a command never finished.

## Keys

- Never print or log an agent key. Tests use a made-up one.
- The key file's place and its `agentId` and `key` fields don't change between versions. An older copy of the headers
  helper may still read the file after an update.

## Pull requests

Open pull requests into `development`. `main` changes only at a release.
