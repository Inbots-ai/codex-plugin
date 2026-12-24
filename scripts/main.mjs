// The entry for the hooks (hooks/hooks.json), the waiter they start, and the commands the skills run: main.mjs <what>
// [args]. Old syntax, so an older Node can parse it and say why it can't run. A hook always exits 0: it must never
// block a session. A command exits 1 when it couldn't do its job.
import { requireNode } from "./node-version.mjs";

var what = process.argv[2] || "";
var isCommand = ["agents", "connect", "create", "status", "disconnect"].indexOf(what) !== -1;
if (!requireNode("the Inbots plugin")) {
  if (isCommand) process.exitCode = 1;
} else if (isCommand) {
  // Early versions of Node 24 warn about .ts files. The flag against it would stop an older Node before the check above.
  process.removeAllListeners("warning");
  import("./" + what + ".ts")
    .then(function (module) { return module.main(process.argv.slice(3)); })
    .then(function (code) { process.exitCode = code; })
    .catch(function (error) {
      process.stderr.write("Inbots: " + what + " failed: " + (error.code || error.message) + "\n");
      process.exitCode = 1;
    });
} else {
  if (what === "session-start") import("./session-start.ts").then(function (module) { return module.main(); });
  else if (what === "turn-ended") import("./session-hooks.ts").then(function (module) { return module.turnEnded(); });
  else if (what === "session-ended") import("./session-hooks.ts").then(function (module) { return module.sessionEnded(); });
  else if (what === "waiter") import("./waiter.ts").then(function (module) { return module.main(process.argv.slice(3)); });
  else {
    process.stderr.write("Usage: main.mjs agents | connect | create | status | disconnect\n");
    process.exitCode = 2;
  }
}
