import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const temp = mkdtempSync(join(os.tmpdir(), "mcpet-reconnect-"));
const appData = join(temp, "appdata");
const runtimeDir = join(appData, "mcpet");
mkdirSync(runtimeDir, { recursive: true });

function startFakePet(id) {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      if (req.url === "/api/status") {
        const value = {
          ok: true,
          app: "mcpet",
          version: "test",
          pet: {
            id,
            displayName: id,
            description: "reconnect fixture",
            spritesheetPath: "spritesheet.webp",
          },
          pets: [],
          settings: {},
          currentAction: "idle",
          bubble: null,
        };
        const body = JSON.stringify(value);
        res.writeHead(200, {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        });
        res.end(body);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      const token = `token-${id}`;
      writeFileSync(
        join(runtimeDir, "runtime.json"),
        `${JSON.stringify({ port, token, pid: process.pid, startedAt: new Date().toISOString() })}\n`,
      );
      resolve({ server, port, token });
    });
  });
}

function stopFakePet(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["mcp/server.mjs"],
  stderr: "pipe",
  env: {
    ...process.env,
    MCPET_RUNTIME: join(runtimeDir, "runtime.json"),
    MCPET_URL: "",
    MCPET_TOKEN: "",
  },
});
transport.stderr?.on("data", (chunk) => process.stderr.write(chunk));

const client = new Client({ name: "mcpet-reconnect", version: "0.1.0" });

async function status() {
  const result = await client.callTool({ name: "pet_status", arguments: {} });
  if (result.isError) {
    throw new Error(result.content?.[0]?.text ?? "pet_status failed");
  }
  return result.structuredContent?.pet?.id;
}

let first = null;
let second = null;

try {
  first = await startFakePet("first");
  await client.connect(transport);

  const before = await status();
  console.log("BEFORE_RESTART", before);
  if (before !== "first") throw new Error(`expected first, got ${before}`);

  await stopFakePet(first.server);
  first = null;
  rmSync(join(runtimeDir, "runtime.json"), { force: true });

  // Simulate the app being down while its replacement starts.
  await new Promise((resolve) => setTimeout(resolve, 250));
  second = await startFakePet("second");

  const after = await status();
  console.log("AFTER_RESTART", after);
  if (after !== "second") throw new Error(`expected second, got ${after}`);

  console.log("PASS");
} catch (error) {
  console.error("FAIL", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
  if (first) await stopFakePet(first.server);
  if (second) await stopFakePet(second.server);
  rmSync(temp, { recursive: true, force: true });
}
