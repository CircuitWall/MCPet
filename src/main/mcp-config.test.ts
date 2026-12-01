import { describe, expect, it } from "vitest";
import { DEFAULT_MCP_SERVER_NAME } from "../shared/types";
import { buildMcpServersConfig, mcpServersConfigText } from "./mcp-config";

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
