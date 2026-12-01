import {
  AGENT_EVENT_TYPES,
  DEFAULT_AGENT_EVENTS,
  DEFAULT_CHAT,
  DEFAULT_SERVER,
  DEFAULT_SETTINGS,
  DEFAULT_WEBHOOK,
  EVENT_TYPE_PATTERN,
  IDENTIFIER_PATTERN,
  MAX_ACTION_DURATION_MS,
  MAX_APPROACH_DISTANCE_PX,
  MAX_APPROACH_RADIUS_PX,
  MAX_AWAY_TIMEOUT_MS,
  MAX_CHAT_REPLY_TIMEOUT_MS,
  MAX_HOVER_DELAY_MS,
  MAX_IDLE_ACTIVITIES,
  MAX_IDLE_ACTIVITY_DELAY_MS,
  MAX_SLEEP_RESLEEP_MS,
  MAX_WEBHOOK_INTERVAL_MS,
  MAX_WEBHOOK_TIMEOUT_MS,
  MIN_ACTION_DURATION_MS,
  MIN_APPROACH_DISTANCE_PX,
  MIN_APPROACH_RADIUS_PX,
  MIN_AWAY_TIMEOUT_MS,
  MIN_CHAT_REPLY_TIMEOUT_MS,
  MIN_HOVER_DELAY_MS,
  MIN_IDLE_ACTIVITY_DELAY_MS,
  MIN_WEBHOOK_INTERVAL_MS,
  MIN_WEBHOOK_TIMEOUT_MS,
  isHttpUrl,
  isLaunchableUrl,
  type AgentEventType,
  type AgentEventsSettings,
  type ChatSettings,
  type DuringActionSettings,
  type IdleActivityConfig,
  type IdleActivityWhen,
  type PetSettings,
  type ServerSettings,
  type SleepScheduleSettings,
  type WebhookEventConfig,
  type WebhookReplyHeaders,
  type WebhookSettings,
} from "../shared/types";

/**
 * Pure settings parsing for the project config and the stored user config.
 *
 * Everything here is free of Electron and filesystem access so the rules can
 * be unit-tested; `config.ts` owns file IO and calls into this module.
 *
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
export interface BehaviorSource {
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

export interface ProjectConfig extends BehaviorSource {
  defaultPet?: unknown;
  scale?: unknown;
  alwaysOnTop?: unknown;
  server?: unknown;
  launchUrl?: unknown;
  openUrlOnPetClick?: unknown;
  openUrlOnPetDoubleClick?: unknown;
  openUrlOnBubbleClick?: unknown;
  webhook?: unknown;
  chat?: unknown;
  agentEvents?: unknown;

  // Legacy keys accepted from pre-rename configs.
  jarelaUrl?: unknown;
  jarelaWebhook?: unknown;
  openJarelaOnPetClick?: unknown;
  openJarelaOnPetDoubleClick?: unknown;
  openJarelaOnBubbleClick?: unknown;
  systemEventsEnabled?: unknown;
  systemEventAgentId?: unknown;
  systemEventThreadId?: unknown;
  systemEventTypes?: unknown;
}

export type StoredSettings = Partial<PetSettings> & {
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

function pickEventTypes(value: unknown, fallback: AgentEventType[]): AgentEventType[] {
  if (!Array.isArray(value)) return [...fallback];
  const allowed = new Set<string>(AGENT_EVENT_TYPES);
  return Array.from(
    new Set(
      value.filter(
        (entry): entry is AgentEventType =>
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

function cloneJson<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function pickPath(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const text = value.trim();
  if (!text || /\s/.test(text)) return fallback;
  return text.startsWith("/") ? text : `/${text}`;
}

function pickServer(value: unknown, legacyUrl: unknown, fallback: ServerSettings): ServerSettings {
  const raw = asRecord(value);
  const url =
    typeof raw.url === "string" && isHttpUrl(raw.url.trim())
      ? raw.url.trim()
      : typeof legacyUrl === "string" && isHttpUrl(legacyUrl.trim())
        ? legacyUrl.trim()
        : fallback.url;
  return {
    url,
    eventsPath: pickPath(raw.eventsPath, fallback.eventsPath),
    threadsPath: pickPath(raw.threadsPath, fallback.threadsPath),
  };
}

function pickHeaderName(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const text = value.trim();
  return /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/.test(text) ? text : fallback;
}

function pickReplyHeaders(
  value: unknown,
  fallback: WebhookReplyHeaders,
): WebhookReplyHeaders {
  const raw = asRecord(value);
  return {
    url: pickHeaderName(raw.url, fallback.url),
    token: pickHeaderName(raw.token, fallback.token),
    device: pickHeaderName(raw.device, fallback.device),
  };
}

function pickWebhookEvent(
  value: unknown,
  fallback: WebhookEventConfig,
): WebhookEventConfig {
  const raw = asRecord(value);
  return {
    enabled: pickBoolean(raw.enabled, fallback.enabled),
    minIntervalMs: pickBoundedInt(
      raw.minIntervalMs,
      fallback.minIntervalMs,
      MIN_WEBHOOK_INTERVAL_MS,
      MAX_WEBHOOK_INTERVAL_MS,
    ),
    template: cloneJson(raw.template === undefined ? fallback.template : raw.template),
  };
}

function pickWebhook(
  value: unknown,
  fallback: WebhookSettings,
): WebhookSettings {
  const raw = asRecord(value);
  const events = asRecord(raw.events);
  return {
    enabled: pickBoolean(raw.enabled, fallback.enabled),
    url: pickString(raw.url, fallback.url),
    requestTimeoutMs: pickBoundedInt(
      raw.requestTimeoutMs,
      fallback.requestTimeoutMs,
      MIN_WEBHOOK_TIMEOUT_MS,
      MAX_WEBHOOK_TIMEOUT_MS,
    ),
    replyHeaders: pickReplyHeaders(raw.replyHeaders, fallback.replyHeaders),
    events: {
      userInput: pickWebhookEvent(events.userInput, fallback.events.userInput),
      userPresence: pickWebhookEvent(
        events.userPresence,
        fallback.events.userPresence,
      ),
    },
  };
}

function pickIdentifier(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const text = value.trim();
  return IDENTIFIER_PATTERN.test(text) ? text : fallback;
}

function pickChat(value: unknown, fallback: ChatSettings): ChatSettings {
  const raw = asRecord(value);
  const callback = asRecord(raw.callback);
  const eventType =
    typeof raw.eventType === "string" && EVENT_TYPE_PATTERN.test(raw.eventType.trim())
      ? raw.eventType.trim()
      : fallback.eventType;
  return {
    enabled: pickBoolean(raw.enabled, fallback.enabled),
    eventType,
    role: pickIdentifier(raw.role, fallback.role),
    deviceName: pickWelcomeMessage(raw.deviceName, fallback.deviceName),
    replyTimeoutMs: pickBoundedInt(
      raw.replyTimeoutMs,
      fallback.replyTimeoutMs,
      MIN_CHAT_REPLY_TIMEOUT_MS,
      MAX_CHAT_REPLY_TIMEOUT_MS,
    ),
    callback: {
      typeField: pickIdentifier(callback.typeField, fallback.callback.typeField),
      replyType: pickIdentifier(callback.replyType, fallback.callback.replyType),
      typingType: pickIdentifier(callback.typingType, fallback.callback.typingType),
      textField: pickIdentifier(callback.textField, fallback.callback.textField),
      remoteField: pickIdentifier(callback.remoteField, fallback.callback.remoteField),
      deliveryIdField: pickIdentifier(
        callback.deliveryIdField,
        fallback.callback.deliveryIdField,
      ),
    },
  };
}

function pickAgentEvents(
  value: unknown,
  fallback: AgentEventsSettings,
): AgentEventsSettings {
  const raw = asRecord(value);
  return {
    enabled: pickBoolean(raw.enabled, fallback.enabled),
    agentId: pickString(raw.agentId, fallback.agentId),
    threadId: pickString(raw.threadId, fallback.threadId),
    types: pickEventTypes(raw.types, fallback.types),
  };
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

/** Defaults for a fresh install, derived from the project config file. */
export function defaultSettings(project: ProjectConfig): PetSettings {
  const behavior = behaviorValues(project);
  const projectLaunchUrl =
    typeof project.launchUrl === "string" ? project.launchUrl.trim() : "";
  return {
    ...DEFAULT_SETTINGS,
    activePetId:
      typeof project.defaultPet === "string" && project.defaultPet.trim()
        ? project.defaultPet.trim()
        : DEFAULT_SETTINGS.activePetId,
    scale: pickScale(project.scale, DEFAULT_SETTINGS.scale),
    server: pickServer(project.server, project.jarelaUrl, DEFAULT_SERVER),
    launchUrl:
      projectLaunchUrl && isLaunchableUrl(projectLaunchUrl)
        ? projectLaunchUrl
        : DEFAULT_SETTINGS.launchUrl,
    openUrlOnPetClick: pickBoolean(
      project.openUrlOnPetClick ?? project.openJarelaOnPetClick,
      DEFAULT_SETTINGS.openUrlOnPetClick,
    ),
    openUrlOnPetDoubleClick: pickBoolean(
      project.openUrlOnPetDoubleClick ?? project.openJarelaOnPetDoubleClick,
      DEFAULT_SETTINGS.openUrlOnPetDoubleClick,
    ),
    openUrlOnBubbleClick: pickBoolean(
      project.openUrlOnBubbleClick ?? project.openJarelaOnBubbleClick,
      DEFAULT_SETTINGS.openUrlOnBubbleClick,
    ),
    alwaysOnTop: pickBoolean(project.alwaysOnTop, DEFAULT_SETTINGS.alwaysOnTop),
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
    webhook: pickWebhook(
      project.webhook ?? project.jarelaWebhook,
      DEFAULT_WEBHOOK,
    ),
    chat: pickChat(project.chat, DEFAULT_CHAT),
    agentEvents: pickAgentEvents(
      project.agentEvents ?? {
        enabled: project.systemEventsEnabled,
        agentId: project.systemEventAgentId,
        threadId: project.systemEventThreadId,
        types: project.systemEventTypes,
      },
      DEFAULT_AGENT_EVENTS,
    ),
  };
}

/** Merge a stored user config over the project-derived defaults. */
export function normalizeSettings(
  value: StoredSettings,
  project: ProjectConfig,
): PetSettings {
  const defaults = defaultSettings(project);
  const behavior = behaviorValues(value);
  const merged = { ...defaults, ...value } as StoredSettings &
    Record<string, unknown>;
  const legacy = value as Record<string, unknown>;
  return {
    activePetId:
      typeof merged.activePetId === "string" && merged.activePetId.trim()
        ? merged.activePetId.trim()
        : defaults.activePetId,
    scale: pickScale(merged.scale, defaults.scale),
    server: pickServer(value.server, legacy.jarelaUrl, defaults.server),
    launchUrl:
      typeof merged.launchUrl === "string" &&
      merged.launchUrl.trim() &&
      isLaunchableUrl(merged.launchUrl.trim())
        ? merged.launchUrl.trim()
        : defaults.launchUrl,
    openUrlOnPetClick: pickBoolean(
      value.openUrlOnPetClick ?? legacy.openJarelaOnPetClick,
      defaults.openUrlOnPetClick,
    ),
    openUrlOnPetDoubleClick: pickBoolean(
      value.openUrlOnPetDoubleClick ?? legacy.openJarelaOnPetDoubleClick,
      defaults.openUrlOnPetDoubleClick,
    ),
    openUrlOnBubbleClick: pickBoolean(
      value.openUrlOnBubbleClick ?? legacy.openJarelaOnBubbleClick,
      defaults.openUrlOnBubbleClick,
    ),
    alwaysOnTop: pickBoolean(merged.alwaysOnTop, defaults.alwaysOnTop),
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
    webhook: pickWebhook(
      value.webhook ?? legacy.jarelaWebhook,
      defaults.webhook,
    ),
    chat: pickChat(merged.chat, defaults.chat),
    agentEvents: pickAgentEvents(
      value.agentEvents ?? {
        enabled: legacy.systemEventsEnabled,
        agentId: legacy.systemEventAgentId,
        threadId: legacy.systemEventThreadId,
        types: legacy.systemEventTypes,
      },
      defaults.agentEvents,
    ),
  };
}

/** The on-disk grouped shape. */
export function serializedSettings(settings: PetSettings): Record<string, unknown> {
  return {
    activePetId: settings.activePetId,
    scale: settings.scale,
    server: { ...settings.server },
    launchUrl: settings.launchUrl,
    openUrlOnPetClick: settings.openUrlOnPetClick,
    openUrlOnPetDoubleClick: settings.openUrlOnPetDoubleClick,
    openUrlOnBubbleClick: settings.openUrlOnBubbleClick,
    alwaysOnTop: settings.alwaysOnTop,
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
    webhook: cloneJson(settings.webhook),
    chat: cloneJson(settings.chat),
    agentEvents: {
      ...settings.agentEvents,
      types: [...settings.agentEvents.types],
    },
  };
}

function mapLegacyKeys(config: Record<string, unknown>): Record<string, unknown> {
  const next = { ...config };
  if (next.server === undefined && typeof next.jarelaUrl === "string") {
    next.server = { ...DEFAULT_SERVER, url: next.jarelaUrl };
  }
  if (next.webhook === undefined && next.jarelaWebhook !== undefined) {
    next.webhook = {
      ...(next.jarelaWebhook as Record<string, unknown>),
      requestTimeoutMs: DEFAULT_WEBHOOK.requestTimeoutMs,
      replyHeaders: {
        url: "X-Jarela-Reply-Url",
        token: "X-Jarela-Reply-Token",
        device: "X-Jarela-Device-Name",
      },
    };
  }
  if (next.openUrlOnPetClick === undefined && next.openJarelaOnPetClick !== undefined) {
    next.openUrlOnPetClick = next.openJarelaOnPetClick;
  }
  if (
    next.openUrlOnPetDoubleClick === undefined &&
    next.openJarelaOnPetDoubleClick !== undefined
  ) {
    next.openUrlOnPetDoubleClick = next.openJarelaOnPetDoubleClick;
  }
  if (
    next.openUrlOnBubbleClick === undefined &&
    next.openJarelaOnBubbleClick !== undefined
  ) {
    next.openUrlOnBubbleClick = next.openJarelaOnBubbleClick;
  }
  if (next.chat === undefined && next.jarelaWebhook !== undefined) {
    // The legacy bridge echoes a remote_jid field in its callbacks.
    next.chat = {
      callback: { ...DEFAULT_CHAT.callback, remoteField: "remote_jid" },
    };
  }
  if (next.agentEvents === undefined) {
    next.agentEvents = {
      enabled: next.systemEventsEnabled,
      agentId: next.systemEventAgentId,
      threadId: next.systemEventThreadId,
      types: next.systemEventTypes,
    };
  }
  for (const key of [
    "jarelaUrl",
    "jarelaWebhook",
    "openJarelaOnPetClick",
    "openJarelaOnPetDoubleClick",
    "openJarelaOnBubbleClick",
    "systemEventsEnabled",
    "systemEventAgentId",
    "systemEventThreadId",
    "systemEventTypes",
  ]) {
    delete next[key];
  }
  return next;
}

function rewriteLegacyStrings(value: unknown): unknown {
  if (typeof value === "string") {
    return value.startsWith("jarela_pet.") ? `mcpet.${value.slice(11)}` : value;
  }
  if (Array.isArray(value)) return value.map(rewriteLegacyStrings);
  if (value !== null && typeof value === "object") {
    const next: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      next[key] = rewriteLegacyStrings(entry);
    }
    return next;
  }
  return value;
}

/**
 * Rewrite a pre-rename user config into the current schema. Used only for
 * one-time migration of the legacy data directory; normalization also accepts
 * the legacy keys directly.
 */
export function migrateLegacyConfig(value: unknown): Record<string, unknown> {
  return mapLegacyKeys(
    rewriteLegacyStrings(asRecord(value)) as Record<string, unknown>,
  );
}
