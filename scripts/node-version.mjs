// The Node version check every entry runs first. Old syntax, no imports: an older Node must be able to parse
// this file to print the message, while the .ts files would fail to load on it.
export var NEEDED = 24;

/**
 * True on Node 24 or newer; otherwise one line on stderr and false.
 * @param {string} what what can't run, for the message, e.g. "the mail waiter"
 * @param {string} [version] defaults to the running Node's
 * @param {(text: string) => void} [writeErr] defaults to stderr
 * @returns {boolean}
 */
export function requireNode(what, version, writeErr) {
  version = version || process.versions.node;
  writeErr = writeErr || function (text) { process.stderr.write(text); };
  if (Number(version.split(".")[0]) >= NEEDED) return true;
  writeErr("Inbots needs Node " + NEEDED + " or newer for " + what + "; this is Node " + version + ".\n");
  return false;
}
