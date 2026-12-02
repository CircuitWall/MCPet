import { describe, expect, it } from "vitest";
import {
  checkApi,
  checkNode,
  checkRuntime,
  formatReport,
  mcpEntry,
  // @ts-expect-error plain ESM module also run directly as a script
} from "./doctor-lib.mjs";

const goodRuntime = JSON.stringify({ port: 4380, token: "abc", pid: 1 });

describe("checkNode", () => {
  it("passes on supported versions and fails on old ones", () => {
    expect(checkNode("v22.1.0").ok).toBe(true);
    expect(checkNode("v18.19.0").ok).toBe(false);
    expect(checkNode("v18.19.0").hint).toMatch(/Node 20/);
  });
});

describe("checkRuntime", () => {
  it("parses port and token", () => {
    const result = checkRuntime("/r.json", () => goodRuntime);
    expect(result.ok).toBe(true);
    expect(result.runtime).toMatchObject({ port: 4380, token: "abc" });
  });

  it("explains a missing file as 'pet not running'", () => {
    const result = checkRuntime("/r.json", () => {
      throw new Error("ENOENT");
    });
    expect(result.ok).toBe(false);
    expect(result.hint).toMatch(/start the pet/i);
    expect(result.detail).toContain("/r.json");
  });

  it("rejects malformed or incomplete runtime files", () => {
    expect(checkRuntime("/r.json", () => "not json").ok).toBe(false);
    expect(checkRuntime("/r.json", () => JSON.stringify({ port: 1 })).ok).toBe(false);
  });
});

describe("checkApi", () => {
  const runtime = { port: 4380, token: "abc" };

  it("passes when /api/status answers ok with the bearer token", async () => {
    let seen: { url: string; auth: string } | null = null;
    const result = await checkApi(runtime, async (url: string, init: any) => {
      seen = { url, auth: init.headers.authorization };
      return { ok: true, status: 200, json: async () => ({ ok: true, pet: { id: "claude" } }) };
    });
    expect(result.ok).toBe(true);
    expect(result.detail).toContain("claude");
    expect(seen).toEqual({
      url: "http://127.0.0.1:4380/api/status",
      auth: "Bearer abc",
    });
  });

  it("points at a stale runtime.json on 401", async () => {
    const result = await checkApi(runtime, async () => ({
      ok: false,
      status: 401,
      json: async () => ({}),
    }));
    expect(result.ok).toBe(false);
    expect(result.hint).toMatch(/restart/i);
  });

  it("reports connection failures", async () => {
    const result = await checkApi(runtime, async () => {
      throw new Error("fetch failed");
    });
    expect(result.ok).toBe(false);
    expect(result.detail).toContain("fetch failed");
  });
});

describe("mcpEntry", () => {
  it("uses absolute node and bridge paths, ready to paste", () => {
    expect(mcpEntry("mcpet", "/usr/bin/node", "/repo/mcp/server.mjs")).toEqual({
      mcpServers: { mcpet: { command: "/usr/bin/node", args: ["/repo/mcp/server.mjs"] } },
    });
  });
});

describe("formatReport", () => {
  it("prints pass/fail lines with hints and reports overall status", () => {
    const text = formatReport([
      { name: "Node", ok: true, detail: "v22" },
      { name: "Runtime", ok: false, detail: "missing", hint: "Start the pet." },
    ]);
    expect(text).toContain("PASS");
    expect(text).toContain("FAIL");
    expect(text).toContain("Start the pet.");
  });
});
