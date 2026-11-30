import { app } from "electron";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  DEFAULT_SETTINGS,
  SYSTEM_EVENT_TYPES,
  isHttpUrl,
  isLaunchableUrl,
  type PetSettings,
  type SystemEventType,
} from "../shared/types";

export function configFilePath(): string {
  return join(app.getPath("userData"), "config.json");
}

export function runtimeFilePath(): string {
  return join(app.getPath("userData"), "runtime.json");
}

interface ProjectConfig {
  defaultPet?: unknown;
  scale?: unknown;
  launchUrl?: unknown;
  openJarelaOnPetClick?: unknown;
  openJarelaOnPetDoubleClick?: unknown;
  jarelaUrl?: unknown;
  systemEventsEnabled?: unknown;
  systemEventAgentId?: unknown;
  systemEventThreadId?: unknown;
  systemEventTypes?: unknown;
}

function readProjectConfig(): ProjectConfig {
  try {
    const raw = JSON.parse(
      readFileSync(join(app.getAppPath(), "jarela-pet.config.json"), "utf8"),
    ) as unknown;
    return raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as ProjectConfig)
      : {};
  } catch {
    return {};
  }
}

function pickBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function pickScale(value: unknown, fallback: number): number {
  const numeric = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof numeric === "number" && Number.isFinite(numeric)
    ? Math.min(3, Math.max(0.5, numeric))
    : fallback;
}

function pickEventTypes(value: unknown, fallback: SystemEventType[]): SystemEventType[] {
  if (!Array.isArray(value)) return [...fallback];
  const allowed = new Set<string>(SYSTEM_EVENT_TYPES);
  return Array.from(
    new Set(
      value.filter(
        (entry): entry is SystemEventType =>
          typeof entry === "string" && allowed.has(entry),
      ),
    ),
  );
}

function pickString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value.trim() : fallback;
}

function defaultSettings(): PetSettings {
  const project = readProjectConfig();
  const projectLaunchUrl =
    typeof project.launchUrl === "string" ? project.launchUrl.trim() : "";
  const projectJarelaUrl =
    typeof project.jarelaUrl === "string" ? project.jarelaUrl.trim() : "";
  return {
    ...DEFAULT_SETTINGS,
    activePetId:
      typeof project.defaultPet === "string" && project.defaultPet.trim()
        ? project.defaultPet.trim()
        : DEFAULT_SETTINGS.activePetId,
    scale: pickScale(project.scale, DEFAULT_SETTINGS.scale),
    launchUrl:
      projectLaunchUrl && isLaunchableUrl(projectLaunchUrl)
        ? projectLaunchUrl
        : DEFAULT_SETTINGS.launchUrl,
    openJarelaOnPetClick: pickBoolean(
      project.openJarelaOnPetClick,
      DEFAULT_SETTINGS.openJarelaOnPetClick,
    ),
    openJarelaOnPetDoubleClick: pickBoolean(
      project.openJarelaOnPetDoubleClick,
      DEFAULT_SETTINGS.openJarelaOnPetDoubleClick,
    ),
    jarelaUrl:
      projectJarelaUrl && isHttpUrl(projectJarelaUrl)
        ? projectJarelaUrl
        : DEFAULT_SETTINGS.jarelaUrl,
    systemEventsEnabled: pickBoolean(
      project.systemEventsEnabled,
      DEFAULT_SETTINGS.systemEventsEnabled,
    ),
    systemEventAgentId: pickString(
      project.systemEventAgentId,
      DEFAULT_SETTINGS.systemEventAgentId,
    ),
    systemEventThreadId: pickString(
      project.systemEventThreadId,
      DEFAULT_SETTINGS.systemEventThreadId,
    ),
    systemEventTypes: pickEventTypes(
      project.systemEventTypes,
      DEFAULT_SETTINGS.systemEventTypes,
    ),
  };
}

function normalizeSettings(value: Partial<PetSettings>): PetSettings {
  const defaults = defaultSettings();
  const merged = { ...defaults, ...value };
  return {
    activePetId:
      typeof merged.activePetId === "string" && merged.activePetId.trim()
        ? merged.activePetId.trim()
        : defaults.activePetId,
    scale: pickScale(merged.scale, defaults.scale),
    launchUrl:
      typeof merged.launchUrl === "string" &&
      merged.launchUrl.trim() &&
      isLaunchableUrl(merged.launchUrl.trim())
        ? merged.launchUrl.trim()
        : defaults.launchUrl,
    openJarelaOnPetClick: Boolean(merged.openJarelaOnPetClick),
    openJarelaOnPetDoubleClick: Boolean(merged.openJarelaOnPetDoubleClick),
    openJarelaOnBubbleClick: Boolean(merged.openJarelaOnBubbleClick),
    alwaysOnTop: Boolean(merged.alwaysOnTop),
    jarelaUrl:
      isHttpUrl(merged.jarelaUrl) ? merged.jarelaUrl.trim() : defaults.jarelaUrl,
    systemEventsEnabled: Boolean(merged.systemEventsEnabled),
    systemEventAgentId:
      typeof merged.systemEventAgentId === "string"
        ? merged.systemEventAgentId.trim()
        : defaults.systemEventAgentId,
    systemEventThreadId:
      typeof merged.systemEventThreadId === "string"
        ? merged.systemEventThreadId.trim()
        : defaults.systemEventThreadId,
    systemEventTypes: pickEventTypes(merged.systemEventTypes, defaults.systemEventTypes),
  };
}

export function loadSettings(): PetSettings {
  try {
    const raw = readFileSync(configFilePath(), "utf8").replace(/^﻿/, "");
    return normalizeSettings(JSON.parse(raw) as Partial<PetSettings>);
  } catch {
    return defaultSettings();
  }
}

export function saveSettings(settings: PetSettings): PetSettings {
  const normalized = normalizeSettings(settings);
  const path = configFilePath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(normalized, null, 2)}\n`);
  return normalized;
}
