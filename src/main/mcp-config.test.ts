import { describe, expect, it } from "vitest";
import { DEFAULT_MCP_SERVER_NAME } from "../shared/types";
import {
  buildMcpServersConfig,
  mcpConfigText,
  mcpServersConfigText,
  resolveNodeCommand,
} from "./mcp-config";

const SERVER_PATH = "C:\\work\\mcpet\\mcp\\server.mjs";

describe("buildMcpServersConfig", () => {
  it("builds a standard stdio entry for the bridge", () => {
    expect(buildMcpServersConfig("mcpet", SERVER_PATH)).toEqual({
      mcpServers: {
        mcpet: {
          command: "node",
          args: [SERVER_PATH],
        },
      },
    });
  });

  it("trims the server name and falls back when it is empty", () => {
    expect(
      buildMcpServersConfig("  desk-pet  ", SERVER_PATH).mcpServers,
    ).toHaveProperty("desk-pet");
    expect(
      buildMcpServersConfig("   ", SERVER_PATH).mcpServers,
    ).toHaveProperty(DEFAULT_MCP_SERVER_NAME);
  });
});

describe("mcpServersConfigText", () => {
  it("returns pasteable JSON with the exact absolute path", () => {
    const text = mcpServersConfigText("mcpet", SERVER_PATH);
    expect(JSON.parse(text)).toEqual(
      buildMcpServersConfig("mcpet", SERVER_PATH),
    );
    expect(text).toContain("mcpServers");
    expect(text).toContain("server.mjs");
  });
});

describe("resolveNodeCommand", () => {
  const exists = (...present: string[]) => (path: string) => present.includes(path);

  it("finds node on PATH and returns its absolute path", () => {
    expect(
      resolveNodeCommand({
        platform: "linux",
        env: { PATH: "/a/bin:/b/bin" },
        home: "/home/u",
        exists: exists("/b/bin/node"),
      }),
    ).toBe("/b/bin/node");
  });

  it("uses node.exe and the Windows separator on Windows", () => {
    expect(
      resolveNodeCommand({
        platform: "win32",
        env: { PATH: "C:\\a;C:\\Program Files\\nodejs" },
        home: "C:\\Users\\u",
        exists: exists("C:\\Program Files\\nodejs\\node.exe"),
      }),
    ).toBe("C:\\Program Files\\nodejs\\node.exe");
  });

  it("falls back to well-known install locations when PATH is minimal", () => {
    expect(
      resolveNodeCommand({
        platform: "darwin",
        env: { PATH: "/usr/bin:/bin" },
        home: "/Users/u",
        exists: exists("/opt/homebrew/bin/node"),
      }),
    ).toBe("/opt/homebrew/bin/node");
  });

  it("falls back to bare 'node' when nothing is found", () => {
    expect(
      resolveNodeCommand({
        platform: "linux",
        env: {},
        home: "/home/u",
        exists: () => false,
      }),
    ).toBe("node");
  });
});

describe("absolute node command in the config", () => {
  it("uses the supplied command instead of bare node", () => {
    expect(
      buildMcpServersConfig("mcpet", SERVER_PATH, "/opt/homebrew/bin/node")
        .mcpServers.mcpet.command,
    ).toBe("/opt/homebrew/bin/node");
  });
});

describe("mcpConfigText formats", () => {
  const cmd = "/usr/local/bin/node";
  const path = "/Users/u/My Pet/mcp/server.mjs";

  it("mcpServers is the default wrapped form", () => {
    expect(JSON.parse(mcpConfigText("mcpServers", "mcpet", path, cmd))).toEqual({
      mcpServers: { mcpet: { command: cmd, args: [path] } },
    });
  });

  it("entry is the inner server object with no wrapper", () => {
    expect(JSON.parse(mcpConfigText("entry", "mcpet", path, cmd))).toEqual({
      command: cmd,
      args: [path],
    });
  });

  it("object carries id, name, and transport for panel-style hosts", () => {
    expect(JSON.parse(mcpConfigText("object", "mcpet", path, cmd))).toEqual({
      id: "mcpet",
      name: "mcpet",
      enabled: true,
      transport: "stdio",
      command: cmd,
      args: [path],
    });
  });

  it("cli is a claude mcp add command with paths quoted when needed", () => {
    expect(mcpConfigText("cli", "mcpet", path, cmd, "linux")).toBe(
      `claude mcp add mcpet -- /usr/local/bin/node '/Users/u/My Pet/mcp/server.mjs'`,
    );
    expect(
      mcpConfigText("cli", "mcpet", "C:\\My Pet\\mcp\\server.mjs", "C:\\node.exe", "win32"),
    ).toBe(`claude mcp add mcpet -- C:\\node.exe "C:\\My Pet\\mcp\\server.mjs"`);
  });
});
