import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type ClientName = "claude" | "cursor";

/** Absolute path of the running entry point, so the client can start this server. */
export function entryPoint(): string {
  return path.resolve(process.argv[1] ?? "dist/index.js");
}

export function serverEntry(dbPath: string): Record<string, unknown> {
  return {
    command: "node",
    args: [entryPoint()],
    env: { SEFORIM_DB: path.resolve(dbPath) },
  };
}

export function configPath(client: ClientName): string {
  const home = os.homedir();
  if (client === "cursor") return path.join(home, ".cursor", "mcp.json");
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  }
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA ?? path.join(home, "AppData", "Roaming"), "Claude", "claude_desktop_config.json");
  }
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, ".config"), "Claude", "claude_desktop_config.json");
}

/** Adds (or replaces) the "zayit" server in a client config, keeping the other keys. */
export function writeConfig(
  client: ClientName,
  dbPath: string,
  options: { dryRun?: boolean } = {},
): { file: string; changed: boolean; config: Record<string, unknown> } {
  const file = configPath(client);
  let config: Record<string, unknown> = {};
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, "utf8").trim();
    if (raw) {
      try {
        config = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        throw new Error(`${file} is not valid JSON; fix it and run setup again`);
      }
    }
  }

  const servers = (config.mcpServers ?? {}) as Record<string, unknown>;
  const next = { ...config, mcpServers: { ...servers, zayit: serverEntry(dbPath) } };
  const changed = JSON.stringify(next) !== JSON.stringify(config);

  if (changed && !options.dryRun) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
    fs.writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
  }
  return { file, changed, config: next };
}
