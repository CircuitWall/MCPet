#!/usr/bin/env node
/**
 * Build the latest code and deploy it to this host as an installed app.
 *
 * "Deploy" means: typecheck, rebuild out/, stop the running pet, install a
 * self-contained copy under the user's Programs folder (Electron runtime,
 * bundled app, MCP bridge, and its production dependencies), refresh the
 * Start Menu shortcut, and launch the installed copy. The installed app does
 * not read from the repository.
 */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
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
  return join(appDataDir(), "mcpet");
}

function runtimePath() {
  return join(petDataDir(), "runtime.json");
}

function lockPath() {
  return join(petDataDir(), "instance.lock");
}

/** Per-user application directory, independent of the repository checkout. */
function installDir() {
  if (process.platform === "win32") {
    return join(
      process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"),
      "Programs",
      "MCPet",
    );
  }
  if (process.platform === "darwin") {
    return join(homedir(), "Applications", "MCPet");
  }
  return join(
    process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"),
    "mcpet",
  );
}

function runtimeBinary(install) {
  if (process.platform === "win32") return join(install, "electron.exe");
  if (process.platform === "darwin") {
    return join(install, "Electron.app", "Contents", "MacOS", "Electron");
  }
  return join(install, "electron");
}

/**
 * Where Electron looks for the packaged app: <install>/resources/app, or
 * inside the bundle on macOS, where it ignores a sibling resources folder.
 */
function appResourcesDir(install) {
  if (process.platform === "darwin") {
    return join(install, "Electron.app", "Contents", "Resources", "app");
  }
  return join(install, "resources", "app");
}

/**
 * Copy the Electron runtime once per version. Leaving it in place keeps
 * repeat deploys fast and preserves the shortcut target.
 */
function syncRuntime(install, electronDist) {
  const versionPath = join(electronDist, "version");
  const installedVersionPath = join(install, "version");
  const sameRuntime =
    existsSync(runtimeBinary(install)) &&
    existsSync(installedVersionPath) &&
    readFileSync(installedVersionPath, "utf8").trim() ===
      readFileSync(versionPath, "utf8").trim();
  if (sameRuntime) return;

  console.log("deploy: installing the Electron runtime");
  rmSync(install, { recursive: true, force: true });
  mkdirSync(install, { recursive: true });
  if (process.platform === "win32") {
    cpSync(electronDist, install, { recursive: true });
  } else {
    // cpSync rewrites the macOS framework's relative symlinks as absolute
    // paths into node_modules, which breaks the bundle (helpers cannot find
    // icudtl.dat) and ties the install to this checkout. cp -R keeps them.
    const result = spawnSync("cp", ["-R", `${electronDist}/.`, install], {
      stdio: "inherit",
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`failed to copy the Electron runtime (${result.status})`);
    }
  }
}

/**
 * Refresh the app bundle under the runtime's app directory. Electron loads that directory
 * as the packaged app, so it must carry the built output, the MCP bridge, the
 * project config, and the bridge's runtime dependencies.
 */
function syncApp(install) {
  const appDir = appResourcesDir(install);
  rmSync(appDir, { recursive: true, force: true });
  mkdirSync(appDir, { recursive: true });

  cpSync(join(ROOT, "out"), join(appDir, "out"), { recursive: true });
  cpSync(join(ROOT, "mcp"), join(appDir, "mcp"), { recursive: true });

  const projectConfig = join(ROOT, "mcpet.config.json");
  if (existsSync(projectConfig)) {
    cpSync(projectConfig, join(appDir, "mcpet.config.json"));
  }

  const packageJson = JSON.parse(
    readFileSync(join(ROOT, "package.json"), "utf8"),
  );
  writeFileSync(
    join(appDir, "package.json"),
    `${JSON.stringify(
      {
        name: packageJson.name,
        productName: "MCPet",
        version: packageJson.version,
        main: "out/main/index.js",
      },
      null,
      2,
    )}\n`,
  );

  copyProductionDependencies(appDir);
}

/**
 * The stdio MCP bridge is plain Node and imports its dependencies at runtime,
 * unlike the bundled Electron app. Copy the production package tree so the
 * host can start `mcp/server.mjs` inside that app directory.
 */
function copyProductionDependencies(appDir) {
  const npmArgs = ["ls", "--omit=dev", "--all", "--parseable"];
  const result =
    process.platform === "win32"
      ? spawnSync(
          process.env.ComSpec ?? "cmd.exe",
          ["/d", "/s", "/c", `npm ${npmArgs.join(" ")}`],
          {
            cwd: ROOT,
            encoding: "utf8",
            windowsHide: true,
            maxBuffer: 16 * 1024 * 1024,
          },
        )
      : spawnSync("npm", npmArgs, {
          cwd: ROOT,
          encoding: "utf8",
          maxBuffer: 16 * 1024 * 1024,
        });

  if (result.error) throw result.error;
  const lines = (result.stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (result.status !== 0 && lines.length === 0) {
    throw new Error("failed to list production dependencies");
  }

  const copied = [];
  for (const line of lines) {
    const rel = relative(ROOT, line);
    if (!rel.startsWith(`node_modules${sep}`)) continue;
    // A package copy already carries its nested node_modules.
    if (copied.some((root) => rel === root || rel.startsWith(`${root}${sep}`))) {
      continue;
    }
    const destination = join(appDir, rel);
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(line, destination, { recursive: true });
    copied.push(rel);
  }
  console.log(`deploy: copied ${copied.length} runtime packages for the MCP bridge`);
}

/** The pet whose idle frame should represent the app in the launcher. */
function launcherPetId() {
  const userConfig = readJson(join(petDataDir(), "config.json"));
  const projectConfig = readJson(join(ROOT, "mcpet.config.json"));
  for (const candidate of [
    userConfig?.activePetId,
    projectConfig?.defaultPet,
    "placeholder",
  ]) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return "placeholder";
}

function generateLauncherIcon(install, electronBinary) {
  if (process.platform !== "win32") return false;

  const petsDir = join(appResourcesDir(install), "out", "renderer", "pets");
  let petId = launcherPetId();
  if (!existsSync(join(petsDir, petId, "pet.json"))) petId = "placeholder";
  if (!existsSync(join(petsDir, petId, "pet.json"))) {
    console.warn("deploy: no pet manifest found; keeping the default icon");
    return false;
  }

  console.log(`deploy: drawing the launcher icon from pet "${petId}"`);
  const result = spawnSync(
    electronBinary,
    [
      join(ROOT, "scripts", "make-pet-icon.mjs"),
      join(install, "mcpet.ico"),
      petsDir,
      petId,
    ],
    { cwd: ROOT, stdio: "inherit" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`failed to generate the launcher icon (${result.status})`);
  }
  return true;
}

/** Per-user Start Menu entry; launchers and Start search index it. */
function syncLauncherShortcut(install) {
  if (process.platform !== "win32") return null;

  const programsDir = join(
    process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"),
    "Microsoft",
    "Windows",
    "Start Menu",
    "Programs",
  );
  const shortcutPath = join(programsDir, "MCPet.lnk");
  const target = join(install, "electron.exe");
  const icon = join(install, "mcpet.ico");
  const iconSource = existsSync(icon) ? icon : target;

  mkdirSync(programsDir, { recursive: true });
  const quote = (value) => `'${value.replace(/'/g, "''")}'`;
  const script = [
    "$shell = New-Object -ComObject WScript.Shell",
    `$shortcut = $shell.CreateShortcut(${quote(shortcutPath)})`,
    `$shortcut.TargetPath = ${quote(target)}`,
    `$shortcut.WorkingDirectory = ${quote(install)}`,
    `$shortcut.IconLocation = ${quote(`${iconSource},0`)}`,
    "$shortcut.Description = 'MCPet desktop pet'",
    "$shortcut.Save()",
  ].join("; ");

  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { stdio: "inherit" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`failed to update the Start Menu shortcut (${result.status})`);
  }
  return shortcutPath;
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
    return /electron|mcpet/i.test(output);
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
  const electronDist = join(dirname(require.resolve("electron")), "dist");
  if (!existsSync(electronDist)) {
    console.error("deploy: cannot locate the Electron distribution");
    process.exit(1);
  }

  const install = installDir();
  console.log(`deploy: installing into ${install}`);
  syncRuntime(install, electronDist);
  syncApp(install);
  generateLauncherIcon(install, electronBinary);
  const shortcut = syncLauncherShortcut(install);

  console.log("deploy: starting the installed pet");
  // A dev shell can carry electron-vite overrides that would make the
  // installed copy load repository sources or run as plain Node.
  const childEnvironment = { ...process.env };
  delete childEnvironment.ELECTRON_RENDERER_URL;
  delete childEnvironment.ELECTRON_RUN_AS_NODE;
  const child = spawn(runtimeBinary(install), [], {
    cwd: install,
    detached: true,
    stdio: "ignore",
    env: childEnvironment,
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

  console.log(`deploy: installed into ${install}`);
  if (shortcut) console.log(`deploy: launcher shortcut ${shortcut}`);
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
