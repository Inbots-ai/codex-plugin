import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { anythingWaiting } from "../scripts/anything-waiting.ts";

const realFetch = globalThis.fetch;
afterEach(() => void (globalThis.fetch = realFetch));

const NONE = { read_briefing: 0, create_work: 0, review: 0, rework: 0, ended: 0 };
const asJson = (value: unknown) => JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(value) }] } });
const asStream = (value: unknown) => `event: message\ndata: ${asJson(value)}\n\n`;

// Inbots answers check_inbox and list_task like this.
async function says(inbox: unknown, tasks: unknown, shape = asJson): Promise<boolean> {
  globalThis.fetch = async (_url, init) => new Response(shape(JSON.parse(String(init!.body)).params.name === "check_inbox" ? inbox : tasks));
  return anythingWaiting("key", new AbortController().signal);
}

test("false when nothing waits, whatever tasks there are and however many have ended", async () => {
  for (const shape of [asJson, asStream]) {
    assert.equal(await says({ waiting: 0, messages: [] }, { tasks: 3, needs: NONE }, shape), false);
    assert.equal(await says({ waiting: 0, messages: [] }, { tasks: 11, needs: { ...NONE, ended: 11 } }, shape), false);
  }
});

test("true for mail, for each need, and for a need we don't know", async () => {
  assert.equal(await says({ waiting: 1 }, { tasks: 0, needs: NONE }), true);
  for (const need of ["read_briefing", "create_work", "review", "rework", "something_new"]) {
    assert.equal(await says({ waiting: 0 }, { tasks: 1, needs: { ...NONE, [need]: 1 } }), true, need);
  }
});

test("true for every answer that isn't clear", async () => {
  assert.equal(await says({}, { needs: NONE }), true);
  assert.equal(await says({ waiting: 0 }, {}), true);
  assert.equal(await says({ waiting: 0 }, { needs: {} }), true);
  assert.equal(await says({ waiting: 0 }, { needs: NONE }, () => "<html>"), true);
  assert.equal(await says({ waiting: 0 }, { needs: NONE }, () => '{"error":{"code":-32000}}'), true);
  assert.equal(await says({ waiting: 0 }, { needs: NONE }, (value) => asJson(value).replace('"result":{', '"result":{"isError":true,')), true);
  globalThis.fetch = async () => Promise.reject(new Error("offline"));
  assert.equal(await anythingWaiting("key", new AbortController().signal), true);
});

test("asks both tools with the key in the header only, and stops when it's told to", async () => {
  const asked: string[] = [];
  globalThis.fetch = (url, init) => {
    const { method, params } = JSON.parse(String(init!.body));
    asked.push(`${url} ${method} ${params.name} ${JSON.stringify(params.arguments)} ${new Headers(init!.headers).get("authorization")}`);
    return new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
  };
  const stop = new AbortController();
  const answer = anythingWaiting("key", stop.signal);
  stop.abort();
  assert.equal(await answer, true);
  const url = "https://mcp.inbots.co/?client=codex-plugin";
  assert.deepEqual(asked, [`${url} tools/call check_inbox {"limit":1} Bearer key`, `${url} tools/call list_task {"peek":true} Bearer key`]);
});
