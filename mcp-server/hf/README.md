---
title: Zayit MCP
emoji: "📚"
colorFrom: yellow
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
license: agpl-3.0
short_description: MCP server for the Zayit seforim library
---

# Zayit MCP

A remote MCP server over the Zayit library of Hebrew texts.
Full notes: `mcp-server/README.md` in the repository.

Endpoint: `https://<user>-<space>.hf.space/mcp/<MCP_PATH_TOKEN>`

Settings:
- `MCP_PATH_TOKEN` (secret, required): secret path segment of the endpoint.
- `SEFORIM_DB_URL` (variable): where to download `seforim.db` on first start.
- `SEFORIM_DB_TOKEN` (secret, optional): bearer token for that download.
- `MCP_AUTH_TOKEN` (secret, optional): also require `Authorization: Bearer <token>`.
- `PORT`: 7860 by default.
