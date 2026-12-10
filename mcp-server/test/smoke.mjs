// End-to-end check: fixture database -> index -> MCP client -> tools.
import assert from "node:assert/strict";
import fs from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { makeFixture } from "./fixture.mjs";
import { createServer } from "../dist/server.js";
import { ZayitDb } from "../dist/db.js";
import { SmartSearch } from "../dist/search.js";

const dbPath = makeFixture();
const indexPath = `${dbPath}.mcp-index.db`;

const db = new ZayitDb(dbPath);
const search = new SmartSearch(db, indexPath);
const before = search.status();
assert.equal(before.indexReady, false);

const built = search.build();
assert.ok(built.lines >= 9, `indexed ${built.lines} lines`);
assert.equal(search.status().upToDate, true);

const server = createServer(dbPath, { indexPath });
const client = new Client({ name: "smoke", version: "0.0.0" });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

const tools = await client.listTools();
const names = tools.tools.map((t) => t.name).sort();
console.log("tools:", names.join(", "));
assert.ok(names.includes("search_text"));

async function call(name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  const body = res.content[0].text;
  if (res.isError) throw new Error(`${name} failed: ${body}`);
  return JSON.parse(body);
}

const searchRes = await call("search_text", { query: "בראשית ברא" });
console.log("search hits:", searchRes.count, searchRes.hits[0]?.bookTitle, "|", searchRes.hits[0]?.snippet);
assert.ok(searchRes.count >= 2, "two lines mention בראשית ברא");
assert.ok(searchRes.hits.some((h) => h.reference === "בראשית א, א"));
assert.ok(searchRes.hits[0].reference, "a cited line outranks a bare heading");

// Pointed query against pointed text
const pointed = await call("search_text", { query: "בְּרֵאשִׁית" });
assert.ok(pointed.count >= 1, "nikud in the query matches");

// Exact phrase and book filter
const exact = await call("search_text", { query: "לא היה צריך להתחיל", mode: "exact", bookId: 2 });
assert.equal(exact.count, 1);
assert.equal(exact.hits[0].bookTitle, 'רש"י על בראשית');

// Category filter: Torah contains Bereshit and Rashi
const torah = await call("search_text", { query: "בראשית", categoryId: 2 });
assert.ok(torah.hits.every((h) => h.bookId === 1 || h.bookId === 2));

const categories = await call("list_categories");
assert.ok(categories.some((c) => c.title === "תנ\"ך" && c.books >= 2));

const books = await call("list_books", { categoryId: 2 });
assert.equal(books.books.length, 2);

const book = await call("get_book", { title: "בראשית" });
assert.equal(book.category, 'תנ"ך › תורה');
assert.equal(book.authors.length, 0);

const rashi = await call("get_book", { bookId: 2 });
assert.equal(rashi.authors[0].name, 'רש"י');
assert.ok(rashi.topics.includes("פרשנות"));

const toc = await call("get_toc", { bookId: 1 });
assert.ok(toc.entries.some((e) => e.text === "פרק א" && e.lineIndex === 1));

const read = await call("read_book", { bookId: 1, startLine: 2, count: 2 });
assert.equal(read.lines.length, 2);
assert.ok(!read.lines[0].text.includes("<"), "HTML stripped");
assert.equal(read.lines[0].reference, "בראשית א, א");

const line = await call("get_line", { lineId: 103 });
assert.equal(line.heading, "פרק א");
assert.ok(line.text.startsWith("בְּרֵאשִׁית בָּרָא"));

const links = await call("get_links", { lineId: 103 });
assert.equal(links.count, 1);
assert.equal(links.links[0].bookTitle, 'רש"י על בראשית');

const author = await call("get_author", { name: "רשי" });
assert.equal(author.name, 'רש"י');
assert.equal(author.books.length, 1);

const resolved = await call("resolve_reference", { ref: "בראשית א, א" });
assert.equal(resolved.line.lineId, 103);

const info = await call("library_info");
assert.equal(info.search.upToDate, true);

const indexStatus = await call("build_search_index", {});
assert.equal(indexStatus.built, false);

const bad = await client.callTool({ name: "get_line", arguments: { lineId: 999999 } });
assert.equal(bad.isError, true);

await client.close();
db.close();
fs.rmSync(dbPath, { force: true });
fs.rmSync(indexPath, { force: true });
console.log("smoke: OK");
