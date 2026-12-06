export const PET_ACTION_IDS = [
  "idle",
  "running-right",
  "running-left",
  "waving",
  "jumping",
  "failed",
  "waiting",
  "running",
  "review",
] as const;

export type PetActionId = (typeof PET_ACTION_IDS)[number];

export interface PetActionInfo {
  label: string;
  description: string;
  row: number;
  frames: number;
  durations: readonly number[];
  loop: boolean;
}

export const PET_ACTION_INFO: Record<PetActionId, PetActionInfo> = {
  idle: {
    label: "Idle",
    description: "Neutral breathing loop.",
    row: 0,
    frames: 6,
    durations: [280, 110, 110, 140, 140, 320],
    loop: true,
  },
  "running-right": {
    label: "Run right",
    description: "Run to the right. Does not move the window in this starter.",
    row: 1,
    frames: 8,
    durations: [120, 120, 120, 120, 120, 120, 120, 220],
    loop: false,
  },
  "running-left": {
    label: "Run left",
    description: "Run to the left. Does not move the window in this starter.",
    row: 2,
    frames: 8,
    durations: [120, 120, 120, 120, 120, 120, 120, 220],
    loop: false,
  },
  waving: {
    label: "Wave",
    description: "Wave a paw. Use for greetings, goodbyes, or attention.",
    row: 3,
    frames: 4,
    durations: [140, 140, 140, 280],
    loop: false,
  },
  jumping: {
    label: "Jump",
    description: "Jump in place. Use for success or celebration.",
    row: 4,
    frames: 5,
    durations: [140, 140, 140, 140, 280],
    loop: false,
  },
  failed: {
    label: "Fail",
    description: "A failed or sad reaction. Use when work fails.",
    row: 5,
    frames: 8,
    durations: [140, 140, 140, 140, 140, 140, 140, 240],
    loop: false,
  },
  waiting: {
    label: "Wait",
    description: "Waiting for input, approval, or a long operation.",
    row: 6,
    frames: 6,
    durations: [150, 150, 150, 150, 150, 260],
    loop: false,
  },
  running: {
    label: "Work",
    description: "Working in place.",
    row: 7,
    frames: 6,
    durations: [120, 120, 120, 120, 120, 220],
    loop: false,
  },
  review: {
    label: "Think",
    description: "Thinking or reviewing.",
    row: 8,
    frames: 6,
    durations: [150, 150, 150, 150, 150, 280],
    loop: false,
  },
};

/** Time for one full pass through an action's frames, in milliseconds. */
export function actionCycleMs(id: PetActionId): number {
  return PET_ACTION_INFO[id].durations.reduce((total, duration) => total + duration, 0);
}

/**
 * Latest Codex pet.json action-set schema.
 *
 * `frame` describes the atlas grid and `animations` maps named action sets to
 * global sprite indices (row-major across the grid). A pet may override any
 * built-in action or add new ones; omitted animations keep the standard rows.
 */
export interface PetFrameSpec {
  width: number;
  height: number;
  columns: number;
  rows: number;
}

export interface PetAnimationCell {
  /** Zero-based atlas column. */
  x: number;
  /** Zero-based atlas row. */
  y: number;
}

export interface PetAnimationSpec {
  /**
   * Frames as global sprite indices, or as { x, y } atlas cells. Indices are
   * row-major across the grid; x is the column and y is the row.
   */
  frames: Array<number | PetAnimationCell>;
  /** Playback rate for each frame. Defaults to 8, must be > 0 and <= 60. */
  fps?: number;
  /** Defaults to true. Non-looping animations hand off to `fallback`. */
  loop?: boolean;
  /** Animation to play after a non-looping sequence. Defaults to "idle". */
  fallback?: string;
}

export interface PetAnimationInfo {
  frames: number[];
  durations: number[];
  loop: boolean;
  fallback: string;
  /** True for the standard nine rows, false when declared in pet.json. */
  builtIn: boolean;
}

export const DEFAULT_PET_FRAME: PetFrameSpec = {
  width: 192,
  height: 208,
  columns: 8,
  rows: 9,
};

export const DEFAULT_ANIMATION_FPS = 8;
export const MAX_ANIMATION_FPS = 60;
export const MAX_PET_FRAMES = 256;

/** Build the standard nine-row action set for a given atlas column count. */
export function buildDefaultPetAnimations(
  columns: number,
): Record<string, PetAnimationInfo> {
  const animations: Record<string, PetAnimationInfo> = {};
  for (const id of PET_ACTION_IDS) {
    const info = PET_ACTION_INFO[id];
    animations[id] = {
      frames: Array.from(
        { length: info.frames },
        (_, column) => info.row * columns + column,
      ),
      durations: [...info.durations],
      loop: info.loop,
      fallback: "idle",
      builtIn: true,
    };
  }
  return animations;
}

/** Action catalog entry published by pet_actions and used by pet_act. */
export interface PetActionDescriptor {
  id: string;
  label: string;
  description: string;
  row: number;
  frames: number;
  sprite_indices: number[];
  durations: number[];
  loop: boolean;
  fallback: string;
  built_in: boolean;
  cycle_ms: number;
  default_duration_ms: number;
}

function actionLabel(id: string): string {
  return id
    .split(/[-_.]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** Describe every action set the active pet exposes. */
export function describePetActions(pet: PetManifest): PetActionDescriptor[] {
  return Object.entries(pet.animations).map(([id, animation]) => {
    const builtin = PET_ACTION_INFO[id as PetActionId];
    const cycleMs = Math.max(
      1,
      Math.round(
        animation.durations.reduce((total, duration) => total + duration, 0),
      ),
    );
    return {
      id,
      label: builtin?.label ?? actionLabel(id),
      description:
        builtin?.description ?? "Custom action set declared in pet.json.",
      row: Math.floor((animation.frames[0] ?? 0) / pet.frame.columns),
      frames: animation.frames.length,
      sprite_indices: [...animation.frames],
      durations: [...animation.durations],
      loop: animation.loop,
      fallback: animation.fallback,
      built_in: animation.builtIn,
      cycle_ms: cycleMs,
      default_duration_ms: cycleMs,
    };
  });
}

export const COMPANION_EVENT_TYPES = [
  "thinking",
  "working",
  "editing",
  "running",
  "testing",
  "waiting",
  "waving",
  "success",
  "error",
  "celebrating",
] as const;

export type CompanionEventType = (typeof COMPANION_EVENT_TYPES)[number];

export const EVENT_TO_ACTION: Record<CompanionEventType, PetActionId> = {
  thinking: "review",
  working: "running",
  editing: "running",
  running: "running",
  testing: "waiting",
  waiting: "waiting",
  waving: "waving",
  success: "jumping",
  error: "failed",
  celebrating: "jumping",
};

export const MIN_ACTION_DURATION_MS = 100;
export const MAX_ACTION_DURATION_MS = 600_000;
export const MAX_SCRIPT_STEPS = 50;

export const MIN_AWAY_TIMEOUT_MS = 5_000;
export const MAX_AWAY_TIMEOUT_MS = 3_600_000;
export const DEFAULT_AWAY_TIMEOUT_MS = 300_000;

export const MIN_HOVER_DELAY_MS = 0;
export const MAX_HOVER_DELAY_MS = 60_000;
export const DEFAULT_HOVER_DELAY_MS = 1_500;

export const MIN_APPROACH_RADIUS_PX = 0;
export const MAX_APPROACH_RADIUS_PX = 2_000;
export const DEFAULT_APPROACH_RADIUS_PX = 240;
export const MIN_APPROACH_DISTANCE_PX = 10;
export const MAX_APPROACH_DISTANCE_PX = 2_000;
export const DEFAULT_APPROACH_DISTANCE_PX = 60;
export const MIN_APPROACH_COOLDOWN_MS = 0;
export const MAX_APPROACH_COOLDOWN_MS = 3_600_000;
export const DEFAULT_APPROACH_COOLDOWN_MS = 60_000;

export const MAX_IDLE_ACTIVITIES = 16;
export const MIN_IDLE_ACTIVITY_DELAY_MS = 1_000;
export const MAX_IDLE_ACTIVITY_DELAY_MS = 86_400_000;

export type IdleActivityWhen = "present" | "away" | "any";

export interface IdleActivityConfig {
  action: string;
  minDelayMs: number;
  maxDelayMs: number;
  when: IdleActivityWhen;
  durationMs?: number;
  message?: string;
  messageTtlMs?: number;
}

export interface PetActivityEvent {
  action: string;
  durationMs: number;
  message?: string;
  messageTtlMs?: number;
}

export const MAX_SLEEP_RESLEEP_MS = 86_400_000;

export interface SleepScheduleSettings {
  enabled: boolean;
  /** Local time in 24-hour HH:MM form. A window may cross midnight. */
  start: string;
  /** Local time in 24-hour HH:MM form. Equal to start disables the window. */
  end: string;
  /** Idle time after a user interaction before the pet sleeps again. */
  resleepAfterMs: number;
}

export const DEFAULT_SLEEP_SCHEDULE: SleepScheduleSettings = {
  enabled: false,
  start: "22:00",
  end: "08:00",
  resleepAfterMs: 60_000,
};

export interface PetSleepModeEvent {
  /** True to enter scheduled sleep; false to wake when the window ends. */
  active: boolean;
}

/**
 * What a user-triggered reaction may do while an action is already playing.
 *
 * - `suppress`: drop it until the pet is idle again.
 * - `queue`: remember it and play it once the pet is idle.
 * - `interrupt`: replace the running action immediately.
 */
export type DuringActionHoverPolicy = "suppress" | "queue" | "interrupt";

/** Whether an agent action cancels an in-flight approach or leaves it running. */
export type DuringActionApproachPolicy = "cancel" | "continue";

/**
 * - `defer`: play the welcome after the running action finishes.
 * - `suppress`: skip this return greeting.
 * - `interrupt`: wave immediately.
 */
export type DuringActionWelcomePolicy = "defer" | "suppress" | "interrupt";

/**
 * - `pause`: keep the due activity pending and play it after the current action.
 * - `suppress`: skip the missed activity and schedule its next occurrence.
 */
export type DuringActionIdlePolicy = "pause" | "suppress";

export interface DuringActionSettings {
  hover: DuringActionHoverPolicy;
  approach: DuringActionApproachPolicy;
  welcomeBack: DuringActionWelcomePolicy;
  idleActivities: DuringActionIdlePolicy;
}

export const DEFAULT_DURING_ACTION: DuringActionSettings = {
  hover: "suppress",
  approach: "cancel",
  welcomeBack: "defer",
  idleActivities: "pause",
};

export const LOOK_ANGLE_STEP = 22.5;

export const LOOK_ANGLES = [
  0, 22.5, 45, 67.5, 90, 112.5, 135, 157.5,
  180, 202.5, 225, 247.5, 270, 292.5, 315, 337.5,
] as const;

export interface PetManifest {
  id: string;
  displayName: string;
  description: string;
  spritesheetPath: string;
  spriteVersionNumber?: 2;
  /** Normalized atlas grid (defaults to 8x9 or 8x11 for V2). */
  frame: PetFrameSpec;
  /** Resolved action set: standard rows merged with pet.json animations. */
  animations: Record<string, PetAnimationInfo>;
}

export const AGENT_EVENT_TYPES = [
  "task_completed",
  "health_alert",
  "bridge_message_received",
] as const;

export type AgentEventType = (typeof AGENT_EVENT_TYPES)[number];

export const DEFAULT_AGENT_EVENT_TYPES: AgentEventType[] = [
  "task_completed",
  "health_alert",
];

export type NotificationSeverity = "info" | "success" | "warning" | "error";

export interface PetNotificationChoice {
  id: string;
  label: string;
}

export interface PetNotification {
  id: string;
  title: string;
  body: string;
  severity: NotificationSeverity;
  source: "agent" | "host" | "system";
  choices: PetNotificationChoice[];
  created_at: string;
  thread_id: string | null;
}

export interface NotificationInput {
  title: string;
  body?: string;
  severity?: NotificationSeverity;
  source?: "agent" | "host" | "system";
  choices?: PetNotificationChoice[];
  thread_id?: string | null;
  ttl_ms?: number;
}

export interface AgentEventSubscription {
  enabled: boolean;
  agentId: string;
  threadId: string;
  eventTypes: AgentEventType[];
}

export interface PetSettings {
  activePetId: string;
  scale: number;
  /** Host API base URL and endpoint paths. */
  server: ServerSettings;
  alwaysOnTop: boolean;
  /** Cursor inactivity before the user is considered away, in milliseconds. */
  awayTimeoutMs: number;
  /** Bubble text played when the user returns to an idle pet. */
  welcomeBackMessage: string;
  /** Action played after resting the cursor on the pet; empty disables it. */
  hoverAction: string;
  /** Hover dwell before hoverAction plays; 0 disables it. */
  hoverDelayMs: number;
  /** Optional bubble shown with hoverAction; empty disables it. */
  hoverMessage: string;
  /** Cursor proximity that triggers a creep toward the cursor; 0 disables it. */
  approachRadiusPx: number;
  /** Maximum distance the pet creeps toward the cursor before running home. */
  approachDistancePx: number;
  /** Minimum time between two approach starts; 0 disables the guard. */
  approachCooldownMs: number;
  /** Autonomous one-shot activities played while the pet is idle. */
  idleActivities: IdleActivityConfig[];
  /** Automatic bedtime window, with wake-on-interaction and re-sleep delay. */
  sleepSchedule: SleepScheduleSettings;
  /** How user-triggered reactions behave while another action is playing. */
  duringAction: DuringActionSettings;
  /** Outbound user input/presence events and the reply-target protocol. */
  webhook: WebhookSettings;
  /** On-pet chat transport. */
  chat: ChatSettings;
  /** Host events forwarded to an agent. */
  agentEvents: AgentEventsSettings;
}

export interface PetUserStatus {
  away: boolean;
  /** True while the user is considered present (not away). */
  atComputer: boolean;
  /** active = recent input, idle = quiet but present, away = past timeout. */
  state: "active" | "idle" | "away";
  /** Milliseconds since the last system-wide mouse or keyboard input. */
  idleForMs: number;
  /** Milliseconds since the user was marked away, or null while present. */
  awayForMs: number | null;
  awayAfterMs: number;
}

export interface PetPresenceEvent {
  away: boolean;
  /** True on the transition from away back to present. */
  returned: boolean;
}

/** Streamed reply events for the on-pet chat panel. */
export type PetChatEvent =
  | { type: "delta"; text: string }
  | { type: "reset" }
  | { type: "done" }
  | { type: "error"; message: string };

export interface PetHoverEvent {
  action: string;
  /** Horizontal leap toward the cursor, in CSS pixels. */
  jumpX: number;
  /** Vertical leap toward the cursor (never downward), in CSS pixels. */
  jumpY: number;
}

export const WEBHOOK_EVENT_NAMES = ["userInput", "userPresence"] as const;
export type WebhookEventName =
  (typeof WEBHOOK_EVENT_NAMES)[number];

export const MIN_WEBHOOK_INTERVAL_MS = 1_000;
export const MAX_WEBHOOK_INTERVAL_MS = 3_600_000;
export const MIN_WEBHOOK_TIMEOUT_MS = 500;
export const MAX_WEBHOOK_TIMEOUT_MS = 60_000;
export const MIN_CHAT_REPLY_TIMEOUT_MS = 1_000;
export const MAX_CHAT_REPLY_TIMEOUT_MS = 3_600_000;

/** Identifier-shaped values: event types, roles, and callback field names. */
export const EVENT_TYPE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
export const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * One outbound webhook event. `template` is any JSON value rendered with
 * `{{placeholder}}` substitution and POSTed as the request body, so the
 * payload schema is owned by the configuration file, not this app.
 */
export interface WebhookEventConfig {
  enabled: boolean;
  /** Minimum time between posts of this event, in milliseconds. */
  minIntervalMs: number;
  /** JSON body template. A string that is exactly one placeholder keeps the
   * placeholder's JSON type (number, boolean, null, object). */
  template: unknown;
}

/** Header names the receiver uses to learn where and how to reply. */
export interface WebhookReplyHeaders {
  url: string;
  token: string;
  device: string;
}

export interface WebhookSettings {
  enabled: boolean;
  /** Full receiver URL. Only http(s) URLs are posted to. */
  url: string;
  /** Per-request timeout for webhook POSTs. */
  requestTimeoutMs: number;
  /** Header names carrying the reply target, token, and device label. */
  replyHeaders: WebhookReplyHeaders;
  events: Record<WebhookEventName, WebhookEventConfig>;
}

/** Field names in the reply callback posted by the receiver. */
export interface ChatCallbackFields {
  /** Field carrying the callback kind (e.g. "type"). */
  typeField: string;
  /** Value identifying a reply callback. */
  replyType: string;
  /** Value identifying a typing callback. */
  typingType: string;
  textField: string;
  remoteField: string;
  deliveryIdField: string;
}

export interface ChatSettings {
  enabled: boolean;
  /** Routing event type posted for a chat turn. */
  eventType: string;
  /** Role the receiving bridge should attribute the turn to. */
  role: string;
  /** Device label sent with each delivery. */
  deviceName: string;
  /** How long to wait for the reply callback. */
  replyTimeoutMs: number;
  callback: ChatCallbackFields;
}

/** Host API used for agent events and forwarded turns. */
export interface ServerSettings {
  url: string;
  /** SSE path for host events, relative to `url`. */
  eventsPath: string;
  /** Thread API path, relative to `url`. */
  threadsPath: string;
}

/** Host events forwarded to an agent. */
export interface AgentEventsSettings {
  enabled: boolean;
  agentId: string;
  threadId: string;
  types: AgentEventType[];
}

/** Defaults are shared module state: freeze them so a shallow copy cannot
 * mutate the templates every future settings object inherits. */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const entry of Object.values(value as object)) deepFreeze(entry);
  }
  return value;
}

export const DEFAULT_WEBHOOK_TEMPLATES = deepFreeze<Record<WebhookEventName, unknown>>({
  userInput: {
    type: "mcpet.user_input",
    role: "system",
    id: "{{id}}",
    data: {
      at: "{{at}}",
      state: "{{state}}",
      idle_for_ms: "{{idleForMs}}",
    },
  },
  userPresence: {
    type: "mcpet.user_presence",
    role: "system",
    id: "{{id}}",
    data: {
      state: "{{state}}",
      previous: "{{previousState}}",
      present: "{{present}}",
      idle_for_ms: "{{idleForMs}}",
      away_for_ms: "{{awayForMs}}",
      at: "{{at}}",
    },
  },
});

export const DEFAULT_SERVER: ServerSettings = deepFreeze({
  url: "http://127.0.0.1:4312",
  eventsPath: "/api/v1/events",
  threadsPath: "/api/v1/threads",
});

export const DEFAULT_WEBHOOK = deepFreeze<WebhookSettings>({
  enabled: false,
  url: "",
  requestTimeoutMs: 5_000,
  replyHeaders: {
    url: "X-Reply-Url",
    token: "X-Reply-Token",
    device: "X-Device-Name",
  },
  events: {
    userInput: {
      enabled: true,
      minIntervalMs: 30_000,
      template: DEFAULT_WEBHOOK_TEMPLATES.userInput,
    },
    userPresence: {
      enabled: true,
      minIntervalMs: MIN_WEBHOOK_INTERVAL_MS,
      template: DEFAULT_WEBHOOK_TEMPLATES.userPresence,
    },
  },
});

export const DEFAULT_CHAT = deepFreeze<ChatSettings>({
  enabled: true,
  eventType: "mcpet.chat",
  role: "device",
  deviceName: "MCPet",
  replyTimeoutMs: 180_000,
  callback: {
    typeField: "type",
    replyType: "reply",
    typingType: "typing",
    textField: "text",
    remoteField: "remote_id",
    deliveryIdField: "delivery_id",
  },
});

export const DEFAULT_AGENT_EVENTS = deepFreeze<AgentEventsSettings>({
  enabled: false,
  agentId: "",
  threadId: "",
  types: [...DEFAULT_AGENT_EVENT_TYPES],
});

/** Project-config server name used when `mcp.serverName` is unset. */
export const DEFAULT_MCP_SERVER_NAME = "mcpet";

const BLOCKED_LAUNCH_PROTOCOLS = new Set([
  "file:",
  "javascript:",
  "data:",
  "vbscript:",
  "about:",
]);

export function isLaunchableUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return !BLOCKED_LAUNCH_PROTOCOLS.has(url.protocol);
  } catch {
    return false;
  }
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export const DEFAULT_SETTINGS: PetSettings = {
  activePetId: "placeholder",
  scale: 1.5,
  server: DEFAULT_SERVER,
  alwaysOnTop: true,
  awayTimeoutMs: DEFAULT_AWAY_TIMEOUT_MS,
  welcomeBackMessage: "welcome back!",
  hoverAction: "jumping",
  hoverDelayMs: DEFAULT_HOVER_DELAY_MS,
  hoverMessage: "boing!",
  approachRadiusPx: DEFAULT_APPROACH_RADIUS_PX,
  approachDistancePx: DEFAULT_APPROACH_DISTANCE_PX,
  approachCooldownMs: DEFAULT_APPROACH_COOLDOWN_MS,
  idleActivities: [
    {
      action: "dance",
      minDelayMs: 600_000,
      maxDelayMs: 1_200_000,
      when: "present",
    },
    {
      action: "bounce",
      minDelayMs: 300_000,
      maxDelayMs: 600_000,
      when: "present",
    },
  ],
  sleepSchedule: { ...DEFAULT_SLEEP_SCHEDULE },
  duringAction: { ...DEFAULT_DURING_ACTION },
  webhook: DEFAULT_WEBHOOK,
  chat: DEFAULT_CHAT,
  agentEvents: DEFAULT_AGENT_EVENTS,
};

export const PLACEHOLDER_PET: PetManifest = {
  id: "placeholder",
  displayName: "Placeholder",
  description: "A starter sprite-sheet pet for MCPet.",
  spritesheetPath: "spritesheet.svg",
  frame: { ...DEFAULT_PET_FRAME },
  animations: buildDefaultPetAnimations(DEFAULT_PET_FRAME.columns),
};

export interface RuntimeFile {
  port: number;
  token: string;
  pid: number;
  startedAt: string;
}

export interface PetCommandEnvelope {
  id: string;
  command: "act" | "say" | "look" | "travel" | "stop" | "status";
  payload: Record<string, unknown>;
}

export interface PetCommandResult {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface PetActionState {
  id: string;
  /** Configured hold time, or null when the action plays its natural cycle. */
  duration_ms: number | null;
  started_at: string | null;
  ends_at: string | null;
  remaining_ms: number | null;
}

export interface PetScriptStep {
  /** Resolved action; bubble-only steps normalize to "idle". */
  action_id: string;
  /** Set when the step was written as a semantic event rather than an action. */
  event_type?: CompanionEventType;
  message?: string;
  duration_ms: number;
  message_ttl_ms?: number;
}

export interface PetScriptInput {
  name: string | null;
  loop: boolean;
  steps: PetScriptStep[];
}

export interface PetScriptStatus {
  id: string;
  name: string | null;
  status: "running";
  loop: boolean;
  steps: PetScriptStep[];
  step_index: number;
  step_count: number;
  /** Completed passes through the script; 0 on the first pass. */
  cycle: number;
  current_step: PetScriptStep;
  started_at: string;
  step_started_at: string;
  step_ends_at: string;
  step_remaining_ms: number;
}

export interface PetStatus {
  ok: true;
  app: "mcpet";
  version: string;
  pet: PetManifest;
  pets: PetManifest[];
  settings: PetSettings;
  currentAction: string;
  action: PetActionState;
  bubble: string | null;
  lookAngle: number | null;
  window: {
    x: number;
    y: number;
    width: number;
    height: number;
    /** The OS window is shown (false while the pet is parked in the tray). */
    visible: boolean;
    minimized: boolean;
    /** Native topmost state, which can diverge from `settings.alwaysOnTop`. */
    alwaysOnTop: boolean;
    /** At least part of the window is inside a display's work area. */
    onScreen: boolean;
  } | null;
  moving: boolean;
  moveTarget: { x: number; y: number } | null;
  notification: PetNotification | null;
  script: PetScriptStatus | null;
  agentEvents: AgentEventSubscription;
  userStatus: PetUserStatus;
}

export interface PetBootstrap {
  settings: PetSettings;
  pets: PetManifest[];
  activePet: PetManifest;
  notification: PetNotification | null;
}

export interface PetActionResult {
  ok: true;
  action_id: string;
  shown: boolean;
  duration_ms: number | null;
}

export interface PetSayResult {
  ok: true;
  shown: boolean;
  text: string;
}
