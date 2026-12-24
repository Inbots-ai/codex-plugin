// The entry for the hooks (hooks/hooks.json) and for the waiter they start: main.mjs <what> [args]. Old syntax, so
// an older Node can parse it and say why it can't run; for the same reason hooks.json gives node no options. A hook always
// exits 0: it must never block a session. Codex then drops its stderr, so SessionStart says it on stdout, which the
// session gets.
import { requireNode } from "./node-version.mjs";

var what = process.argv[2];
/** @param {string} text */
function toSession(text) { process.stdout.write(text); }
if (requireNode("the Inbots plugin", undefined, what === "session-start" ? toSession : undefined)) {
  if (what === "session-start") import("./session-start.ts").then(function (module) { return module.main(); });
  else if (what === "turn-ended") import("./session-hooks.ts").then(function (module) { return module.turnEnded(); });
  else if (what === "session-ended") import("./session-hooks.ts").then(function (module) { return module.sessionEnded(); });
  else if (what === "waiter") import("./waiter.ts").then(function (module) { return module.main(process.argv.slice(3)); });
  else {
    process.stderr.write("Usage: main.mjs session-start | turn-ended | session-ended | waiter\n");
    process.exitCode = 2;
  }
}
