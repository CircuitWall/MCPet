#!/usr/bin/env node
/**
 * Integration test for autonomous idle activities.
 *
 * Launches an isolated pet with a one-second activity delay and asserts that
 * the action and bubble appear through the live control API.
 */

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TEST_DIR = join(os.tmpdir(), `jarela-pet-activity-${process.pid}`);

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

function petGeometry(status) {
  const { x, y, width, height } = status.window;
  const scale = status.settings.scale;
  const petWidth = status.pet.frame.width * scale;
  const petHeight = status.pet.frame.height * scale;
  const left = x + (width - petWidth) / 2;
  const top = y + height - petHeight;
  return {
    centerX: left + petWidth / 2,
    centerY: top + petHeight / 2,
  };
}

async function main() {
  rmSync(TEST_DIR, { recursive: true, force: true });
  mkdirSync(TEST_DIR, { recursive: true });
  writeFileSync(
    join(TEST_DIR, "config.json"),
    `${JSON.stringify(
      {
        activePetId: "claude",
        scale: 0.8,
        userStatus: {
          awayTimeoutMs: 300_000,
          welcomeBackMessage: "welcome back!",
        },
        petActions: {
          hover: {
            action: "",
            delayMs: 0,
            message: "",
          },
          approach: {
            radiusPx: 0,
            distancePx: 60,
          },
          idleActivities: [
            {
              action: "bounce",
              minDelayMs: 1_000,
              maxDelayMs: 1_000,
              when: "present",
              durationMs: 700,
              message: "idle activity",
              messageTtlMs: 2_000,
            },
          ],
          sleepSchedule: {
            enabled: false,
          },
        },
        duringAction: {
          hover: "suppress",
          approach: "cancel",
          welcomeBack: "defer",
          idleActivities: "pause",
        },
        launchUrl: "http://127.0.0.1:4312",
        openJarelaOnPetClick: true,
        openJarelaOnPetDoubleClick: false,
        openJarelaOnBubbleClick: true,
        alwaysOnTop: true,
        jarelaUrl: "http://127.0.0.1:4312",
        systemEventsEnabled: false,
        systemEventAgentId: "",
        systemEventThreadId: "",
        systemEventTypes: ["task_completed", "health_alert"],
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
      JARELA_PET_INSTANCE_LOCK: join(TEST_DIR, "instance.lock"),
    },
    stdio: "ignore",
  });

  let runtime = null;
  const originalCursor = getCursor();
  try {
    const runtimePath = join(TEST_DIR, "runtime.json");
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      await sleep(250);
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
    if (!runtime) throw new Error("activity test pet did not become healthy");

    const base = `http://127.0.0.1:${runtime.port}`;
    const headers = { authorization: `Bearer ${runtime.token}` };
    const status = async () => {
      const response = await fetch(`${base}/api/status`, { headers });
      if (!response.ok) throw new Error(`status HTTP ${response.status}`);
      return response.json();
    };

    // Resting the cursor on the pet must not pause activities when hover is
    // disabled in this test config.
    const geometry = petGeometry(await status());
    setCursor(geometry.centerX, geometry.centerY);

    let seen = null;
    const activityDeadline = Date.now() + 8_000;
    while (Date.now() < activityDeadline) {
      const value = await status();
      if (
        value.currentAction === "bounce" &&
        value.bubble === "idle activity"
      ) {
        seen = value;
        break;
      }
      await sleep(100);
    }

    assert.ok(seen, "idle activity did not play");
    console.log(
      `PASS idle activity (action=${seen.currentAction} bubble='${seen.bubble}')`,
    );

    // Saving settings rewrites the grouped config shape.
    const scaleResponse = await fetch(`${base}/api/scale`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ scale: 0.9 }),
    });
    assert.equal(scaleResponse.ok, true, "scale update failed");
    await sleep(250);
    const saved = JSON.parse(
      readFileSync(join(TEST_DIR, "config.json"), "utf8"),
    );
    assert.equal(saved.scale, 0.9);
    assert.equal(saved.userStatus.awayTimeoutMs, 300_000);
    assert.equal(saved.userStatus.welcomeBackMessage, "welcome back!");
    assert.equal(saved.petActions.hover.action, "");
    assert.equal(saved.petActions.approach.radiusPx, 0);
    assert.equal(saved.petActions.idleActivities[0].action, "bounce");
    assert.equal(saved.petActions.sleepSchedule.enabled, false);
    assert.equal(saved.duringAction.welcomeBack, "defer");
    assert.equal(saved.awayTimeoutMs, undefined);
    console.log("PASS grouped settings round-trip");

    console.log("activity integration: all checks passed");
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
        // Already gone.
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
  }
}

main().catch((error) => {
  console.error("activity integration: FAILED");
  console.error(error);
  process.exit(1);
});
