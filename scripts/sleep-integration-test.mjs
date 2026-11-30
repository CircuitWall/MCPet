#!/usr/bin/env node
/**
 * Integration test for the scheduled sleep window.
 *
 * Launches an isolated pet with a sleep window covering the current local
 * time. Asserts that it sleeps automatically, wakes when dragged, and returns
 * to sleep after idling.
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
const TEST_DIR = join(os.tmpdir(), `jarela-pet-sleep-${process.pid}`);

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

function dragMouse(x, y, dx, dy) {
  powershell(
    `Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, System.UIntPtr dwExtraInfo);' -Name Mouse -Namespace Win32; [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(${Math.round(x)},${Math.round(y)}); Start-Sleep -Milliseconds 200; [Win32.Mouse]::mouse_event(2,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 150; [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(${Math.round(x + dx)},${Math.round(y + dy)}); Start-Sleep -Milliseconds 150; [Win32.Mouse]::mouse_event(4,0,0,0,[UIntPtr]::Zero)`,
  );
}

function clock(date) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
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

function windowDistance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

async function waitFor(label, fn, timeoutMs, intervalMs = 200) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label} (last=${JSON.stringify(last)})`);
}

async function main() {
  rmSync(TEST_DIR, { recursive: true, force: true });
  mkdirSync(TEST_DIR, { recursive: true });

  const now = new Date();
  const start = new Date(now.getTime() - 60 * 60_000);
  const end = new Date(now.getTime() + 60 * 60_000);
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
          hover: { action: "", delayMs: 0, message: "" },
          approach: { radiusPx: 0, distancePx: 60 },
          idleActivities: [],
          sleepSchedule: {
            enabled: true,
            start: clock(start),
            end: clock(end),
            resleepAfterMs: 1_000,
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

  const originalCursor = getCursor();
  let runtime = null;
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
    if (!runtime) throw new Error("sleep test pet did not become healthy");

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

    const sleeping = await waitFor(
      "scheduled sleep",
      async () => {
        const value = await status();
        return value.currentAction === "sleep" ? value : null;
      },
      15_000,
    );
    console.log("PASS scheduled sleep window");

    const before = sleeping.window;
    const pet = petGeometry(sleeping);
    setCursor(pet.centerX, pet.centerY);
    await sleep(300);
    dragMouse(pet.centerX, pet.centerY, 48, -32);

    const awake = await waitFor(
      "wake on move",
      async () => {
        const value = await status();
        return value.currentAction !== "sleep" ? value : null;
      },
      3_000,
      100,
    );
    const moved = windowDistance(awake.window, before);
    assert.ok(moved >= 10, `pet window moved only ${moved}px`);
    console.log(`PASS move wakes the pet (window moved ${Math.round(moved)}px)`);

    const resleeping = await waitFor(
      "re-sleep after idling",
      async () => {
        const value = await status();
        return value.currentAction === "sleep" ? value : null;
      },
      12_000,
    );
    assert.ok(resleeping);
    console.log("PASS pet returns to sleep after idling");

    console.log("sleep integration: all checks passed");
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
  console.error("sleep integration: FAILED");
  console.error(error);
  process.exit(1);
});
