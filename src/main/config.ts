import { app } from "electron";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  defaultSettings,
  normalizeSettings,
  projectMcpSettings,
  serializedSettings,
  type McpProjectSettings,
  type ProjectConfig,
  type StoredSettings,
} from "./settings";
import type { PetSettings } from "../shared/types";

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
