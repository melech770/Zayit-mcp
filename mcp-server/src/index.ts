#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "./server.js";
import { startHttpServer } from "./http.js";
import { serverEntry, writeConfig, type ClientName } from "./setup.js";
import { ZayitDb } from "./db.js";
import { SmartSearch } from "./search.js";

const VERSION = "1.0.0";

const USAGE = `zayit-mcp ${VERSION} — MCP server for the Zayit seforim library

Usage:
  zayit-mcp [serve] [options]        Start the server on stdio (default)
  zayit-mcp setup [options]           Add the server to Claude Desktop or Cursor, and build the index
  zayit-mcp build-index [options]    Build the full-text index, then exit
  zayit-mcp info [options]           Show database and index status

Options:
  --db <path>      seforim.db file (default: $SEFORIM_DB, then the app's data folder)
  --index <path>   full-text index (default: <db>.mcp-index.db)
  --http [port]    Serve over HTTP on POST /mcp instead of stdio (default port: $PORT or 3000)
  --host <name>    Address to listen on with --http (default 0.0.0.0)
  --path-token <s> With --http: serve only at /mcp/<s>; for clients that cannot send headers
  --client <name>  With setup: "claude" (default) or "cursor"
  --print          With setup: print the JSON instead of changing a file
  --no-index       With setup: do not build the search index
  --force          Rebuild the index even when it is current

Environment:
  SEFORIM_DB       database path, same as --db
  MCP_AUTH_TOKEN   when set, /mcp requires "Authorization: Bearer <token>"
  MCP_PATH_TOKEN   when set, /mcp is served only at /mcp/<value>
  -h, --help       Show this help
  -v, --version    Show the version`;

function defaultDbPath(): string {
  const home = os.homedir();
  const app = "io.github.kdroidfilter.seforimapp";
  const file = path.join("databases", "seforim.db");
  if (process.platform === "darwin") return path.join(home, "Library", "Application Support", app, file);
  if (process.platform === "win32") return path.join(process.env.APPDATA ?? path.join(home, "AppData", "Roaming"), app, file);
  return path.join(process.env.XDG_DATA_HOME ?? path.join(home, ".local", "share"), app, file);
}

const argv = process.argv.slice(2);
if (argv.includes("-h") || argv.includes("--help") || argv[0] === "help") {
  console.log(USAGE);
  process.exit(0);
}
if (argv.includes("-v") || argv.includes("--version")) {
  console.log(VERSION);
  process.exit(0);
}

const command = argv[0] && !argv[0].startsWith("-") ? argv[0] : "serve";
const rest = command === "serve" ? argv : argv.slice(1);

function option(name: string): string | undefined {
  const at = rest.indexOf(name);
  return at >= 0 ? rest[at + 1] : undefined;
}

const dbPath = path.resolve(
  option("--db") ?? process.env.SEFORIM_DB ?? process.env.ZAYIT_DB ?? defaultDbPath(),
);
const indexPath = path.resolve(option("--index") ?? `${dbPath}.mcp-index.db`);

if (!fs.existsSync(dbPath)) {
  console.error(
    `zayit-mcp: database not found at ${dbPath}\n` +
      `Set SEFORIM_DB or pass --db /path/to/seforim.db.\n` +
      `The app stores it in ${defaultDbPath()}`,
  );
  process.exit(1);
}

async function main(): Promise<void> {
  if (command === "info" || command === "build-index") {
    const db = new ZayitDb(dbPath);
    const search = new SmartSearch(db, indexPath);
    const info = { database: dbPath, index: indexPath, ...db.stats(), search: search.status() };
    console.log(JSON.stringify(info, null, 2));
    if (command === "build-index") {
      const status = search.status();
      if (status.upToDate && !rest.includes("--force")) {
        console.log("Index is up to date.");
        return;
      }
      let lastReport = 0;
      const built = search.build((done, total) => {
        const now = Date.now();
        if (now - lastReport > 2000) {
          lastReport = now;
          process.stderr.write(`\rindexing ${done}/${total} lines…`);
        }
      });
      process.stderr.write("\n");
      console.log(JSON.stringify({ ...search.status(), ...built }, null, 2));
    }
    db.close();
    return;
  }

  if (command === "setup") {
    const client = (option("--client") ?? "claude") as ClientName;
    if (client !== "claude" && client !== "cursor") {
      console.error(`zayit-mcp: unknown client "${client}"; use claude or cursor`);
      process.exit(1);
    }
    if (rest.includes("--print")) {
      console.log(JSON.stringify({ mcpServers: { zayit: serverEntry(dbPath) } }, null, 2));
      return;
    }

    const db = new ZayitDb(dbPath);
    const search = new SmartSearch(db, indexPath);
    const written = writeConfig(client, dbPath);
    console.log(`Added "zayit" to ${written.file}`);
    if (written.changed) console.log("Restart the app to load the server.");

    if (!rest.includes("--no-index")) {
      if (search.status().upToDate) {
        console.log("Search index is up to date.");
      } else {
        console.log("Building the search index — this reads the whole database once…");
        let lastReport = 0;
        const built = search.build((done, total) => {
          const now = Date.now();
          if (now - lastReport > 2000) {
            lastReport = now;
            process.stderr.write(`\rindexing ${done}/${total} lines…`);
          }
        });
        process.stderr.write("\n");
        console.log(`Indexed ${built.lines} lines in ${built.seconds}s.`);
      }
    }
    db.close();
    return;
  }

  if (command !== "serve") {
    console.error(`zayit-mcp: unknown command "${command}"\n\n${USAGE}`);
    process.exit(1);
  }

  const httpAt = rest.indexOf("--http");
  if (httpAt >= 0) {
    const port = Number(rest[httpAt + 1]) || Number(process.env.PORT) || 3000;
    const host = option("--host") ?? "0.0.0.0";
    const running = await startHttpServer({
      dbPath,
      indexPath,
      port,
      host,
      token: process.env.MCP_AUTH_TOKEN || undefined,
      pathToken: process.env.MCP_PATH_TOKEN || option("--path-token") || undefined,
    });
    console.error(`zayit-mcp ready — database: ${dbPath} — ${running.url}`);
    return;
  }

  const server = createServer(dbPath, { indexPath });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`zayit-mcp ready — database: ${dbPath}`);
}

main().catch((error) => {
  console.error("zayit-mcp failed:", error);
  process.exit(1);
});
