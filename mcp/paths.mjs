import { join } from "node:path";
import os from "node:os";

/**
 * Where the pet app keeps its per-user files. Shared by the stdio bridge, the
 * CLI, and the doctor script so they all agree with Electron's `userData`.
 *
 * Every function takes optional `platform`, `env`, and `home` so it can be
 * tested without touching the real machine.
 */

function resolveContext(options = {}) {
  return {
    platform: options.platform ?? process.platform,
    env: options.env ?? process.env,
    home: options.home ?? os.homedir(),
  };
}

export function userDataDir(options) {
  const { platform, env, home } = resolveContext(options);
  if (platform === "win32") {
    return join(env.APPDATA ?? join(home, "AppData", "Roaming"), "mcpet");
  }
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", "mcpet");
  }
  return join(env.XDG_CONFIG_HOME ?? join(home, ".config"), "mcpet");
}

function override(env, key) {
  const value = env[key]?.trim();
  return value ? value : null;
}

/** Path to runtime.json (port + bearer token). `MCPET_RUNTIME` overrides it. */
export function runtimePath(options) {
  const { env } = resolveContext(options);
  return override(env, "MCPET_RUNTIME") ?? join(userDataDir(options), "runtime.json");
}

/** Path to the user config.json. `MCPET_CONFIG` overrides it. */
export function configPath(options) {
  const { env } = resolveContext(options);
  return override(env, "MCPET_CONFIG") ?? join(userDataDir(options), "config.json");
}
