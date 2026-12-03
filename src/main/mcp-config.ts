import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";
import os from "node:os";
import { DEFAULT_MCP_SERVER_NAME } from "../shared/types";

/** One stdio MCP server entry, as most hosts accept it. */
export interface McpServerEntry {
  command: string;
  args: string[];
}

export interface McpServersConfig {
  mcpServers: Record<string, McpServerEntry>;
}

/** The ways a host can ask for the same server. */
export type McpConfigFormat =
  /** `{ "mcpServers": { name: { command, args } } }` — JSON-file hosts. */
  | "mcpServers"
  /** `{ command, args }` — panels that add their own wrapper. */
  | "entry"
  /** `{ id, name, transport, command, args }` — panels that want a typed object. */
  | "object"
  /** `claude mcp add ...` — command-line registration. */
  | "cli";

export interface NodeLookup {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  exists?: (path: string) => boolean;
}

/**
 * Find an absolute path to a Node.js executable for the host to launch.
 *
 * Hosts started from a GUI often have a minimal PATH, so a bare `node` in the
 * config fails there even though it works in a terminal. The pet is usually
 * started from a shell, so its PATH is searched first, then common install
 * locations. Electron's own executable is deliberately not used: it would start
 * the app instead of the bridge. Falls back to `node` when nothing is found.
 */
export function resolveNodeCommand(lookup: NodeLookup = {}): string {
  const platform = lookup.platform ?? process.platform;
  const env = lookup.env ?? process.env;
  const home = lookup.home ?? os.homedir();
  const exists = lookup.exists ?? existsSync;
  const isWin = platform === "win32";
  const path = isWin ? win32 : posix;
  const exe = isWin ? "node.exe" : "node";

  const pathDirs = (env.PATH ?? env.Path ?? "")
    .split(isWin ? ";" : ":")
    .map((dir) => dir.trim())
    .filter(Boolean);

  const wellKnown = isWin
    ? [
        path.join(env.ProgramFiles ?? "C:\\Program Files", "nodejs"),
        path.join(env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "Programs", "nodejs"),
      ]
    : [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
        path.join(home, ".volta", "bin"),
        path.join(home, ".local", "bin"),
      ];

  for (const dir of [...pathDirs, ...wellKnown]) {
    const candidate = path.join(dir, exe);
    if (exists(candidate)) return candidate;
  }
  return "node";
}

/**
 * Build the config a host needs to launch this installation's stdio bridge.
 *
 * The script path is absolute so the snippet can be pasted into a host that
 * does not share the pet's working directory, and `command` should be an
 * absolute Node path (see `resolveNodeCommand`) for the same reason.
 */
export function buildMcpServersConfig(
  serverName: string,
  serverPath: string,
  command = "node",
): McpServersConfig {
  const name = serverName.trim() || DEFAULT_MCP_SERVER_NAME;
  return {
    mcpServers: {
      [name]: {
        command,
        args: [serverPath],
      },
    },
  };
}

/** The same config as text for the clipboard. */
export function mcpServersConfigText(
  serverName: string,
  serverPath: string,
  command = "node",
): string {
  return JSON.stringify(
    buildMcpServersConfig(serverName, serverPath, command),
    null,
    2,
  );
}

function shellQuote(value: string, platform: NodeJS.Platform): string {
  if (/^[A-Za-z0-9_./:\\=@%+-]+$/.test(value)) return value;
  return platform === "win32"
    ? `"${value.replace(/"/g, '\\"')}"`
    : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Clipboard text for any supported host style. */
export function mcpConfigText(
  format: McpConfigFormat,
  serverName: string,
  serverPath: string,
  command = "node",
  platform: NodeJS.Platform = process.platform,
): string {
  const name = serverName.trim() || DEFAULT_MCP_SERVER_NAME;
  switch (format) {
    case "mcpServers":
      return mcpServersConfigText(name, serverPath, command);
    case "entry":
      return JSON.stringify({ command, args: [serverPath] }, null, 2);
    case "object":
      return JSON.stringify(
        {
          id: name,
          name,
          enabled: true,
          transport: "stdio",
          command,
          args: [serverPath],
        },
        null,
        2,
      );
    case "cli":
      return [
        "claude mcp add",
        shellQuote(name, platform),
        "--",
        shellQuote(command, platform),
        shellQuote(serverPath, platform),
      ].join(" ");
  }
}
