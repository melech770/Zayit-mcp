// Checks the HTTP transport: health endpoint, auth, and a real MCP call.
import assert from "node:assert/strict";
import fs from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { makeFixture } from "./fixture.mjs";
import { ZayitDb } from "../dist/db.js";
import { SmartSearch } from "../dist/search.js";
import { startHttpServer } from "../dist/http.js";

const dbPath = makeFixture();
const indexPath = `${dbPath}.mcp-index.db`;
const db = new ZayitDb(dbPath);
new SmartSearch(db, indexPath).build();

const port = 38100 + Math.floor(Math.random() * 400);
const token = "smoke-token";

const running = await startHttpServer({
  dbPath,
  indexPath,
  port,
  host: "127.0.0.1",
  token,
});

const health = await fetch(`http://127.0.0.1:${port}/health`);
assert.equal(health.status, 200);
console.log("health:", (await health.json()).status);

const denied = await fetch(`http://127.0.0.1:${port}/mcp`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
});
assert.equal(denied.status, 401);

const client = new Client({ name: "http-smoke", version: "0.0.0" });
const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});
await client.connect(transport);
const { tools } = await client.listTools();
assert.equal(tools.length, 12);

const res = await client.callTool({ name: "search_text", arguments: { query: "בראשית א" } });
const body = JSON.parse(res.content[0].text);
assert.ok(body.count >= 1);
console.log("http search hits:", body.count);

await client.close();
await running.close();

// Secret path: clients that cannot send headers (Claude.ai, ChatGPT) use this.
const secretPort = port + 1;
const secret = "smoke-secret-path";
const tunnelled = await startHttpServer({
  dbPath,
  indexPath,
  port: secretPort,
  host: "127.0.0.1",
  pathToken: secret,
});
assert.match(tunnelled.url, new RegExp(`/mcp/${secret}$`));

for (const wrong of ["/mcp", "/mcp/nope", "/"]) {
  const res = await fetch(`http://127.0.0.1:${secretPort}${wrong}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  assert.equal(res.status, 404, `${wrong} is not the secret path`);
}

const keyed = new Client({ name: "http-key", version: "0.0.0" });
const keyedTransport = new StreamableHTTPClientTransport(
  new URL(`http://127.0.0.1:${secretPort}/mcp/${secret}`),
);
await keyed.connect(keyedTransport);
assert.equal((await keyed.listTools()).tools.length, 12);
await keyed.close();
await tunnelled.close();

db.close();
fs.rmSync(dbPath, { force: true });
fs.rmSync(indexPath, { force: true });
console.log("http: OK");
