import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM module shared with the Node bridge and scripts
import { configPath, runtimePath, userDataDir } from "../../mcp/paths.mjs";

const home = "/home/tester";

describe("userDataDir", () => {
  it("uses Application Support on macOS", () => {
    expect(userDataDir({ platform: "darwin", env: {}, home })).toBe(
      "/home/tester/Library/Application Support/mcpet",
    );
  });

  it("uses APPDATA on Windows, falling back to AppData/Roaming", () => {
    expect(
      userDataDir({ platform: "win32", env: { APPDATA: "C:\\Roaming" }, home }),
    ).toMatch(/Roaming[\\/]mcpet$/);
    expect(userDataDir({ platform: "win32", env: {}, home })).toMatch(
      /AppData[\\/]Roaming[\\/]mcpet$/,
    );
  });

  it("honours XDG_CONFIG_HOME on Linux, else ~/.config", () => {
    expect(
      userDataDir({ platform: "linux", env: { XDG_CONFIG_HOME: "/x" }, home }),
    ).toBe("/x/mcpet");
    expect(userDataDir({ platform: "linux", env: {}, home })).toBe(
      "/home/tester/.config/mcpet",
    );
  });
});

describe("runtimePath / configPath", () => {
  it("default to files inside the user data directory", () => {
    const opts = { platform: "linux", env: {}, home };
    expect(runtimePath(opts)).toBe("/home/tester/.config/mcpet/runtime.json");
    expect(configPath(opts)).toBe("/home/tester/.config/mcpet/config.json");
  });

  it("can be overridden with MCPET_RUNTIME / MCPET_CONFIG", () => {
    const env = { MCPET_RUNTIME: "/tmp/r.json", MCPET_CONFIG: "/tmp/c.json" };
    expect(runtimePath({ platform: "linux", env, home })).toBe("/tmp/r.json");
    expect(configPath({ platform: "linux", env, home })).toBe("/tmp/c.json");
  });

  it("ignores blank overrides", () => {
    const env = { MCPET_RUNTIME: "  " };
    expect(runtimePath({ platform: "linux", env, home })).toBe(
      "/home/tester/.config/mcpet/runtime.json",
    );
  });
});
