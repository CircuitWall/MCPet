#!/usr/bin/env node
/**
 * doctor.mjs — checks that an agent host will be able to drive the pet.
 *
 * Verifies Node, the pet's runtime file, the control API, and that the stdio
 * bridge starts and lists the pet_* tools. Prints the exact MCP config entry
 * to paste into a host. Exits non-zero if any check fails.
 *
 * Usage: node scripts/doctor.mjs   (or: npm run doctor / make doctor)
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { runtimePath } from "../mcp/paths.mjs";
import { checkApi, checkNode, checkRuntime, formatReport, mcpEntry } from "./doctor-lib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_PATH = join(ROOT, "mcp", "server.mjs");
function serverName() {
  try {
    const name = JSON.parse(readFileSync(join(ROOT, "mcpet.config.json"), "utf8")).mcp?.serverName;
    return typeof name === "string" && name.trim() ? name.trim() : "mcpet";
  } catch {
    return "mcpet";
  }
}

const EXPECTED_TOOLS = ["pet_status", "pet_actions", "pet_act", "pet_say", "pet_event"];

async function checkBridge() {
  const name = "MCP bridge";
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH],
    stderr: "pipe",
  });
  const client = new Client({ name: "mcpet-doctor", version: "0.1.0" });
  try {
    await client.connect(transport);
    const tools = (await client.listTools()).tools.map((tool) => tool.name);
    const missing = EXPECTED_TOOLS.filter((tool) => !tools.includes(tool));
    if (missing.length > 0) {
      return { name, ok: false, detail: `missing tools: ${missing.join(", ")}`, hint: "Reinstall dependencies: npm install." };
    }
    return { name, ok: true, detail: `${tools.length} tools listed` };
  } catch (error) {
    return {
      name,
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
      hint: "Run npm install, then try `node mcp/server.mjs` directly to see the error.",
    };
  } finally {
    await client.close().catch(() => {});
  }
}

const results = [checkNode(process.version)];
const runtime = checkRuntime(runtimePath(), (path) => readFileSync(path, "utf8"));
results.push(runtime);
if (runtime.ok) results.push(await checkApi(runtime.runtime, fetch));
results.push(await checkBridge());

console.log(formatReport(results));
console.log("\nMCP config for your host (absolute paths):\n");
console.log(JSON.stringify(mcpEntry(serverName(), process.execPath, SERVER_PATH), null, 2));

process.exitCode = results.every((result) => result.ok) ? 0 : 1;
