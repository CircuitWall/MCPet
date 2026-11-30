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

export interface PetAnimationSpec {
  /** Global sprite indices, row-major across the atlas grid. */
  frames: number[];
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

export const SYSTEM_EVENT_TYPES = [
  "task_completed",
  "health_alert",
  "bridge_message_received",
] as const;

export type SystemEventType = (typeof SYSTEM_EVENT_TYPES)[number];

export const DEFAULT_SYSTEM_EVENT_TYPES: SystemEventType[] = [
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
  source: "agent" | "jarela" | "system";
  choices: PetNotificationChoice[];
  created_at: string;
  thread_id: string | null;
}

export interface NotificationInput {
  title: string;
  body?: string;
  severity?: NotificationSeverity;
  source?: "agent" | "jarela" | "system";
  choices?: PetNotificationChoice[];
  thread_id?: string | null;
  ttl_ms?: number;
}

export interface SystemEventSubscription {
  enabled: boolean;
  agentId: string;
  threadId: string;
  eventTypes: SystemEventType[];
}

export interface PetSettings {
  activePetId: string;
  scale: number;
  launchUrl: string;
  openJarelaOnPetClick: boolean;
  openJarelaOnPetDoubleClick: boolean;
  openJarelaOnBubbleClick: boolean;
  alwaysOnTop: boolean;
  jarelaUrl: string;
  systemEventsEnabled: boolean;
  systemEventAgentId: string;
  systemEventThreadId: string;
  systemEventTypes: SystemEventType[];
}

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
  launchUrl: "http://127.0.0.1:4312",
  openJarelaOnPetClick: true,
  openJarelaOnPetDoubleClick: false,
  openJarelaOnBubbleClick: true,
  alwaysOnTop: true,
  jarelaUrl: "http://127.0.0.1:4312",
  systemEventsEnabled: false,
  systemEventAgentId: "",
  systemEventThreadId: "",
  systemEventTypes: [...DEFAULT_SYSTEM_EVENT_TYPES],
};

export const PLACEHOLDER_PET: PetManifest = {
  id: "placeholder",
  displayName: "Placeholder",
  description: "A starter sprite-sheet pet for Jarela Pet.",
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
  app: "jarela-pet";
  version: string;
  pet: PetManifest;
  pets: PetManifest[];
  settings: PetSettings;
  currentAction: string;
  action: PetActionState;
  bubble: string | null;
  lookAngle: number | null;
  window: { x: number; y: number; width: number; height: number } | null;
  moving: boolean;
  moveTarget: { x: number; y: number } | null;
  notification: PetNotification | null;
  script: PetScriptStatus | null;
  systemEvents: SystemEventSubscription;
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
