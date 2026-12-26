import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { reachesListener } from "../scripts/listener-address.ts";

test("only the listener's own answer counts, and it's asked with a GET, which queues nothing", async () => {
  let answer: [number, Record<string, string>] | undefined = [405, { allow: "POST" }];
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(`${request.method} ${request.url}`);
    if (answer !== undefined) response.writeHead(...answer).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  assert.equal(await reachesListener(url, "a1"), true);
  assert.equal(await reachesListener(`${url}/base/`, "a1"), true);
  assert.deepEqual(asked, ["GET /hooks/a1", "GET /base/hooks/a1"]);
  for (answer of [[405, {}], [404, {}], [200, { allow: "POST" }], [302, { location: url }]] as [number, Record<string, string>][]) {
    assert.equal(await reachesListener(url, "a1"), false, String(answer[0]));
  }
  answer = undefined;
  assert.equal(await reachesListener(url, "a1", 200), false, "no answer in time");
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  assert.equal(await reachesListener(url, "a1"), false, "nothing there");
  assert.equal(await reachesListener("not a url", "a1"), false);
});
