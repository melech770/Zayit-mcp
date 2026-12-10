import http from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "./server.js";

export interface HttpOptions {
  dbPath: string;
  indexPath: string;
  port: number;
  host: string;
  /** When set, every call must send `Authorization: Bearer <token>`. */
  token?: string;
  /**
   * When set, /mcp is served only at /mcp/<secret> (or ?key=<secret>), so an
   * unguessable URL alone protects a public tunnel from clients that cannot
   * send headers (Claude.ai, ChatGPT connectors).
   */
  pathToken?: string;
}

const MAX_BODY_BYTES = 1024 * 1024;

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve(undefined);
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function setCors(res: http.ServerResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version");
  res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");
}

function authorized(req: http.IncomingMessage, token?: string): boolean {
  if (!token) return true;
  const header = req.headers.authorization ?? "";
  return header === `Bearer ${token}`;
}

/**
 * Streamable HTTP endpoint on POST /mcp. Stateless: one server instance per
 * request, so several hosts can run it behind a plain load balancer.
 */
export function startHttpServer(options: HttpOptions): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    void handle(req, res, options);
  });

  async function handle(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    opts: HttpOptions,
  ): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    setCors(res);

    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }

    if (url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({ status: "ok", database: opts.dbPath }),
      );
      return;
    }

    const isMcpPath = opts.pathToken
      ? url.pathname === `/mcp/${opts.pathToken}` || url.searchParams.get("key") === opts.pathToken
      : url.pathname === "/mcp" || url.pathname === "/";
    if (!isMcpPath) {
      // A wrong secret path looks like a missing page, not like a valid endpoint.
      res.writeHead(404, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "not found" }));
      return;
    }

    if (!authorized(req, opts.token)) {
      res.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "unauthorized" }));
      return;
    }

    if (req.method !== "POST") {
      res
        .writeHead(405, { "Content-Type": "application/json", Allow: "POST, OPTIONS" })
        .end(JSON.stringify({ error: "use POST /mcp" }));
      return;
    }

    try {
      const body = await readBody(req);
      const mcp = createServer(opts.dbPath, { indexPath: opts.indexPath });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on("close", () => {
        void transport.close();
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {
      if (!res.headersSent) {
        res
          .writeHead(500, { "Content-Type": "application/json" })
          .end(JSON.stringify({ error: (error as Error).message }));
      }
    }
  }

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(options.port, options.host, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : options.port;
      const suffix = options.pathToken ? `/mcp/${options.pathToken}` : "/mcp";
      const url = `http://${options.host === "0.0.0.0" ? "localhost" : options.host}:${port}${suffix}`;
      resolve({
        url,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}
