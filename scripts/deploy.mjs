#!/usr/bin/env node
/**
 * Build the latest code, replace the running pet, and start it again.
 *
 * This project runs from the repository (electron-vite output), so "deploy"
 * means: typecheck, rebuild out/, stop the running Electron instance, and
 * launch the freshly built app detached.
 */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

function isWsl() {
  if (process.platform !== "linux") return false;
  if (process.env.WSL_DISTRO_NAME) return true;
  try {
    return /microsoft/i.test(readFileSync("/proc/version", "utf8"));
  } catch {
    return false;
  }
}

/**
 * node_modules is installed by the Windows toolchain. Running typecheck or
 * Electron from WSL would pick platform-specific TypeScript/Electron binaries
 * that were never installed, so hand the whole deploy back to Windows.
 */
function delegateToWindows() {
  console.log(
    "deploy: WSL detected; restarting through the Windows Node/npm toolchain",
  );
  let windowsRoot;
  try {
    windowsRoot = execFileSync("wslpath", ["-w", ROOT], {
      encoding: "utf8",
    }).trim();
  } catch {
    console.error(
      "deploy: could not translate the repo path; run `npm run deploy` from Windows instead",
    );
    process.exit(1);
  }

  // WSL may not put Windows System32 on PATH, and cmd.exe mangles quoted
  // `cd /d` paths through interop. PowerShell handles both cleanly.
  const powershell =
    [
      "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
      "powershell.exe",
    ].find((candidate) =>
      candidate.startsWith("/") ? existsSync(candidate) : true,
    ) ?? "powershell.exe";
  const escapedRoot = windowsRoot.replace(/'/g, "''");
  const result = spawnSync(
    powershell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Set-Location -LiteralPath '${escapedRoot}'; npm run deploy; exit $LASTEXITCODE`,
    ],
    { stdio: "inherit" },
  );
  if (result.error) {
    console.error(`deploy: Windows handoff failed: ${result.error.message}`);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const RUNTIME_WAIT_MS = 20_000;
const STOP_WAIT_MS = 5_000;

function appDataDir() {
  if (process.platform === "win32") {
    return process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
  }
  if (process.platform === "darwin") {
    return join(homedir(), "Library", "Application Support");
  }
  return process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
}

function petDataDir() {
  return join(appDataDir(), "jarela-pet");
}

function runtimePath() {
  return join(petDataDir(), "runtime.json");
}

function lockPath() {
  return join(petDataDir(), "instance.lock");
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function readLockOwner() {
  try {
    const owner = Number.parseInt(readFileSync(lockPath(), "utf8").trim(), 10);
    return Number.isInteger(owner) && owner > 0 ? owner : null;
  } catch {
    return null;
  }
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function isPetProcess(pid) {
  try {
    if (process.platform === "win32") {
      const output = execFileSync(
        "tasklist",
        ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"],
        { encoding: "utf8" },
      );
      return /electron\.exe/i.test(output);
    }
    const output = execFileSync("ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf8",
    });
    return /electron|jarela-pet/i.test(output);
  } catch {
    return false;
  }
}

function runNpm(script) {
  const result =
    process.platform === "win32"
      ? spawnSync(
          process.env.ComSpec ?? "cmd.exe",
          ["/d", "/s", "/c", `npm run ${script}`],
          { cwd: ROOT, stdio: "inherit" },
        )
      : spawnSync("npm", ["run", script], { cwd: ROOT, stdio: "inherit" });

  if (result.error) {
    console.error(`deploy: failed to run npm: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`deploy: npm run ${script} failed`);
    process.exit(result.status ?? 1);
  }
}

async function waitForExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await sleep(100);
  }
  return !isAlive(pid);
}

async function stopPet(pid) {
  if (!isAlive(pid)) return;
  if (!isPetProcess(pid)) {
    console.log(`deploy: skipping pid ${pid} (not an Electron pet process)`);
    return;
  }

  console.log(`deploy: stopping pet pid ${pid}`);
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
    });
  } else {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }

  if (!(await waitForExit(pid, STOP_WAIT_MS)) && process.platform !== "win32") {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
    await waitForExit(pid, 1_000);
  }
}

async function main() {
  console.log("deploy: typechecking");
  runNpm("typecheck");
  console.log("deploy: building out/");
  runNpm("build");

  const runtimePid = readJson(runtimePath())?.pid;
  const lockOwner = readLockOwner();
  const targets = new Set(
    [runtimePid, lockOwner].filter((pid) => Number.isInteger(pid) && pid > 0),
  );

  for (const pid of targets) {
    await stopPet(pid);
  }

  // Clean up files owned by processes that are no longer running, or whose
  // PID was reused by something that is not an Electron pet.
  if (runtimePid && !isAlive(runtimePid)) rmSync(runtimePath(), { force: true });
  if (
    lockOwner &&
    (!isAlive(lockOwner) || !isPetProcess(lockOwner))
  ) {
    rmSync(lockPath(), { force: true });
  }

  const require = createRequire(import.meta.url);
  const electronBinary = require("electron");
  if (typeof electronBinary !== "string" || !existsSync(electronBinary)) {
    console.error("deploy: cannot locate the Electron binary");
    process.exit(1);
  }

  console.log("deploy: starting pet");
  const child = spawn(electronBinary, ["."], {
    cwd: ROOT,
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.unref();

  const deadline = Date.now() + RUNTIME_WAIT_MS;
  let runtime = null;
  while (Date.now() < deadline) {
    await sleep(250);
    if (!isAlive(child.pid)) {
      console.error(
        "deploy: the new instance exited; another pet instance may still be running",
      );
      process.exit(1);
    }
    const candidate = readJson(runtimePath());
    if (candidate?.pid !== child.pid) continue;
    try {
      const response = await fetch(
        `http://127.0.0.1:${candidate.port}/api/health`,
        { signal: AbortSignal.timeout(2_000) },
      );
      if (response.ok) {
        runtime = candidate;
        break;
      }
    } catch {
      // The API may still be starting.
    }
  }

  if (!runtime) {
    console.error("deploy: the pet did not become healthy in time");
    process.exit(1);
  }

  let status = null;
  try {
    const response = await fetch(
      `http://127.0.0.1:${runtime.port}/api/status`,
      {
        headers: { authorization: `Bearer ${runtime.token}` },
        signal: AbortSignal.timeout(2_000),
      },
    );
    status = await response.json();
  } catch {
    // Health already passed; status is informational.
  }

  console.log(
    `deploy: running pid=${runtime.pid} port=${runtime.port}` +
      (status?.pet?.id ? ` pet=${status.pet.id}` : "") +
      (status?.userStatus
        ? ` userStatus=${status.userStatus.state}`
        : ""),
  );
}

if (isWsl()) {
  delegateToWindows();
} else {
  main().catch((error) => {
    console.error("deploy:", error?.message ?? error);
    process.exit(1);
  });
}
