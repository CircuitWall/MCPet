import { DEFAULT_MCP_SERVER_NAME } from "../shared/types";

/** One stdio MCP server entry, as most hosts accept it. */
export interface McpServerEntry {
  command: string;
  args: string[];
}

export interface McpServersConfig {
  mcpServers: Record<string, McpServerEntry>;
}

/**
 * Build the config a host needs to launch this installation's stdio bridge.
 *
 * The path is absolute so the snippet can be pasted into a host that does not
 * share the pet's working directory. `node` is used rather than Electron's
 * executable, which would start the app instead of the bridge.
 */
export function buildMcpServersConfig(
  serverName: string,
  serverPath: string,
): McpServersConfig {
  const name = serverName.trim() || DEFAULT_MCP_SERVER_NAME;
  return {
    mcpServers: {
      [name]: {
        command: "node",
        args: [serverPath],
      },
    },
  };
}

/** The same config as text for the clipboard. */
export function mcpServersConfigText(
  serverName: string,
  serverPath: string,
): string {
  return JSON.stringify(buildMcpServersConfig(serverName, serverPath), null, 2);
}
