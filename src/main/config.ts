import { app } from "electron";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  DEFAULT_SETTINGS,
  MAX_ACTION_DURATION_MS,
  MAX_APPROACH_DISTANCE_PX,
  MAX_APPROACH_RADIUS_PX,
  MAX_AWAY_TIMEOUT_MS,
  MAX_HOVER_DELAY_MS,
  MAX_IDLE_ACTIVITIES,
  MAX_IDLE_ACTIVITY_DELAY_MS,
  MAX_SLEEP_RESLEEP_MS,
  MIN_ACTION_DURATION_MS,
  MIN_APPROACH_DISTANCE_PX,
  MIN_APPROACH_RADIUS_PX,
  MIN_AWAY_TIMEOUT_MS,
  MIN_HOVER_DELAY_MS,
  MIN_IDLE_ACTIVITY_DELAY_MS,
  SYSTEM_EVENT_TYPES,
  isHttpUrl,
  isLaunchableUrl,
  type DuringActionSettings,
  type IdleActivityConfig,
  type IdleActivityWhen,
  type PetSettings,
  type SleepScheduleSettings,
  type SystemEventType,
} from "../shared/types";

export function configFilePath(): string {
  return join(app.getPath("userData"), "config.json");
}

export function runtimeFilePath(): string {
  return join(app.getPath("userData"), "runtime.json");
}

/**
 * Behavior settings accept both the grouped layout and the older flat keys.
 * Grouped values win when both are present:
 *
 * {
 *   "userStatus": { "awayTimeoutMs": ..., "welcomeBackMessage": ... },
 *   "petActions": {
 *     "hover": { "action": ..., "delayMs": ..., "message": ... },
 *     "approach": { "radiusPx": ..., "distancePx": ... },
 *     "idleActivities": [...]
 *   },
 *   "duringAction": { "hover": ..., "approach": ..., "welcomeBack": ..., "idleActivities": ... }
 * }
 */
interface BehaviorSource {
  userStatus?: unknown;
  petActions?: unknown;
  duringAction?: unknown;
  sleepSchedule?: unknown;
  awayTimeoutMs?: unknown;
  welcomeBackMessage?: unknown;
  hoverAction?: unknown;
  hoverDelayMs?: unknown;
  hoverMessage?: unknown;
  approachRadiusPx?: unknown;
  approachDistancePx?: unknown;
  idleActivities?: unknown;
}

interface ProjectConfig extends BehaviorSource {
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

type StoredSettings = Partial<PetSettings> & {
  userStatus?: unknown;
  petActions?: unknown;
};

interface BehaviorValues {
  awayTimeoutMs: unknown;
  welcomeBackMessage: unknown;
  hoverAction: unknown;
  hoverDelayMs: unknown;
  hoverMessage: unknown;
  approachRadiusPx: unknown;
  approachDistancePx: unknown;
  idleActivities: unknown;
  sleepSchedule: unknown;
  duringAction: unknown;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readProjectConfig(): ProjectConfig {
  try {
    const raw = JSON.parse(
      readFileSync(join(app.getAppPath(), "jarela-pet.config.json"), "utf8"),
    ) as unknown;
    return asRecord(raw) as ProjectConfig;
  } catch {
    return {};
  }
}

function behaviorValues(source: BehaviorSource): BehaviorValues {
  const userStatus = asRecord(source.userStatus);
  const petActions = asRecord(source.petActions);
  const hover = asRecord(petActions.hover);
  const approach = asRecord(petActions.approach);
  const firstDefined = (grouped: unknown, flat: unknown): unknown =>
    grouped !== undefined ? grouped : flat;

  return {
    awayTimeoutMs: firstDefined(userStatus.awayTimeoutMs, source.awayTimeoutMs),
    welcomeBackMessage: firstDefined(
      userStatus.welcomeBackMessage,
      source.welcomeBackMessage,
    ),
    hoverAction: firstDefined(hover.action, source.hoverAction),
    hoverDelayMs: firstDefined(hover.delayMs, source.hoverDelayMs),
    hoverMessage: firstDefined(hover.message, source.hoverMessage),
    approachRadiusPx: firstDefined(
      approach.radiusPx,
      source.approachRadiusPx,
    ),
    approachDistancePx: firstDefined(
      approach.distancePx,
      source.approachDistancePx,
    ),
    idleActivities: firstDefined(
      petActions.idleActivities,
      source.idleActivities,
    ),
    sleepSchedule: firstDefined(
      petActions.sleepSchedule,
      source.sleepSchedule,
    ),
    duringAction: source.duringAction,
  };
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

function pickAwayTimeout(value: unknown, fallback: number): number {
  const numeric = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof numeric === "number" && Number.isFinite(numeric)
    ? Math.min(
        MAX_AWAY_TIMEOUT_MS,
        Math.max(MIN_AWAY_TIMEOUT_MS, Math.round(numeric)),
      )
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

function pickWelcomeMessage(value: unknown, fallback: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  return text ? text.slice(0, 280) : fallback;
}

function pickHoverAction(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const text = value.trim();
  if (!text) return "";
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(text) ? text : fallback;
}

function pickHoverMessage(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  return value.trim().slice(0, 280);
}

function pickBoundedInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const numeric = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof numeric === "number" && Number.isFinite(numeric)
    ? Math.min(max, Math.max(min, Math.round(numeric)))
    : fallback;
}

function pickClock(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return fallback;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (
    !Number.isInteger(hours) ||
    hours < 0 ||
    hours > 23 ||
    !Number.isInteger(minutes) ||
    minutes < 0 ||
    minutes > 59
  ) {
    return fallback;
  }
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function pickSleepSchedule(
  value: unknown,
  fallback: SleepScheduleSettings,
): SleepScheduleSettings {
  const raw = asRecord(value);
  return {
    enabled: pickBoolean(raw.enabled, fallback.enabled),
    start: pickClock(raw.start, fallback.start),
    end: pickClock(raw.end, fallback.end),
    resleepAfterMs: pickBoundedInt(
      raw.resleepAfterMs,
      fallback.resleepAfterMs,
      0,
      MAX_SLEEP_RESLEEP_MS,
    ),
  };
}

function pickDuringAction(
  value: unknown,
  fallback: DuringActionSettings,
): DuringActionSettings {
  const raw = asRecord(value);
  const hover = raw.hover;
  const approach = raw.approach;
  const welcomeBack = raw.welcomeBack;
  const idleActivities = raw.idleActivities;
  return {
    hover:
      hover === "suppress" || hover === "queue" || hover === "interrupt"
        ? hover
        : fallback.hover,
    approach:
      approach === "cancel" || approach === "continue"
        ? approach
        : fallback.approach,
    welcomeBack:
      welcomeBack === "defer" ||
      welcomeBack === "suppress" ||
      welcomeBack === "interrupt"
        ? welcomeBack
        : fallback.welcomeBack,
    idleActivities:
      idleActivities === "pause" || idleActivities === "suppress"
        ? idleActivities
        : fallback.idleActivities,
  };
}

function pickIdleActivities(
  value: unknown,
  fallback: IdleActivityConfig[],
): IdleActivityConfig[] {
  if (!Array.isArray(value)) return fallback.map((entry) => ({ ...entry }));

  const activities: IdleActivityConfig[] = [];
  for (const entry of value.slice(0, MAX_IDLE_ACTIVITIES)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const raw = entry as Record<string, unknown>;
    const action = typeof raw.action === "string" ? raw.action.trim() : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(action)) continue;

    const minDelayMs = pickBoundedInt(
      raw.minDelayMs,
      300_000,
      MIN_IDLE_ACTIVITY_DELAY_MS,
      MAX_IDLE_ACTIVITY_DELAY_MS,
    );
    const maxDelayMs = Math.max(
      minDelayMs,
      pickBoundedInt(
        raw.maxDelayMs,
        Math.max(minDelayMs, 600_000),
        MIN_IDLE_ACTIVITY_DELAY_MS,
        MAX_IDLE_ACTIVITY_DELAY_MS,
      ),
    );
    const when: IdleActivityWhen =
      raw.when === "away" || raw.when === "any" || raw.when === "present"
        ? raw.when
        : "present";
    const activity: IdleActivityConfig = {
      action,
      minDelayMs,
      maxDelayMs,
      when,
    };

    if (typeof raw.durationMs === "number" && Number.isFinite(raw.durationMs)) {
      activity.durationMs = Math.min(
        MAX_ACTION_DURATION_MS,
        Math.max(MIN_ACTION_DURATION_MS, Math.round(raw.durationMs)),
      );
    }
    if (typeof raw.message === "string") {
      const message = raw.message.trim().slice(0, 280);
      if (message) {
        activity.message = message;
        if (
          typeof raw.messageTtlMs === "number" &&
          Number.isFinite(raw.messageTtlMs)
        ) {
          activity.messageTtlMs = Math.min(
            60_000,
            Math.max(500, Math.round(raw.messageTtlMs)),
          );
        }
      }
    }
    activities.push(activity);
  }
  return activities;
}

function defaultSettings(): PetSettings {
  const project = readProjectConfig();
  const behavior = behaviorValues(project);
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
    awayTimeoutMs: pickAwayTimeout(
      behavior.awayTimeoutMs,
      DEFAULT_SETTINGS.awayTimeoutMs,
    ),
    welcomeBackMessage: pickWelcomeMessage(
      behavior.welcomeBackMessage,
      DEFAULT_SETTINGS.welcomeBackMessage,
    ),
    hoverAction: pickHoverAction(
      behavior.hoverAction,
      DEFAULT_SETTINGS.hoverAction,
    ),
    hoverDelayMs: pickBoundedInt(
      behavior.hoverDelayMs,
      DEFAULT_SETTINGS.hoverDelayMs,
      MIN_HOVER_DELAY_MS,
      MAX_HOVER_DELAY_MS,
    ),
    hoverMessage: pickHoverMessage(
      behavior.hoverMessage,
      DEFAULT_SETTINGS.hoverMessage,
    ),
    approachRadiusPx: pickBoundedInt(
      behavior.approachRadiusPx,
      DEFAULT_SETTINGS.approachRadiusPx,
      MIN_APPROACH_RADIUS_PX,
      MAX_APPROACH_RADIUS_PX,
    ),
    approachDistancePx: pickBoundedInt(
      behavior.approachDistancePx,
      DEFAULT_SETTINGS.approachDistancePx,
      MIN_APPROACH_DISTANCE_PX,
      MAX_APPROACH_DISTANCE_PX,
    ),
    idleActivities: pickIdleActivities(
      behavior.idleActivities,
      DEFAULT_SETTINGS.idleActivities,
    ),
    sleepSchedule: pickSleepSchedule(
      behavior.sleepSchedule,
      DEFAULT_SETTINGS.sleepSchedule,
    ),
    duringAction: pickDuringAction(
      behavior.duringAction,
      DEFAULT_SETTINGS.duringAction,
    ),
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

function normalizeSettings(value: StoredSettings): PetSettings {
  const defaults = defaultSettings();
  const behavior = behaviorValues(value);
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
    awayTimeoutMs: pickAwayTimeout(
      behavior.awayTimeoutMs,
      defaults.awayTimeoutMs,
    ),
    welcomeBackMessage: pickWelcomeMessage(
      behavior.welcomeBackMessage,
      defaults.welcomeBackMessage,
    ),
    hoverAction: pickHoverAction(behavior.hoverAction, defaults.hoverAction),
    hoverDelayMs: pickBoundedInt(
      behavior.hoverDelayMs,
      defaults.hoverDelayMs,
      MIN_HOVER_DELAY_MS,
      MAX_HOVER_DELAY_MS,
    ),
    hoverMessage: pickHoverMessage(
      behavior.hoverMessage,
      defaults.hoverMessage,
    ),
    approachRadiusPx: pickBoundedInt(
      behavior.approachRadiusPx,
      defaults.approachRadiusPx,
      MIN_APPROACH_RADIUS_PX,
      MAX_APPROACH_RADIUS_PX,
    ),
    approachDistancePx: pickBoundedInt(
      behavior.approachDistancePx,
      defaults.approachDistancePx,
      MIN_APPROACH_DISTANCE_PX,
      MAX_APPROACH_DISTANCE_PX,
    ),
    idleActivities: pickIdleActivities(
      behavior.idleActivities,
      defaults.idleActivities,
    ),
    sleepSchedule: pickSleepSchedule(
      behavior.sleepSchedule,
      defaults.sleepSchedule,
    ),
    duringAction: pickDuringAction(
      behavior.duringAction,
      defaults.duringAction,
    ),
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

function serializedSettings(settings: PetSettings): Record<string, unknown> {
  return {
    activePetId: settings.activePetId,
    scale: settings.scale,
    userStatus: {
      awayTimeoutMs: settings.awayTimeoutMs,
      welcomeBackMessage: settings.welcomeBackMessage,
    },
    petActions: {
      hover: {
        action: settings.hoverAction,
        delayMs: settings.hoverDelayMs,
        message: settings.hoverMessage,
      },
      approach: {
        radiusPx: settings.approachRadiusPx,
        distancePx: settings.approachDistancePx,
      },
      idleActivities: settings.idleActivities.map((entry) => ({ ...entry })),
      sleepSchedule: { ...settings.sleepSchedule },
    },
    duringAction: { ...settings.duringAction },
    launchUrl: settings.launchUrl,
    openJarelaOnPetClick: settings.openJarelaOnPetClick,
    openJarelaOnPetDoubleClick: settings.openJarelaOnPetDoubleClick,
    openJarelaOnBubbleClick: settings.openJarelaOnBubbleClick,
    alwaysOnTop: settings.alwaysOnTop,
    jarelaUrl: settings.jarelaUrl,
    systemEventsEnabled: settings.systemEventsEnabled,
    systemEventAgentId: settings.systemEventAgentId,
    systemEventThreadId: settings.systemEventThreadId,
    systemEventTypes: [...settings.systemEventTypes],
  };
}

export function loadSettings(): PetSettings {
  try {
    const raw = readFileSync(configFilePath(), "utf8").replace(/^﻿/, "");
    return normalizeSettings(JSON.parse(raw) as StoredSettings);
  } catch {
    return defaultSettings();
  }
}

export function saveSettings(settings: PetSettings): PetSettings {
  const normalized = normalizeSettings(settings);
  const path = configFilePath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `${JSON.stringify(serializedSettings(normalized), null, 2)}\n`,
  );
  return normalized;
}
