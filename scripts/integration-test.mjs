#!/usr/bin/env node
/**
 * Windows integration tests for the pet's mouse/presence behavior.
 *
 * Launches a separate built app with its own userData and lock file, drives
 * the system cursor, and asserts through the live control API.
 *
 * Run with: npm run test:integration
 */

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TEST_DIR = join(os.tmpdir(), `mcpet-integration-${process.pid}`);
const RUNTIME_WAIT_MS = 20_000;

if (process.platform !== "win32") {
  console.log("integration: skipped (Windows-only cursor automation)");
  process.exit(0);
}

function powershell(command) {
  return execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", command],
    { encoding: "utf8", windowsHide: true },
  );
}

function getCursor() {
  const output = powershell(
    "Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.Cursor]::Position; Write-Output ('{0},{1}' -f $p.X,$p.Y)",
  );
  const [x, y] = output.trim().split(",").map(Number);
  return { x, y };
}

function setCursor(x, y) {
  powershell(
    `Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(${Math.round(x)},${Math.round(y)})`,
  );
}

// SetCursorPos moves the pointer but does not reliably reset the OS idle
// clock. Inject a real relative mouse event when "user activity" matters.
function nudgeMouse(dx = 8, dy = 8) {
  powershell(
    `Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, System.UIntPtr dwExtraInfo);' -Name Mouse -Namespace Win32; [Win32.Mouse]::mouse_event(1, ${dx}, ${dy}, 0, [UIntPtr]::Zero)`,
  );
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(label, fn, timeoutMs, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label} (last=${JSON.stringify(last)})`);
}

/**
 * Local receiver for the pet's outbound webhook. Collects every JSON POST so
 * the test can assert the configured template rendered correctly.
 */
function startWebhookReceiver() {
  const events = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      let parsed = null;
      try {
        parsed = JSON.parse(body);
      } catch {
        // Recorded below as malformed.
      }
      events.push({
        url: req.url,
        contentType: req.headers["content-type"],
        body: parsed,
        raw: parsed ? undefined : body,
      });
      res.writeHead(202, { "content-type": "application/json" });
      res.end(JSON.stringify({ accepted: true, routed: true, duplicate: false }));
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        server,
        events,
        url: `http://127.0.0.1:${port}/hook`,
      });
    });
  });
}

function petGeometry(status) {
  const { x, y, width, height } = status.window;
  const scale = status.settings.scale;
  const petWidth = status.pet.frame.width * scale;
  const petHeight = status.pet.frame.height * scale;
  const left = x + (width - petWidth) / 2;
  const top = y + height - petHeight;
  return {
    left,
    top,
    width: petWidth,
    height: petHeight,
    centerX: left + petWidth / 2,
    centerY: top + petHeight / 2,
  };
}

function windowDistance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

async function main() {
  rmSync(TEST_DIR, { recursive: true, force: true });
  mkdirSync(TEST_DIR, { recursive: true });
  const webhook = await startWebhookReceiver();
  writeFileSync(
    join(TEST_DIR, "config.json"),
    `${JSON.stringify(
      {
        activePetId: "claude",
        scale: 0.8,
        awayTimeoutMs: 4_000,
        welcomeBackMessage: "integration welcome",
        hoverAction: "jumping",
        hoverDelayMs: 800,
        hoverMessage: "integration boing",
        approachRadiusPx: 1500,
        approachDistancePx: 1500,
        approachCooldownMs: 0,
        duringAction: {
          hover: "queue",
          approach: "cancel",
          welcomeBack: "defer",
          idleActivities: "pause",
        },
        webhook: {
          enabled: true,
          url: webhook.url,
          events: {
            userInput: {
              enabled: true,
              minIntervalMs: 1_000,
              template: {
                type: "mcpet.user_input",
                role: "system",
                id: "{{id}}",
                data: {
                  at: "{{at}}",
                  state: "{{state}}",
                  idle_for_ms: "{{idleForMs}}",
                },
              },
            },
            userPresence: {
              enabled: true,
              minIntervalMs: 1_000,
              template: {
                type: "mcpet.user_presence",
                role: "system",
                id: "{{id}}",
                data: {
                  state: "{{state}}",
                  previous: "{{previousState}}",
                  present: "{{present}}",
                  away_for_ms: "{{awayForMs}}",
                  at: "{{at}}",
                },
              },
            },
          },
        },
        petActions: {
          sleepSchedule: { enabled: false },
        },
        alwaysOnTop: true,
        server: { url: "http://127.0.0.1:4312" },
        agentEvents: { enabled: false },
      },
      null,
      2,
    )}\n`,
  );

  const require = createRequire(import.meta.url);
  const electronBinary = require("electron");
  const child = spawn(electronBinary, [".", `--user-data-dir=${TEST_DIR}`], {
    cwd: ROOT,
    env: {
      ...process.env,
      MCPET_INSTANCE_LOCK: join(TEST_DIR, "instance.lock"),
    },
    stdio: "ignore",
  });

  const originalCursor = getCursor();
  let runtime = null;

  try {
    const runtimePath = join(TEST_DIR, "runtime.json");
    const deadline = Date.now() + RUNTIME_WAIT_MS;
    while (Date.now() < deadline) {
      await sleep(250);
      if (!isAlive(child.pid)) {
        throw new Error("test pet exited during startup");
      }
      try {
        const candidate = JSON.parse(readFileSync(runtimePath, "utf8"));
        if (candidate.pid !== child.pid) continue;
        const response = await fetch(
          `http://127.0.0.1:${candidate.port}/api/health`,
          { signal: AbortSignal.timeout(1_000) },
        );
        if (response.ok) {
          runtime = candidate;
          break;
        }
      } catch {
        // Still booting.
      }
    }
    if (!runtime) throw new Error("test pet did not become healthy");

    const base = `http://127.0.0.1:${runtime.port}`;
    const headers = {
      authorization: `Bearer ${runtime.token}`,
      "content-type": "application/json",
    };
    const status = async () => {
      const response = await fetch(`${base}/api/status`, { headers });
      if (!response.ok) throw new Error(`status HTTP ${response.status}`);
      return response.json();
    };
    const post = async (path, body) => {
      const response = await fetch(`${base}${path}`, {
        method: "POST",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok || data.ok === false) {
        throw new Error(`${path} failed: ${data.error ?? response.status}`);
      }
      return data;
    };

    setCursor(10, 10);
    nudgeMouse();
    await sleep(400);

    const initial = await status();
    assert.equal(initial.pet.id, "claude");
    assert.equal(initial.userStatus.atComputer, true);
    assert.ok(["active", "idle"].includes(initial.userStatus.state));
    // Window-health fields back the anti-vanish guardrails.
    assert.equal(initial.window.visible, true);
    assert.equal(initial.window.minimized, false);
    assert.equal(initial.window.onScreen, true);
    assert.equal(initial.window.alwaysOnTop, initial.settings.alwaysOnTop);
    const pet = petGeometry(initial);
    console.log(
      `running: pid=${runtime.pid} pet=${initial.pet.id} center=${Math.round(pet.centerX)},${Math.round(pet.centerY)}`,
    );

    const mcpTransport = new StdioClientTransport({
      command: process.execPath,
      args: ["mcp/server.mjs"],
      env: {
        ...process.env,
        MCPET_URL: base,
        MCPET_TOKEN: runtime.token,
      },
      stderr: "pipe",
    });
    const mcp = new Client({ name: "integration-mcp", version: "0.1.0" });
    try {
      await mcp.connect(mcpTransport);
      const result = await mcp.callTool({
        name: "pet_status",
        arguments: {},
      });
      const userStatus = result.structuredContent?.userStatus;
      assert.ok(userStatus, "pet_status is missing userStatus");
      assert.equal(typeof userStatus.atComputer, "boolean");
      assert.ok(["active", "idle", "away"].includes(userStatus.state));
      console.log("PASS MCP pet_status reports userStatus");
    } finally {
      await Promise.race([mcp.close(), sleep(2_000)]).catch(() => {});
    }

    // 1. Hover plays the jump and the configured message.
    setCursor(pet.centerX, pet.centerY);
    const hovered = await waitFor(
      "hover jump",
      async () => {
        const value = await status();
        return value.currentAction === "jumping" ? value : null;
      },
      3_000,
    );
    assert.equal(hovered.bubble, "integration boing");
    console.log("PASS hover jump + message");
    await waitFor(
      "hover action to settle",
      async () => {
        const value = await status();
        return value.currentAction === "idle" ? value : null;
      },
      2_000,
    );
    setCursor(10, 10);
    await sleep(400);

    // 2. Proximity creeps toward the cursor and returns home.
    const before = await status();
    const startWindow = before.window;
    const approachPet = petGeometry(before);
    setCursor(approachPet.centerX - 400, approachPet.centerY);
    const moved = await waitFor(
      "approach movement",
      async () => {
        const value = await status();
        return windowDistance(value.window, startWindow) >= 100
          ? value.window
          : null;
      },
      5_000,
    );
    const maxMoved = windowDistance(moved, startWindow);
    assert.ok(maxMoved >= 100, `approach moved only ${maxMoved}px`);
    await waitFor(
      "approach return",
      async () => {
        const value = await status();
        return windowDistance(value.window, startWindow) <= 5
          ? value.window
          : null;
      },
      5_000,
    );
    console.log(
      `PASS approach creep + return (moved at least ${Math.round(maxMoved)}px)`,
    );

    // 2b. Moving the cursor while still inside the radius re-arms the creep.
    const secondStart = (await status()).window;
    setCursor(approachPet.centerX - 250, approachPet.centerY);
    await waitFor(
      "second approach movement",
      async () => {
        const value = await status();
        return windowDistance(value.window, secondStart) >= 100
          ? value.window
          : null;
      },
      5_000,
    );
    await waitFor(
      "second approach return",
      async () => {
        const value = await status();
        return windowDistance(value.window, secondStart) <= 5
          ? value.window
          : null;
      },
      5_000,
    );
    console.log("PASS approach re-arms after cursor movement");

    // 2c. A far cursor produces a long creep and still returns home.
    const longStart = (await status()).window;
    setCursor(approachPet.centerX - 900, approachPet.centerY);
    const longMoved = await waitFor(
      "long approach movement",
      async () => {
        const value = await status();
        return windowDistance(value.window, longStart) >= 400
          ? value.window
          : null;
      },
      9_000,
    );
    const longDistance = windowDistance(longMoved, longStart);
    await waitFor(
      "long approach return",
      async () => {
        const value = await status();
        return windowDistance(value.window, longStart) <= 5
          ? value.window
          : null;
      },
      6_000,
    );
    console.log(
      `PASS long creep + return (moved at least ${Math.round(longDistance)}px)`,
    );
    setCursor(10, 10);
    await sleep(500);

    // 2d. Moving the cursor during a creep scares the pet back home.
    const scareStart = (await status()).window;
    setCursor(approachPet.centerX - 400, approachPet.centerY);
    await waitFor(
      "scare approach start",
      async () => {
        const value = await status();
        return windowDistance(value.window, scareStart) >= 100
          ? value.window
          : null;
      },
      5_000,
    );
    setCursor(approachPet.centerX - 900, approachPet.centerY);
    await waitFor(
      "scared retreat",
      async () => {
        const value = await status();
        return windowDistance(value.window, scareStart) <= 5
          ? value.window
          : null;
      },
      5_000,
    );
    await sleep(300);
    const stayedHome = await status();
    assert.ok(
      windowDistance(stayedHome.window, scareStart) <= 5,
      "pet did not stay home after being startled",
    );
    console.log("PASS moving cursor scares the pet back home");
    setCursor(10, 10);
    await sleep(500);

    // 2e. Landing on the pet during an approach hands over to hover.
    setCursor(approachPet.centerX - 400, approachPet.centerY);
    await waitFor(
      "approach before hover takeover",
      async () => {
        const value = await status();
        return windowDistance(value.window, scareStart) >= 60
          ? value.window
          : null;
      },
      5_000,
    );
    let hoveredAfterApproach = null;
    const chaseDeadline = Date.now() + 4_000;
    while (Date.now() < chaseDeadline) {
      const value = await status();
      if (
        value.currentAction === "jumping" &&
        value.bubble === "integration boing"
      ) {
        hoveredAfterApproach = value;
        break;
      }
      const livePet = petGeometry(value);
      setCursor(livePet.centerX, livePet.centerY);
      await sleep(120);
    }
    assert.ok(hoveredAfterApproach, "hover did not take over from approach");
    console.log("PASS hover takes over from an active approach");
    setCursor(10, 10);
    await sleep(500);

    // 3. Away detection and the configured welcome-back message.
    const awayStatus = await waitFor(
      "away state",
      async () => {
        const value = await status();
        return value.userStatus.away ? value : null;
      },
      10_000,
      200,
    );
    assert.equal(awayStatus.userStatus.atComputer, false);
    assert.equal(awayStatus.userStatus.state, "away");
    setCursor(20, 20);
    nudgeMouse();
    const samples = [];
    const traceStart = Date.now();
    let returned = null;
    const returnDeadline = Date.now() + 3_000;
    while (Date.now() < returnDeadline) {
      const value = await status();
      samples.push({
        t: Date.now() - traceStart,
        away: value.userStatus.away,
        idleFor: value.userStatus.idleForMs,
        action: value.currentAction,
        bubble: value.bubble,
        look: value.lookAngle,
      });
      if (!value.userStatus.away && value.currentAction === "waving") {
        returned = value;
        break;
      }
      await sleep(100);
    }
    if (!returned) {
      console.log("return trace:", JSON.stringify(samples, null, 2));
      throw new Error("return reaction did not appear");
    }
    assert.equal(returned.bubble, "integration welcome");
    console.log("PASS away detection + welcome back");

    // The input that ends an away period is reported as the presence return
    // plus a user input event, and that input event carries the idle span
    // that just ended. Both deliveries were posted by the return above.

    // 2f. The webhook integration posts presence transitions and user input.
    const webhookDeadline = Date.now() + 5_000;
    let awayEvent = null;
    let returnEvent = null;
    let inputEvent = null;
    while (Date.now() < webhookDeadline) {
      const posts = webhook.events.filter(
        (entry) => entry.body && typeof entry.body === "object",
      );
      awayEvent =
        awayEvent ??
        posts.find(
          (entry) =>
            entry.body.type === "mcpet.user_presence" &&
            entry.body.data?.state === "away",
        );
      returnEvent =
        returnEvent ??
        posts.find(
          (entry) =>
            entry.body.type === "mcpet.user_presence" &&
            entry.body.data?.state !== "away" &&
            entry.body.data?.previous === "away",
        );
      inputEvent =
        inputEvent ??
        posts.find((entry) => entry.body.type === "mcpet.user_input");
      if (awayEvent && returnEvent && inputEvent) break;
      await sleep(100);
    }
    assert.ok(awayEvent, "webhook did not receive the away presence event");
    assert.ok(returnEvent, "webhook did not receive the return presence event");
    assert.ok(inputEvent, "webhook did not receive a user input event");
    assert.equal(awayEvent.contentType, "application/json");
    assert.equal(inputEvent.contentType, "application/json");
    assert.equal(
      typeof inputEvent.body.data.idle_for_ms,
      "number",
      "a whole-string placeholder should keep its JSON number type",
    );
    assert.ok(
      inputEvent.body.data.idle_for_ms >= 4_000,
      "user input should report the idle span that just ended",
    );
    assert.equal(typeof returnEvent.body.data.present, "boolean");
    assert.ok(inputEvent.body.id, "webhook delivery id is missing");
    assert.notEqual(awayEvent.body.id, inputEvent.body.id);
    console.log("PASS webhook presence + input events");

    // 3. A hover that arrives during an action is queued (duringAction.hover).
    setCursor(10, 10);
    await sleep(400);
    const actionPet = petGeometry(await status());
    await post("/api/act", { action_id: "waving", duration_ms: 4_000 });
    setCursor(actionPet.centerX, actionPet.centerY);
    await sleep(1_500);
    const duringAction = await status();
    assert.equal(
      duringAction.currentAction,
      "waving",
      "hover replaced the running action despite queue policy",
    );
    const queuedHover = await waitFor(
      "queued hover after action",
      async () => {
        const value = await status();
        return value.currentAction === "jumping" &&
          value.bubble === "integration boing"
          ? value
          : null;
      },
      6_000,
    );
    assert.ok(queuedHover);
    console.log("PASS hover queues until the running action ends");
    setCursor(10, 10);
    await sleep(500);

    // 4. Sleep frames can be declared as x/y atlas cells in pet.json.
    const actionsResponse = await fetch(`${base}/api/actions`, { headers });
    assert.equal(actionsResponse.ok, true, "actions request failed");
    const actionsPayload = await actionsResponse.json();
    const sleepAction = actionsPayload.actions.find(
      (action) => action.id === "sleep",
    );
    assert.ok(sleepAction, "sleep action is missing from the catalog");
    assert.deepEqual(
      sleepAction.sprite_indices,
      [49, 53],
      "sleep x/y cells resolved to the wrong sprite indices",
    );
    await post("/api/act", { action_id: "sleep" });
    const sleeping = await waitFor(
      "sleep action",
      async () => {
        const value = await status();
        return value.currentAction === "sleep" ? value : null;
      },
      2_000,
    );
    assert.equal(sleeping.currentAction, "sleep");
    console.log("PASS sleep action from x/y frames");

    await post("/api/stop");
    console.log("integration: all checks passed");
  } finally {
    try {
      setCursor(originalCursor.x, originalCursor.y);
    } catch {
      // Best-effort cursor restore.
    }
    if (child.pid) {
      try {
        execFileSync(
          "taskkill",
          ["/PID", String(child.pid), "/T", "/F"],
          { stdio: "ignore", windowsHide: true },
        );
      } catch {
        // The app may already be gone.
      }
      const exitDeadline = Date.now() + 5_000;
      while (isAlive(child.pid) && Date.now() < exitDeadline) {
        await sleep(100);
      }
    }

    let removed = false;
    for (let attempt = 0; attempt < 10 && !removed; attempt += 1) {
      try {
        rmSync(TEST_DIR, { recursive: true, force: true });
        removed = true;
      } catch {
        await sleep(200);
      }
    }
    if (!removed) {
      console.warn(`integration: could not remove ${TEST_DIR} yet`);
    }
    webhook.server.close();
  }
}

main().catch((error) => {
  console.error("integration: FAILED");
  console.error(error);
  process.exit(1);
});
