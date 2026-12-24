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

`npm run smoke` runs real Codex, at the version `npm run tools` installs. It uses a temporary home folder, no sign-in
and no model, and never touches your own `~/.codex`.

CI runs both on macOS, Linux and Windows, with Node 24.0.0 (the oldest the plugin accepts) and Node 26.

## Keys

- Never print or log an agent key. Tests use a made-up one.
- The key file's place and its `agentId` and `key` fields don't change between versions. An older copy of the headers
  helper may still read the file after an update.

## Pull requests

Open pull requests into `development`. `main` changes only at a release.
