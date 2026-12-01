import { app } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  defaultSettings,
  migrateLegacyConfig,
  normalizeSettings,
  projectMcpSettings,
  serializedSettings,
  type McpProjectSettings,
  type ProjectConfig,
  type StoredSettings,
} from "./settings";
import type { PetSettings } from "../shared/types";

/** Data directory used before the MCPet rename. */
const LEGACY_USER_DATA_DIR = "jarela-pet";

export function configFilePath(): string {
  return join(app.getPath("userData"), "config.json");
}

export function runtimeFilePath(): string {
  return join(app.getPath("userData"), "runtime.json");
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readProjectConfig(): ProjectConfig {
  try {
    const raw = JSON.parse(
      readFileSync(join(app.getAppPath(), "mcpet.config.json"), "utf8"),
    ) as unknown;
    return asRecord(raw) as ProjectConfig;
  } catch {
    return {};
  }
}

/** Name and settings the stdio bridge registers with the host. */
export function loadProjectMcpSettings(): McpProjectSettings {
  return projectMcpSettings(readProjectConfig());
}

/**
 * One-time bridge for the pre-rename data directory: copy the legacy config
 * into the new user-data directory, mapping old keys and event-type strings.
 * Best effort — a failed migration must never block startup.
 */
export function migrateLegacyUserData(): void {
  try {
    const target = configFilePath();
    if (existsSync(target)) return;
    const legacy = join(
      app.getPath("appData"),
      LEGACY_USER_DATA_DIR,
      "config.json",
    );
    if (!existsSync(legacy)) return;
    const raw = readFileSync(legacy, "utf8").replace(/^﻿/, "");
    const migrated = migrateLegacyConfig(JSON.parse(raw) as unknown);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify(migrated, null, 2)}\n`);
  } catch {
    // Fall through to defaults; the legacy directory is left untouched.
  }
}

export function loadSettings(): PetSettings {
  const project = readProjectConfig();
  try {
    const raw = readFileSync(configFilePath(), "utf8").replace(/^﻿/, "");
    return normalizeSettings(JSON.parse(raw) as StoredSettings, project);
  } catch {
    return defaultSettings(project);
  }
}

export function saveSettings(settings: PetSettings): PetSettings {
  const normalized = normalizeSettings(settings, readProjectConfig());
  const path = configFilePath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `${JSON.stringify(serializedSettings(normalized), null, 2)}\n`,
  );
  return normalized;
}
