import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  nativeImage,
  powerMonitor,
  shell,
  screen,
  Tray,
} from "electron";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  loadProjectMcpSettings,
  loadSettings,
  runtimeFilePath,
  saveSettings,
} from "./config";
import {
  mcpConfigText,
  resolveNodeCommand,
  type McpConfigFormat,
} from "./mcp-config";
import { shouldIgnoreMouse, type HitRect, type HitRegions } from "./passthrough";
import { startControlApi, type ControlApi } from "./control-api";
import { PetChat } from "./chat";
import { AgentEventPipe } from "./agent-events";
import { WebhookClient } from "./webhook";
import { NotificationCenter } from "./notifications";
import { getActivePet, listPets } from "./pets";
import { RendererBridge } from "./renderer-bridge";
import { ScriptRunner } from "./scripts";
import { TRAY_ICON_DATA_URL } from "./tray-icon";
import {
  dragWindowPosition,
  isWindowOnScreen,
  recoverWindowPosition,
  type Rect,
} from "./window-guard";
import {
  DEFAULT_SETTINGS,
  DEFAULT_AGENT_EVENT_TYPES,
  LOOK_ANGLES,
  LOOK_ANGLE_STEP,
  MAX_ACTION_DURATION_MS,
  MIN_ACTION_DURATION_MS,
  describePetActions,
  isHttpUrl,
  isLaunchableUrl,
  type IdleActivityConfig,
  type NotificationInput,
  type PetActionDescriptor,
  type PetActionState,
  type PetActivityEvent,
  type PetChatEvent,
  type PetCommandEnvelope,
  type PetCommandResult,
  type PetNotification,
  type PetHoverEvent,
  type PetNotificationChoice,
  type PetPresenceEvent,
  type PetScriptStep,
  type PetSettings,
  type PetStatus,
  type AgentEventType,
} from "../shared/types";

app.setName("mcpet");

const PET_WINDOW_MIN_WIDTH = 360;
const PET_WINDOW_MIN_HEIGHT = 420;
const PET_WINDOW_SIDE_SPACE = 72;
// Leaves room above the sprite for a speech bubble without clipping. The
// chat box gets its own, larger allowance while it is open.
const PET_WINDOW_TOP_SPACE = 240;

// The chat panel auto-sizes to its conversation between the caps in
// style.css. While the chat is open, the window grows to hold the largest
// panel so long replies reflow instead of clipping.
const CHAT_PANEL_MAX_WIDTH = 440;
const CHAT_PANEL_MAX_HEIGHT = 800;
const CHAT_PANEL_SIDE_MARGIN = 24;
const CHAT_PANEL_BOTTOM_GAP = 14;
const CHAT_PANEL_TOP_MARGIN = 8;

// A desktop pet must never become unreachable. These intervals bound how long
// it can stay lost after the OS drops its topmost state, minimizes it, moves it
// off screen, or the renderer dies.
const WINDOW_HEALTH_INTERVAL_MS = 2_000;
const READY_TO_SHOW_FALLBACK_MS = 8_000;
const RENDERER_RECOVERY_DELAY_MS = 1_000;
const RENDERER_RECOVERY_WINDOW_MS = 60_000;
const MAX_RENDERER_RESTARTS = 5;
const UNRESPONSIVE_GRACE_MS = 10_000;

interface ScheduledIdleActivity {
  config: IdleActivityConfig;
  nextAt: number;
}

let mainWindow: BrowserWindow | null = null;
let chatExpanded = false;
let tray: Tray | null = null;
let trayIconDataUrl: string | null = null;
let settings: PetSettings = { ...DEFAULT_SETTINGS };
let controlApi: ControlApi | null = null;
let moveTimer: ReturnType<typeof setInterval> | null = null;
let movingTo: { x: number; y: number } | null = null;
let hitRegions: HitRegions | null = null;
let mousePassthrough: boolean | null = null;
// Set while the renderer reports a pointer held on the pet. The timestamp
// lets a crashed or reloaded renderer release it instead of leaving the
// window solid forever.
let petDragActiveAt: number | null = null;
const PET_DRAG_MAX_MS = 30_000;
let mousePoll: ReturnType<typeof setInterval> | null = null;
let eventThreadCache: { agentId: string; threadId: string } | null = null;
let gazeIndex: number | null | undefined;
let gazeSentAt = 0;
let lastCursorPoint: { x: number; y: number } | null = null;
let lastCursorMoveAt = 0;
let lookSupportCache: { petId: string; supported: boolean } | null = null;
let lastUserActivityAt = Date.now();
let awaySince: number | null = null;
let hoverActive = false;
let hoverSince = 0;
let hoverTriggered = false;
let approachState: "idle" | "pending" | "out" | "pause" | "back" = "idle";
let approachArmed = true;
let approachSince = 0;
let approachPhaseAt = 0;
let approachHomeX = 0;
let approachHomeY = 0;
let approachCursorX = 0;
let approachCursorY = 0;
let approachScared = false;
let approachStillSince = 0;
let approachSeenCursorX = 0;
let approachSeenCursorY = 0;
let approachCooldownUntil = 0;
let activityTimer: ReturnType<typeof setInterval> | null = null;
let activitySchedule: ScheduledIdleActivity[] = [];
let activityCooldownUntil = 0;
let activityCheckRunning = false;
let activitySchedulerGeneration = 0;
let sleepScheduleTimer: ReturnType<typeof setInterval> | null = null;
let scheduledSleepActive = false;
let scheduledSleepSince = 0;
let sleepWakeUntil = 0;
let sleepScheduleRunning = false;

// Window-health bookkeeping. `petHidden` is the one way the pet may be
// invisible; every other disappearance is treated as a fault to repair.
let petHidden = false;
let petWindowReady = false;
let quitting = false;
let lastWindowHealthAt = 0;
let readyToShowTimer: ReturnType<typeof setTimeout> | null = null;
let rendererRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
let unresponsiveTimer: ReturnType<typeof setTimeout> | null = null;
let rendererRestarts: number[] = [];

const GAZE_DEAD_ZONE_PX = 16;
const GAZE_IDLE_DELAY_MS = 1_200;
const GAZE_MOVE_EPSILON_PX = 1;
const APPROACH_DWELL_MS = 700;
const APPROACH_SPEED = 120;
const APPROACH_RETURN_SPEED = 800;
const APPROACH_PAUSE_MS = 600;
const APPROACH_STOP_SHORT_PX = 50;
const APPROACH_REARM_PX = 40;
const APPROACH_SCARE_PX = 10;
const APPROACH_SETTLE_MS = 1_200;
const APPROACH_FLEE_SPEED = 1_200;

const bridge = new RendererBridge(() => mainWindow);

const notificationCenter = new NotificationCenter({
  present: presentNotification,
  forwardChoice: forwardNotificationChoice,
  log: (message, error) => console.warn(`[mcpet] ${message}:`, error),
});

const scriptRunner = new ScriptRunner({
  playStep: (step, signal) => playScriptStep(step, signal),
  log: (message, error) => console.warn(`[mcpet] ${message}:`, error),
});

const agentEventPipe = new AgentEventPipe({
  getSettings: () => settings,
  notify: (input) => {
    notificationCenter.notify(input);
  },
  sendToAgent: sendSystemEventToAgent,
  log: (message, error) => console.warn(`[mcpet] ${message}:`, error),
});

const webhook = new WebhookClient({
  getSettings: () => settings,
  log: (message, error) => console.warn(`[mcpet] ${message}:`, error),
});

function sendChatEvent(event: PetChatEvent): void {
  const petWindow = mainWindow;
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.webContents.send("pet:chat-event", event);
  }
}

const petChat = new PetChat({
  getSettings: () => settings,
  emit: sendChatEvent,
  getCallbackTarget: () =>
    controlApi
      ? {
          url: `http://127.0.0.1:${controlApi.port}/api/chat/callback`,
          token: controlApi.token,
        }
      : null,
});

function presentNotification(notification: PetNotification | null): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("pet:notification", notification);
  }
}

function serverBaseUrl(): string {
  return settings.server.url.replace(/\/+$/, "");
}

async function ensureEventThread(agentId: string): Promise<string> {
  if (settings.agentEvents.threadId) return settings.agentEvents.threadId;
  if (eventThreadCache?.agentId === agentId) return eventThreadCache.threadId;

  const base = serverBaseUrl();
  if (!isHttpUrl(base)) throw new Error("server.url must be an http(s) URL");

  const response = await fetch(`${base}${settings.server.threadsPath}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent_id: agentId, title: "Pet events" }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) {
    throw new Error(`failed to create event thread: HTTP ${response.status}`);
  }
  const data = (await response.json()) as { thread_id?: unknown };
  if (typeof data.thread_id !== "string" || !data.thread_id) {
    throw new Error("The host did not return a thread id");
  }
  eventThreadCache = { agentId, threadId: data.thread_id };
  return data.thread_id;
}

async function sendRunToThread(threadId: string, message: string): Promise<void> {
  const base = serverBaseUrl();
  if (!isHttpUrl(base)) throw new Error("server.url must be an http(s) URL");
  const response = await fetch(
    `${base}${settings.server.threadsPath}/${encodeURIComponent(threadId)}/run`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message,
        message_metadata: { hidden_from_chat: true },
      }),
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!response.ok) {
    throw new Error(`failed to start agent turn: HTTP ${response.status}`);
  }
}

async function sendSystemEventToAgent(message: string): Promise<void> {
  const agentId = settings.agentEvents.agentId.trim();
  if (!agentId) return;
  const threadId = await ensureEventThread(agentId);
  await sendRunToThread(threadId, message);
}

async function forwardNotificationChoice(
  notification: PetNotification,
  choice: PetNotificationChoice,
): Promise<void> {
  const explicitThread = notification.thread_id?.trim();
  let threadId = explicitThread || settings.agentEvents.threadId.trim();
  if (!threadId) {
    const agentId = settings.agentEvents.agentId.trim();
    if (!agentId) return;
    threadId = await ensureEventThread(agentId);
  }
  await sendRunToThread(
    threadId,
    `Notification "${notification.title}": the user chose "${choice.label}" (choice id: ${choice.id}).`,
  );
}

async function subscribeAgentEvents(input: {
  agentId: string;
  threadId?: string | null;
  eventTypes?: AgentEventType[];
}): Promise<PetSettings> {
  const eventTypes =
    input.eventTypes ??
    (settings.agentEvents.types.length > 0
      ? settings.agentEvents.types
      : DEFAULT_AGENT_EVENT_TYPES);
  eventThreadCache = null;
  return applySettings({
    ...settings,
    agentEvents: {
      ...settings.agentEvents,
      enabled: true,
      agentId: input.agentId.trim(),
      threadId:
        input.threadId === undefined
          ? settings.agentEvents.threadId
          : (input.threadId ?? "").trim(),
      types: Array.from(new Set(eventTypes)),
    },
  });
}

async function unsubscribeAgentEvents(): Promise<PetSettings> {
  eventThreadCache = null;
  return applySettings({
    ...settings,
    agentEvents: { ...settings.agentEvents, enabled: false },
  });
}

function activeFrame() {
  return getActivePet(settings.activePetId).frame;
}

function petWindowSize(scale: number): { width: number; height: number } {
  const frame = activeFrame();
  const petHeight = frame.height * scale;
  let width = Math.max(
    PET_WINDOW_MIN_WIDTH,
    Math.round(frame.width * scale + PET_WINDOW_SIDE_SPACE),
  );
  let height = Math.max(
    PET_WINDOW_MIN_HEIGHT,
    Math.round(petHeight + PET_WINDOW_TOP_SPACE),
  );
  if (chatExpanded) {
    width = Math.max(width, CHAT_PANEL_MAX_WIDTH + CHAT_PANEL_SIDE_MARGIN);
    height = Math.max(
      height,
      Math.round(
        petHeight +
          CHAT_PANEL_BOTTOM_GAP +
          CHAT_PANEL_MAX_HEIGHT +
          CHAT_PANEL_TOP_MARGIN,
      ),
    );
  }
  return { width, height };
}

function createWindow(): void {
  const workArea = screen.getPrimaryDisplay().workArea;
  const { width, height } = petWindowSize(settings.scale);
  const x = Math.max(workArea.x, workArea.x + workArea.width - width - 20);
  const y = Math.max(workArea.y, workArea.y + workArea.height - height - 20);

  petWindowReady = false;
  mainWindow = new BrowserWindow({
    x,
    y,
    width,
    height,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: settings.alwaysOnTop,
    title: "MCPet",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.setAlwaysOnTop(settings.alwaysOnTop, "floating");
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("did-finish-load", () => {
    gazeIndex = undefined;
    gazeSentAt = 0;
    lastCursorPoint = null;
    lastCursorMoveAt = 0;
    cancelApproach();
    resetHover();
    scheduledSleepActive = false;
    // A reload closes the chat and drops any drag without the renderer
    // reporting it.
    chatExpanded = false;
    petDragActiveAt = null;
    resizePetWindow();
    assertPetOnTop();
    presentNotification(notificationCenter.snapshot());
  });
  // A dead or hung renderer leaves a transparent window behind: the pet is
  // running but nothing is drawn. Recover it instead of waiting for a restart.
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    if (details.reason === "clean-exit") return;
    scheduleRendererRecovery(`renderer process gone (${details.reason})`);
  });
  mainWindow.webContents.on("unresponsive", () => {
    if (quitting || unresponsiveTimer !== null) return;
    // Give a busy renderer a moment to answer before reloading it.
    unresponsiveTimer = setTimeout(() => {
      unresponsiveTimer = null;
      scheduleRendererRecovery("renderer unresponsive");
    }, UNRESPONSIVE_GRACE_MS);
    unresponsiveTimer.unref?.();
  });
  mainWindow.webContents.on("responsive", () => {
    if (unresponsiveTimer === null) return;
    clearTimeout(unresponsiveTimer);
    unresponsiveTimer = null;
  });
  mainWindow.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, _url, isMainFrame) => {
      // -3 is ABORTED, which is normal for a superseded navigation.
      if (!isMainFrame || errorCode === -3) return;
      scheduleRendererRecovery(
        `renderer failed to load (${errorCode} ${errorDescription})`,
      );
    },
  );
  mainWindow.setIgnoreMouseEvents(true);
  mousePassthrough = true;

  if (readyToShowTimer !== null) {
    clearTimeout(readyToShowTimer);
    readyToShowTimer = null;
  }
  readyToShowTimer = setTimeout(() => {
    readyToShowTimer = null;
    const petWindow = mainWindow;
    if (!petWindow || petWindow.isDestroyed() || petHidden || petWindowReady) {
      return;
    }
    // `ready-to-show` never fired (a known Electron failure on hidden
    // windows); show anyway so a load stall cannot strand the pet.
    console.warn("[mcpet] window never became ready to show; showing it anyway");
    petWindowReady = true;
    petWindow.showInactive();
    assertPetOnTop();
    dismissTray();
  }, READY_TO_SHOW_FALLBACK_MS);
  readyToShowTimer.unref?.();

  mainWindow.once("ready-to-show", () => {
    if (readyToShowTimer !== null) {
      clearTimeout(readyToShowTimer);
      readyToShowTimer = null;
    }
    petWindowReady = true;
    mainWindow?.showInactive();
    assertPetOnTop();
    dismissTray();
  });

  // Showing the pet always means it belongs on top and in no tray.
  mainWindow.on("show", () => {
    if (petHidden) return;
    dismissTray();
    assertPetOnTop();
  });

  // Show Desktop (Win+D) and other shell commands can minimize every window.
  // A skipTaskbar window has no taskbar button to restore it, so put it back.
  mainWindow.on("minimize", () => {
    if (petHidden || quitting) return;
    setImmediate(() => {
      const petWindow = mainWindow;
      if (!petWindow || petWindow.isDestroyed() || petHidden || quitting) return;
      petWindow.restore();
      petWindow.showInactive();
      assertPetOnTop();
    });
  });

  mainWindow.on("closed", () => {
    if (readyToShowTimer !== null) {
      clearTimeout(readyToShowTimer);
      readyToShowTimer = null;
    }
    if (rendererRecoveryTimer !== null) {
      clearTimeout(rendererRecoveryTimer);
      rendererRecoveryTimer = null;
    }
    if (unresponsiveTimer !== null) {
      clearTimeout(unresponsiveTimer);
      unresponsiveTimer = null;
    }
    cancelSmoothMove(false);
    cancelApproach();
    resetHover();
    bridge.rejectAll("pet window closed");
    hitRegions = null;
    petDragActiveAt = null;
    mousePassthrough = null;
    gazeIndex = undefined;
    gazeSentAt = 0;
    lastCursorPoint = null;
    lastCursorMoveAt = 0;
    lastUserActivityAt = Date.now();
    awaySince = null;
    scheduledSleepActive = false;
    chatExpanded = false;
    petWindowReady = false;
    petHidden = false;
    mainWindow = null;
  });

  const rendererUrl = process.env["ELECTRON_RENDERER_URL"];
  if (rendererUrl) {
    void mainWindow.loadURL(rendererUrl);
  } else {
    void mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }
}

function displayWorkAreas(): Rect[] {
  return screen.getAllDisplays().map((display) => display.workArea);
}

function petWindowVisible(): boolean {
  return (
    !petHidden &&
    mainWindow !== null &&
    !mainWindow.isDestroyed() &&
    !mainWindow.isMinimized() &&
    mainWindow.isVisible()
  );
}

function dismissTray(): void {
  tray?.destroy();
  tray = null;
}

/** Ask the renderer for a fresh frame without tripping over a closing window. */
function repaintPetWindow(): void {
  const petWindow = mainWindow;
  if (!petWindow || petWindow.isDestroyed() || petWindow.webContents.isDestroyed()) {
    return;
  }
  petWindow.webContents.invalidate();
}

/**
 * Keep the pet above normal windows. Windows can silently drop the topmost
 * style after shell/activation changes (this API reads the native style), so
 * compare before re-asserting instead of trusting Electron's cached flag.
 */
function assertPetOnTop(): void {
  const petWindow = mainWindow;
  if (!petWindow || petWindow.isDestroyed() || !settings.alwaysOnTop) return;
  petWindow.setAlwaysOnTop(true, "floating");
  petWindow.moveTop();
}

/** Pull the window back if a monitor change or bad drag left it off screen. */
function recoverWindowOnScreen(): boolean {
  const petWindow = mainWindow;
  if (!petWindow || petWindow.isDestroyed()) return false;
  const bounds = petWindow.getBounds();
  const next = recoverWindowPosition(bounds, displayWorkAreas());
  if (!next) return false;
  console.warn(
    `[mcpet] pet window was off screen at ${bounds.x},${bounds.y}; moving it to ${next.x},${next.y}`,
  );
  petWindow.setBounds({ ...bounds, x: next.x, y: next.y });
  return true;
}

/**
 * Repair the states that make the pet look like it vanished while the app is
 * still running: minimized by the shell, demoted below other windows, or
 * stranded on a display that no longer exists.
 */
function ensureWindowHealthy(): void {
  const petWindow = mainWindow;
  if (!petWindow || petWindow.isDestroyed() || quitting || !petWindowReady) {
    return;
  }

  if (!petHidden) {
    if (petWindow.isMinimized()) {
      petWindow.restore();
      petWindow.showInactive();
      repaintPetWindow();
      assertPetOnTop();
    }
    if (!petWindow.isVisible()) {
      petWindow.showInactive();
      // A transparent window can come back from the shell without a frame;
      // ask the renderer for a fresh paint.
      repaintPetWindow();
    }
    if (settings.alwaysOnTop && !petWindow.isAlwaysOnTop()) {
      console.warn("[mcpet] pet window lost always-on-top; restoring it");
      assertPetOnTop();
    }
  }

  recoverWindowOnScreen();
}

/**
 * A renderer that crashes or hangs leaves a transparent window behind: the app
 * looks alive but the pet is not drawn. Reload a bounded number of times so a
 * persistent failure cannot spin the CPU.
 */
function scheduleRendererRecovery(reason: string): void {
  if (quitting || rendererRecoveryTimer !== null) return;
  const petWindow = mainWindow;
  if (!petWindow || petWindow.isDestroyed()) return;

  const now = Date.now();
  rendererRestarts = rendererRestarts.filter(
    (startedAt) => now - startedAt < RENDERER_RECOVERY_WINDOW_MS,
  );
  if (rendererRestarts.length >= MAX_RENDERER_RESTARTS) {
    console.error(
      `[mcpet] ${reason}; the renderer failed ${rendererRestarts.length} times in a minute, not reloading again`,
    );
    return;
  }
  rendererRestarts.push(now);
  console.warn(`[mcpet] ${reason}; reloading the pet`);

  rendererRecoveryTimer = setTimeout(() => {
    rendererRecoveryTimer = null;
    const liveWindow = mainWindow;
    if (!liveWindow || liveWindow.isDestroyed() || quitting) return;
    if (liveWindow.webContents.isDestroyed()) return;
    liveWindow.webContents.reload();
    if (!petHidden) {
      liveWindow.showInactive();
      assertPetOnTop();
    }
  }, RENDERER_RECOVERY_DELAY_MS);
  rendererRecoveryTimer.unref?.();
}

function refreshTrayMenu(): void {
  if (!tray) return;
  const visible = petWindowVisible();
  tray.setToolTip(visible ? "MCPet" : "MCPet (hidden)");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: visible ? "Hide pet" : "Show pet",
        click: () => (visible ? hidePet() : showPet()),
      },
      { type: "separator" },
      { label: "Quit MCPet", click: () => app.quit() },
    ]),
  );
}

function showPet(): void {
  if (quitting) return;
  const petWindow = mainWindow;
  if (!petWindow || petWindow.isDestroyed()) {
    // The window can be gone while the app kept running. Returning here would
    // leave the tray pointing at nothing, so rebuild the pet instead.
    petHidden = false;
    createWindow();
    return;
  }

  petHidden = false;
  if (petWindow.isMinimized()) petWindow.restore();
  recoverWindowOnScreen();
  petWindow.showInactive();
  if (!petWindow.isVisible()) petWindow.show();
  repaintPetWindow();
  assertPetOnTop();
  // Only retire the tray once the pet is really back. If showing failed, the
  // tray stays so the user can try again.
  if (petWindow.isVisible() && !petWindow.isMinimized()) dismissTray();
  refreshTrayMenu();
}

function hidePet(): void {
  const petWindow = mainWindow;
  if (!petWindow || petWindow.isDestroyed()) return;
  // The tray is the only way back; never hide without it.
  petHidden = true;
  createTray();
  if (!tray) {
    petHidden = false;
    notificationCenter.notify({
      title: "Couldn't hide the pet",
      body: "The tray icon isn't available, so the pet stays on screen.",
      severity: "warning",
      source: "system",
      ttl_ms: 5_000,
    });
    return;
  }
  cancelApproach();
  resetHover();
  petWindow.hide();
  refreshTrayMenu();
}

function togglePetVisibility(): void {
  if (petWindowVisible()) hidePet();
  else showPet();
}

function createTray(): void {
  if (tray) return;
  const icon = nativeImage.createFromDataURL(
    trayIconDataUrl ?? TRAY_ICON_DATA_URL,
  );
  // macOS menu-bar icons are template images; Windows/Linux keep the color.
  if (process.platform === "darwin") icon.setTemplateImage(true);
  try {
    tray = new Tray(icon);
  } catch (error) {
    console.error("[mcpet] tray unavailable:", error);
    tray = null;
    return;
  }
  tray.setToolTip("MCPet");
  // macOS opens the context menu on click when one is set; elsewhere a
  // left-click toggles the pet and right-click opens the menu.
  if (process.platform !== "darwin") {
    tray.on("click", togglePetVisibility);
  }
  refreshTrayMenu();
}

function toHitRect(value: unknown): HitRect | null {
  if (!value || typeof value !== "object") return null;
  const rect = value as Record<string, unknown>;
  const numbers = [rect.x, rect.y, rect.width, rect.height];
  if (!numbers.every((entry) => typeof entry === "number" && Number.isFinite(entry))) {
    return null;
  }
  return {
    x: rect.x as number,
    y: rect.y as number,
    width: Math.max(0, rect.width as number),
    height: Math.max(0, rect.height as number),
  };
}

function updateMousePassthrough(): void {
  const petWindow = mainWindow;
  if (!petWindow || petWindow.isDestroyed()) return;

  if (petDragActiveAt !== null && Date.now() - petDragActiveAt > PET_DRAG_MAX_MS) {
    petDragActiveAt = null;
  }
  const ignore = shouldIgnoreMouse(
    hitRegions,
    petWindow.getBounds(),
    screen.getCursorScreenPoint(),
    petDragActiveAt !== null,
  );

  if (mousePassthrough === ignore) return;
  mousePassthrough = ignore;
  petWindow.setIgnoreMouseEvents(ignore);
}

function resizePetWindow(): void {
  const petWindow = mainWindow;
  if (!petWindow || petWindow.isDestroyed()) return;

  const bounds = petWindow.getBounds();
  const workArea = screen.getDisplayNearestPoint({
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height,
  }).workArea;
  // A chat-sized window can exceed a small work area; cap it there and let
  // the renderer shrink the transcript to the remaining space.
  const desired = petWindowSize(settings.scale);
  const width = chatExpanded
    ? Math.min(desired.width, workArea.width)
    : desired.width;
  const height = chatExpanded
    ? Math.min(desired.height, workArea.height)
    : desired.height;
  if (bounds.width === width && bounds.height === height) return;

  const x = Math.round(bounds.x + (bounds.width - width) / 2);
  const y = bounds.y + bounds.height - height;

  const clampedX = Math.min(
    Math.max(x, workArea.x),
    Math.max(workArea.x, workArea.x + workArea.width - width),
  );
  const clampedY = Math.min(
    Math.max(y, workArea.y),
    Math.max(workArea.y, workArea.y + workArea.height - height),
  );

  petWindow.setBounds({ x: clampedX, y: clampedY, width, height });
}

function applySettings(next: PetSettings): PetSettings {
  cancelSmoothMove(true);
  cancelApproach();
  resetHover();
  const previous = settings;
  settings = saveSettings(next);
  const petWindow = mainWindow;
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.setAlwaysOnTop(settings.alwaysOnTop, "floating");
    resizePetWindow();
    petWindow.webContents.send("pet:settings-changed", settings);
  }

  const eventSettingsChanged =
    previous.agentEvents.enabled !== settings.agentEvents.enabled ||
    previous.agentEvents.agentId !== settings.agentEvents.agentId ||
    previous.agentEvents.threadId !== settings.agentEvents.threadId ||
    previous.server.url !== settings.server.url ||
    previous.agentEvents.types.join("|") !== settings.agentEvents.types.join("|");
  if (eventSettingsChanged) {
    if (
      previous.agentEvents.agentId !== settings.agentEvents.agentId ||
      previous.agentEvents.threadId !== settings.agentEvents.threadId
    ) {
      eventThreadCache = null;
    }
    agentEventPipe.restart();
  }

  if (
    JSON.stringify(previous.idleActivities) !==
    JSON.stringify(settings.idleActivities)
  ) {
    restartActivityScheduler();
  }

  void updateSleepSchedule();
  return settings;
}

function petWindowStatus(): PetStatus["window"] {
  const petWindow = mainWindow;
  if (!petWindow || petWindow.isDestroyed()) return null;
  const bounds = petWindow.getBounds();
  return {
    ...bounds,
    visible: petWindow.isVisible(),
    minimized: petWindow.isMinimized(),
    alwaysOnTop: petWindow.isAlwaysOnTop(),
    onScreen: isWindowOnScreen(bounds, displayWorkAreas()),
  };
}

async function getStatus(): Promise<PetStatus> {
  let rendererState: {
    currentAction?: string;
    bubble?: string | null;
    lookAngle?: number | null;
    action?: PetActionState;
  } = {};
  try {
    rendererState = (await bridge.send("status", {}, 2_000)) as typeof rendererState;
  } catch {
    // The renderer may still be loading; report the idle state.
  }

  const currentAction =
    typeof rendererState.currentAction === "string"
      ? rendererState.currentAction
      : "idle";
  const rawAction = rendererState.action;
  const action: PetActionState =
    rawAction && typeof rawAction === "object"
      ? {
          id: typeof rawAction.id === "string" ? rawAction.id : currentAction,
          duration_ms: rawAction.duration_ms ?? null,
          started_at: rawAction.started_at ?? null,
          ends_at: rawAction.ends_at ?? null,
          remaining_ms: rawAction.remaining_ms ?? null,
        }
      : {
          id: currentAction,
          duration_ms: null,
          started_at: null,
          ends_at: null,
          remaining_ms: null,
        };

  return {
    ok: true,
    app: "mcpet",
    version: app.getVersion(),
    pet: getActivePet(settings.activePetId),
    pets: listPets(),
    settings,
    currentAction,
    action,
    bubble: rendererState.bubble ?? null,
    lookAngle: rendererState.lookAngle ?? null,
    window: petWindowStatus(),
    moving: movingTo !== null,
    moveTarget: movingTo,
    notification: notificationCenter.snapshot(),
    script: scriptRunner.snapshot(),
    agentEvents: {
      enabled: settings.agentEvents.enabled,
      agentId: settings.agentEvents.agentId,
      threadId: settings.agentEvents.threadId,
      eventTypes: settings.agentEvents.types,
    },
    userStatus: (() => {
      const now = Date.now();
      const idleForMs = Math.max(0, now - lastUserActivityAt);
      const away = awaySince !== null;
      return {
        away,
        atComputer: !away,
        state: userStateFor(idleForMs, away),
        idleForMs,
        awayForMs:
          awaySince === null ? null : Math.max(0, now - awaySince),
        awayAfterMs: settings.awayTimeoutMs,
      };
    })(),
  };
}

function petSupportsLook(): boolean {
  const petId = settings.activePetId;
  if (lookSupportCache?.petId === petId) return lookSupportCache.supported;

  const pet = getActivePet(petId);
  const supported =
    pet.spriteVersionNumber === 2 &&
    pet.frame.columns === 8 &&
    pet.frame.rows >= 11;
  lookSupportCache = { petId, supported };
  return supported;
}

function getActionCatalog(): PetActionDescriptor[] {
  return describePetActions(getActivePet(settings.activePetId));
}

function randomActivityDelay(config: IdleActivityConfig): number {
  const span = Math.max(0, config.maxDelayMs - config.minDelayMs);
  return config.minDelayMs + Math.random() * span;
}

function hoverEnabled(): boolean {
  return Boolean(settings.hoverAction) && settings.hoverDelayMs > 0;
}

function stopActivityScheduler(): void {
  activitySchedulerGeneration += 1;
  if (activityTimer !== null) {
    clearInterval(activityTimer);
    activityTimer = null;
  }
  activitySchedule = [];
  activityCooldownUntil = 0;
  activityCheckRunning = false;
}

async function rendererIsBusy(): Promise<boolean> {
  try {
    const status = (await bridge.send("status", {}, 700)) as {
      currentAction?: string;
      action?: { remaining_ms?: number | null };
    };
    return (
      (typeof status.currentAction === "string" &&
        status.currentAction !== "idle") ||
      (status.action?.remaining_ms ?? null) !== null
    );
  } catch {
    // If the renderer cannot answer, do not start an activity over it.
    return true;
  }
}

async function checkIdleActivities(): Promise<void> {
  if (activityCheckRunning) return;
  const petWindow = mainWindow;
  if (!petWindow || petWindow.isDestroyed() || petWindow.webContents.isLoading()) {
    return;
  }
  const generation = activitySchedulerGeneration;
  const now = Date.now();
  if (now < activityCooldownUntil) return;

  const present = awaySince === null;
  const due = activitySchedule.filter(
    (entry) =>
      entry.nextAt <= now &&
      (entry.config.when === "any" ||
        (entry.config.when === "present" && present) ||
        (entry.config.when === "away" && !present)),
  );
  if (due.length === 0) return;

  const mainBusy =
    movingTo !== null ||
    scriptRunner.snapshot() !== null ||
    notificationCenter.snapshot() !== null ||
    (hoverActive && hoverEnabled()) ||
    approachState !== "idle";

  activityCheckRunning = true;
  let busy = mainBusy;
  try {
    if (!mainBusy) busy = await rendererIsBusy();
  } finally {
    activityCheckRunning = false;
  }

  if (
    generation !== activitySchedulerGeneration ||
    petWindow.isDestroyed() ||
    petWindow.webContents.isLoading() ||
    settings.idleActivities.length === 0
  ) {
    return;
  }

  if (busy) {
    // Pause leaves the due activity pending for the next idle tick.
    // Suppress treats the missed occurrence as skipped and reschedules it.
    if (settings.duringAction.idleActivities === "suppress") {
      const rescheduleAt = Date.now();
      for (const entry of due) {
        entry.nextAt = rescheduleAt + randomActivityDelay(entry.config);
      }
    }
    return;
  }

  const entry = due[Math.floor(Math.random() * due.length)];
  entry.nextAt = Date.now() + randomActivityDelay(entry.config);

  const action = getActionCatalog().find(
    (candidate) => candidate.id === entry.config.action,
  );
  if (!action) return;

  const durationMs = Math.min(
    MAX_ACTION_DURATION_MS,
    Math.max(
      MIN_ACTION_DURATION_MS,
      entry.config.durationMs ?? action.cycle_ms,
    ),
  );
  const message = entry.config.message;
  const event: PetActivityEvent = {
    action: action.id,
    durationMs,
    ...(message ? { message } : {}),
    ...(message && entry.config.messageTtlMs !== undefined
      ? { messageTtlMs: entry.config.messageTtlMs }
      : {}),
  };
  activityCooldownUntil = Date.now() + durationMs + 3_000;
  petWindow.webContents.send("pet:activity", event);
}

function restartActivityScheduler(): void {
  stopActivityScheduler();
  if (settings.idleActivities.length === 0) return;

  const now = Date.now();
  activitySchedule = settings.idleActivities.map((config) => ({
    config,
    nextAt: now + randomActivityDelay(config),
  }));
  activityTimer = setInterval(() => {
    void checkIdleActivities();
  }, 1_000);
  activityTimer.unref?.();
}

function clockMinutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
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
    return null;
  }
  return hours * 60 + minutes;
}

function sleepWindowAt(
  now: Date,
): { active: boolean; endAt: number } {
  const start = clockMinutes(settings.sleepSchedule.start);
  const end = clockMinutes(settings.sleepSchedule.end);
  if (start === null || end === null || start === end) {
    return { active: false, endAt: 0 };
  }

  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const endHour = Math.floor(end / 60);
  const endMinute = end % 60;
  const endAt = (dayOffset: number): number => {
    const value = new Date(now);
    value.setDate(value.getDate() + dayOffset);
    value.setHours(endHour, endMinute, 0, 0);
    return value.getTime();
  };

  if (start < end) {
    return {
      active: nowMinutes >= start && nowMinutes < end,
      endAt: nowMinutes >= start && nowMinutes < end ? endAt(0) : 0,
    };
  }

  const active = nowMinutes >= start || nowMinutes < end;
  return {
    active,
    endAt: active ? (nowMinutes >= start ? endAt(1) : endAt(0)) : 0,
  };
}

function resetSleepIdleTimer(): void {
  if (!settings.sleepSchedule.enabled) return;
  const scheduleWindow = sleepWindowAt(new Date());
  if (!scheduleWindow.active) return;
  sleepWakeUntil = Date.now() + settings.sleepSchedule.resleepAfterMs;
}

function markSleepInteraction(): void {
  resetSleepIdleTimer();
  scheduledSleepActive = false;
  scheduledSleepSince = 0;
}

function stopScheduledSleep(): void {
  scheduledSleepSince = 0;
  if (!scheduledSleepActive) return;
  scheduledSleepActive = false;
  const petWindow = mainWindow;
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.webContents.send("pet:sleep-mode", { active: false });
  }
}

async function rendererState(): Promise<{
  currentAction: string;
  remainingMs: number | null;
} | null> {
  try {
    const status = (await bridge.send("status", {}, 700)) as {
      currentAction?: string;
      action?: { remaining_ms?: number | null };
    };
    return {
      currentAction:
        typeof status.currentAction === "string"
          ? status.currentAction
          : "idle",
      remainingMs: status.action?.remaining_ms ?? null,
    };
  } catch {
    return null;
  }
}

async function updateSleepSchedule(): Promise<void> {
  const petWindow = mainWindow;
  if (!petWindow || petWindow.isDestroyed() || petWindow.webContents.isLoading()) {
    return;
  }

  const schedule = settings.sleepSchedule;
  if (
    !schedule.enabled ||
    !getActivePet(settings.activePetId).animations.sleep
  ) {
    sleepWakeUntil = 0;
    stopScheduledSleep();
    return;
  }

  const window = sleepWindowAt(new Date());
  if (!window.active) {
    sleepWakeUntil = 0;
    stopScheduledSleep();
    return;
  }

  if (scheduledSleepActive) {
    if (Date.now() - scheduledSleepSince < 2_000 || sleepScheduleRunning) return;
    sleepScheduleRunning = true;
    let state: Awaited<ReturnType<typeof rendererState>> = null;
    try {
      state = await rendererState();
    } finally {
      sleepScheduleRunning = false;
    }
    if (!state || state.currentAction === "sleep") return;
    // The renderer missed the sleep event or woke without notifying us.
    scheduledSleepActive = false;
    scheduledSleepSince = 0;
  }

  if (Date.now() < sleepWakeUntil || sleepScheduleRunning) return;

  const mainBusy =
    movingTo !== null ||
    scriptRunner.snapshot() !== null ||
    notificationCenter.snapshot() !== null ||
    (hoverActive && hoverEnabled()) ||
    approachState !== "idle";
  if (mainBusy) return;

  sleepScheduleRunning = true;
  let state: Awaited<ReturnType<typeof rendererState>> = null;
  try {
    state = await rendererState();
  } finally {
    sleepScheduleRunning = false;
  }
  if (
    !state ||
    state.currentAction !== "idle" ||
    state.remainingMs !== null
  ) {
    return;
  }

  if (
    !settings.sleepSchedule.enabled ||
    scheduledSleepActive ||
    Date.now() < sleepWakeUntil
  ) {
    return;
  }
  const after = sleepWindowAt(new Date());
  if (!after.active) return;

  const target = mainWindow;
  if (!target || target.isDestroyed() || target.webContents.isLoading()) return;
  scheduledSleepActive = true;
  scheduledSleepSince = Date.now();
  target.webContents.send("pet:sleep-mode", { active: true });
}

function startSleepSchedule(): void {
  stopSleepSchedule();
  sleepScheduleTimer = setInterval(() => {
    void updateSleepSchedule();
  }, 5_000);
  sleepScheduleTimer.unref?.();
  void updateSleepSchedule();
}

function stopSleepSchedule(): void {
  if (sleepScheduleTimer !== null) {
    clearInterval(sleepScheduleTimer);
    sleepScheduleTimer = null;
  }
  scheduledSleepActive = false;
  scheduledSleepSince = 0;
  sleepWakeUntil = 0;
  sleepScheduleRunning = false;
}

function sendPresence(event: PetPresenceEvent): void {
  const petWindow = mainWindow;
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.webContents.send("pet:presence", event);
  }
}

function userStateFor(idleMs: number, away: boolean): "active" | "idle" | "away" {
  if (away) return "away";
  const idleAfterMs = Math.min(
    60_000,
    Math.max(1, Math.round(settings.awayTimeoutMs / 2)),
  );
  return idleMs >= idleAfterMs ? "idle" : "active";
}

function updatePresence(): void {
  const now = Date.now();
  // System-wide time since the last mouse or keyboard input. This counts
  // typing in any app, not just cursor movement in the pet window.
  const idleMs = powerMonitor.getSystemIdleTime() * 1_000;
  lastUserActivityAt = now - idleMs;

  if (awaySince !== null) {
    if (idleMs < settings.awayTimeoutMs) {
      awaySince = null;
      sendPresence({ away: false, returned: true });
    }
  } else if (idleMs >= settings.awayTimeoutMs) {
    awaySince = now;
    sendPresence({ away: true, returned: false });
  }

  webhook.observe({
    state: userStateFor(idleMs, awaySince !== null),
    away: awaySince !== null,
    idleForMs: idleMs,
    awayForMs: awaySince === null ? null : Math.max(0, now - awaySince),
    at: now,
  });
}

function resetHover(): void {
  hoverActive = false;
  hoverSince = 0;
  hoverTriggered = false;
}

function updateHover(): void {
  const petWindow = mainWindow;
  const rect = hitRegions?.pet;
  if (
    !petWindow ||
    petWindow.isDestroyed() ||
    !petWindow.isVisible() ||
    !rect ||
    approachState !== "idle"
  ) {
    resetHover();
    return;
  }

  const bounds = petWindow.getBounds();
  const cursor = screen.getCursorScreenPoint();
  const centerX = bounds.x + rect.x + rect.width / 2;
  const centerY = bounds.y + rect.y + rect.height / 2;
  const inside =
    cursor.x >= bounds.x + rect.x &&
    cursor.x <= bounds.x + rect.x + rect.width &&
    cursor.y >= bounds.y + rect.y &&
    cursor.y <= bounds.y + rect.y + rect.height;

  if (!inside) {
    resetHover();
    return;
  }

  const now = Date.now();
  if (!hoverActive) {
    hoverActive = true;
    hoverSince = now;
    hoverTriggered = false;
  }

  if (
    !hoverTriggered &&
    hoverEnabled() &&
    now - hoverSince >= settings.hoverDelayMs
  ) {
    hoverTriggered = true;
    let jumpX = cursor.x - centerX;
    // Never leap downward: the pet sits on the window's bottom edge.
    let jumpY = Math.min(0, cursor.y - centerY);
    const leapLength = Math.hypot(jumpX, jumpY);
    if (leapLength > 100) {
      jumpX = (jumpX / leapLength) * 100;
      jumpY = (jumpY / leapLength) * 100;
    }
    const event: PetHoverEvent = {
      action: settings.hoverAction,
      jumpX: Math.round(jumpX),
      jumpY: Math.round(jumpY),
    };
    petWindow.webContents.send("pet:hover", event);
  }
}

function cancelApproach(): void {
  const wasActive = approachState !== "idle";
  approachState = "idle";
  approachSince = 0;
  approachPhaseAt = 0;
  approachScared = false;
  // Only an interrupted approach disarms. Loads and settings changes while
  // idle must not leave the feature stuck off.
  if (wasActive) approachArmed = false;
}

function fleeApproach(now: number): void {
  if (approachState !== "out" && approachState !== "pause") return;
  approachScared = true;
  approachState = "back";
  approachPhaseAt = now;
  const movement = movePetTo(
    Math.round(approachHomeX),
    Math.round(approachHomeY),
    APPROACH_FLEE_SPEED,
  );
  if (!movement.moving) approachState = "idle";
}

function startApproachSegment(
  cursorX: number,
  cursorY: number,
  currentX: number,
  currentY: number,
): void {
  approachCursorX = cursorX;
  approachCursorY = cursorY;

  const dx = cursorX - currentX;
  const dy = cursorY - currentY;
  const distance = Math.hypot(dx, dy);
  const homeDistance = Math.hypot(
    currentX - approachHomeX,
    currentY - approachHomeY,
  );
  const remaining = Math.max(
    0,
    settings.approachDistancePx - homeDistance,
  );

  if (distance <= APPROACH_STOP_SHORT_PX || remaining < 10) {
    approachState = "pause";
    approachPhaseAt = Date.now();
    return;
  }

  const travel = Math.min(remaining, distance - APPROACH_STOP_SHORT_PX);
  const targetX = currentX + (dx / distance) * travel;
  const targetY = currentY + (dy / distance) * travel;
  // Short creeps stay slow; long approaches finish in roughly five seconds.
  const approachSpeed = Math.min(600, Math.max(APPROACH_SPEED, travel / 5));
  const movement = movePetTo(
    Math.round(targetX),
    Math.round(targetY),
    Math.round(approachSpeed),
  );
  if (!movement.moving) {
    approachState = "pause";
    approachPhaseAt = Date.now();
    return;
  }

  approachState = "out";
  approachPhaseAt = Date.now();
}

function advanceApproach(
  now: number,
  cursorX: number,
  cursorY: number,
): void {
  if (approachState === "idle" || approachState === "pending") return;

  const startled =
    Math.hypot(cursorX - approachCursorX, cursorY - approachCursorY) >=
    APPROACH_SCARE_PX;

  if (approachState === "out") {
    if (startled) {
      fleeApproach(now);
      return;
    }
    if (movingTo !== null) return;
    approachState = "pause";
    approachPhaseAt = now;
    return;
  }

  if (approachState === "pause") {
    if (startled) {
      fleeApproach(now);
      return;
    }
    if (now - approachPhaseAt >= APPROACH_PAUSE_MS) {
      approachState = "back";
      approachPhaseAt = now;
      const movement = movePetTo(
        Math.round(approachHomeX),
        Math.round(approachHomeY),
        APPROACH_RETURN_SPEED,
      );
      if (!movement.moving) approachState = "idle";
    }
    return;
  }

  if (approachState === "back") {
    if (movingTo === null) {
      approachState = "idle";
      approachPhaseAt = 0;
    }
  }
}

async function beginApproach(
  cursorX: number,
  cursorY: number,
  distance: number,
  homeX: number,
  homeY: number,
): Promise<void> {
  if (approachState !== "idle") return;
  approachState = "pending";

  if (movingTo !== null || scriptRunner.snapshot() !== null) {
    approachState = "idle";
    return;
  }

  let status: {
    currentAction?: string;
    action?: { remaining_ms?: number | null };
  };
  try {
    status = (await bridge.send("status", {}, 700)) as typeof status;
  } catch {
    approachState = "idle";
    return;
  }

  if (approachState !== "pending") return;
  if (
    status.currentAction !== "idle" ||
    (status.action?.remaining_ms ?? null) !== null
  ) {
    approachState = "idle";
    return;
  }

  if (distance <= APPROACH_STOP_SHORT_PX) {
    approachState = "idle";
    return;
  }

  resetHover();

  approachHomeX = homeX;
  approachHomeY = homeY;
  approachScared = false;
  approachCooldownUntil = Date.now() + settings.approachCooldownMs;
  startApproachSegment(cursorX, cursorY, homeX, homeY);
}

function updateApproach(): void {
  const now = Date.now();
  const petWindow = mainWindow;
  const rect = hitRegions?.pet;
  if (!petWindow || petWindow.isDestroyed() || !rect) {
    if (approachState !== "idle") cancelApproach();
    approachSince = 0;
    return;
  }

  if (!petWindow.isVisible()) {
    // A hidden pet must not creep or react to the cursor.
    if (approachState !== "idle") cancelApproach();
    approachSince = 0;
    return;
  }

  if (settings.approachRadiusPx <= 0) {
    if (approachState !== "idle") cancelApproach();
    approachSince = 0;
    return;
  }

  const bounds = petWindow.getBounds();
  const cursor = screen.getCursorScreenPoint();
  const centerX = bounds.x + rect.x + rect.width / 2;
  const centerY = bounds.y + rect.y + rect.height / 2;

  const insidePet =
    cursor.x >= bounds.x + rect.x &&
    cursor.x <= bounds.x + rect.x + rect.width &&
    cursor.y >= bounds.y + rect.y &&
    cursor.y <= bounds.y + rect.y + rect.height;
  const inHoverZone =
    Math.abs(cursor.x - centerX) <= rect.width * 0.25 &&
    Math.abs(cursor.y - centerY) <= rect.height * 0.25;

  if (inHoverZone) {
    // The cursor landed on the pet's face: abandon any creep/return and let
    // the hover reaction take over.
    if (approachState !== "idle") {
      cancelApproach();
      cancelSmoothMove(true);
    }
    approachSince = 0;
    return;
  }

  if (approachStillSince === 0) {
    approachSeenCursorX = cursor.x;
    approachSeenCursorY = cursor.y;
    approachStillSince = now;
  } else if (
    Math.hypot(
      cursor.x - approachSeenCursorX,
      cursor.y - approachSeenCursorY,
    ) >= 2
  ) {
    approachSeenCursorX = cursor.x;
    approachSeenCursorY = cursor.y;
    approachStillSince = now;
  }

  advanceApproach(now, cursor.x, cursor.y);

  const dx = cursor.x - centerX;
  const dy = cursor.y - centerY;
  const distance = Math.hypot(dx, dy);

  if (distance > settings.approachRadiusPx) {
    approachArmed = true;
    approachScared = false;
    approachSince = 0;
    return;
  }
  if (approachState === "idle" && !approachArmed) {
    // After a scare, wait for the cursor to settle before cautiously trying
    // again. After a normal approach, any fresh cursor movement re-arms.
    if (approachScared) {
      if (now - approachStillSince >= APPROACH_SETTLE_MS) {
        approachArmed = true;
        approachScared = false;
        approachSince = 0;
      }
    } else {
      const moved = Math.hypot(
        cursor.x - approachCursorX,
        cursor.y - approachCursorY,
      );
      if (moved >= APPROACH_REARM_PX) {
        approachArmed = true;
        approachSince = 0;
      }
    }
  }
  if (insidePet) {
    approachSince = 0;
    return;
  }
  if (approachState !== "idle" || !approachArmed) return;

  if (approachSince === 0) {
    approachSince = now;
    return;
  }
  if (now - approachSince < APPROACH_DWELL_MS) return;

  approachArmed = false;
  approachSince = 0;
  if (now < approachCooldownUntil) {
    // A creep started recently. Swallow this dwell, forget any scare, and
    // require a fresh cursor move after the cooldown so the pet does not fire
    // the moment the cooldown ends.
    approachScared = false;
    approachCursorX = cursor.x;
    approachCursorY = cursor.y;
    return;
  }
  void beginApproach(cursor.x, cursor.y, distance, centerX, centerY);
}

function sendGaze(index: number | null): void {
  const now = Date.now();
  // Resend an unchanged pose once a second so a renderer reload cannot leave
  // the gaze stuck on a stale direction.
  if (gazeIndex === index && now - gazeSentAt < 1_000) return;
  gazeIndex = index;
  gazeSentAt = now;
  const petWindow = mainWindow;
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.webContents.send("pet:gaze", index);
  }
}

function updateGaze(): void {
  const petWindow = mainWindow;
  if (!petWindow || petWindow.isDestroyed()) return;
  if (!petSupportsLook()) {
    sendGaze(null);
    return;
  }

  const bounds = petWindow.getBounds();
  const petRect = hitRegions?.pet ?? null;
  const originX =
    bounds.x + (petRect ? petRect.x + petRect.width / 2 : bounds.width / 2);
  const originY =
    bounds.y +
    (petRect
      ? petRect.y + petRect.height * 0.48
      : bounds.height - (activeFrame().height * settings.scale) / 2);

  const cursor = screen.getCursorScreenPoint();
  const now = Date.now();

  if (!lastCursorPoint) {
    // Start idle; only actual cursor movement should trigger a glance.
    lastCursorPoint = { x: cursor.x, y: cursor.y };
    lastCursorMoveAt = 0;
  } else if (
    Math.hypot(cursor.x - lastCursorPoint.x, cursor.y - lastCursorPoint.y) >=
    GAZE_MOVE_EPSILON_PX
  ) {
    lastCursorPoint = { x: cursor.x, y: cursor.y };
    lastCursorMoveAt = now;
  }

  if (now - lastCursorMoveAt >= GAZE_IDLE_DELAY_MS) {
    sendGaze(null);
    return;
  }

  const dx = cursor.x - originX;
  const dy = cursor.y - originY;
  if (Math.hypot(dx, dy) < GAZE_DEAD_ZONE_PX) {
    sendGaze(null);
    return;
  }

  const degrees = (Math.atan2(dx, -dy) * 180) / Math.PI;
  const normalized = (degrees + 360) % 360;
  const index =
    Math.round(normalized / LOOK_ANGLE_STEP) % LOOK_ANGLES.length;
  sendGaze(index);
}

function setPetScale(scale: number): { scale: number } {
  applySettings({ ...settings, scale });
  return { scale: settings.scale };
}

async function openValidatedUrl(value: string): Promise<boolean> {
  const url = value.trim();
  if (!isLaunchableUrl(url)) return false;
  try {
    await shell.openExternal(url);
    return true;
  } catch {
    return false;
  }
}

const MCP_COPY_NOTES: Record<McpConfigFormat, string> = {
  mcpServers: "Paste it into your host's mcpServers JSON.",
  entry: "Paste the server entry into your host's MCP panel.",
  object: "Paste the server object into your host's MCP panel.",
  cli: "Run it in a terminal to register the server.",
};

/**
 * Copy the host-side MCP entry for this installation. The bridge is a stdio
 * server at <app>/mcp/server.mjs and finds the running pet through
 * runtime.json, so the snippet only needs absolute paths for Node and the
 * script, which keeps it working in hosts launched without a shell PATH.
 */
function copyMcpConfig(format: McpConfigFormat = "mcpServers"): void {
  const { serverName } = loadProjectMcpSettings();
  const text = mcpConfigText(
    format,
    serverName,
    join(app.getAppPath(), "mcp", "server.mjs"),
    resolveNodeCommand(),
  );
  clipboard.writeText(text);
  notificationCenter.notify({
    title: "MCP config copied",
    body: MCP_COPY_NOTES[format],
    severity: "success",
    source: "system",
    ttl_ms: 4_000,
  });
}

function cancelSmoothMove(notify: boolean): void {
  if (moveTimer !== null) {
    clearInterval(moveTimer);
    moveTimer = null;
  }
  if (movingTo !== null) {
    movingTo = null;
    if (notify) {
      void bridge.send("travel", { direction: "stop" }).catch(() => {});
    }
  }
}

function stopSmoothMove(): void {
  cancelSmoothMove(true);
}

function clampedWindowPosition(x: number, y: number): { x: number; y: number } {
  const petWindow = mainWindow;
  if (!petWindow || petWindow.isDestroyed()) {
    throw new Error("pet window is not running");
  }

  // x/y target the center of the visible sprite. The sprite is bottom-centered
  // in the window and scaled by settings.scale (see renderer style.css).
  const bounds = petWindow.getBounds();
  const frame = activeFrame();
  const targetX = Math.round(x - bounds.width / 2);
  const targetY = Math.round(
    y - bounds.height + (frame.height * settings.scale) / 2,
  );

  const workArea = screen.getDisplayNearestPoint({ x, y }).workArea;
  const clampedX = Math.min(
    Math.max(targetX, workArea.x),
    Math.max(workArea.x, workArea.x + workArea.width - bounds.width),
  );
  const clampedY = Math.min(
    Math.max(targetY, workArea.y),
    Math.max(workArea.y, workArea.y + workArea.height - bounds.height),
  );

  return { x: clampedX, y: clampedY };
}

function movePetTo(
  x: number,
  y: number,
  speed?: number,
): {
  x: number;
  y: number;
  moving: boolean;
  speed?: number;
  distance?: number;
  duration_ms?: number;
} {
  const petWindow = mainWindow;
  if (!petWindow || petWindow.isDestroyed()) {
    throw new Error("pet window is not running");
  }

  const target = clampedWindowPosition(x, y);
  const wasMoving = movingTo !== null;
  cancelSmoothMove(false);

  if (speed === undefined) {
    petWindow.setPosition(target.x, target.y);
    if (wasMoving) {
      void bridge.send("travel", { direction: "stop" }).catch(() => {});
    }
    return { x: target.x, y: target.y, moving: false };
  }

  const bounds = petWindow.getBounds();
  const dx = target.x - bounds.x;
  const dy = target.y - bounds.y;
  const distance = Math.hypot(dx, dy);
  if (distance < 1) {
    petWindow.setPosition(target.x, target.y);
    if (wasMoving) {
      void bridge.send("travel", { direction: "stop" }).catch(() => {});
    }
    return { x: target.x, y: target.y, moving: false, speed };
  }

  const durationMs = Math.max(1, Math.round((distance / speed) * 1000));
  const direction = Math.abs(dx) >= 1 ? (dx > 0 ? "right" : "left") : "stop";
  if (direction === "stop") {
    void bridge.send("travel", { direction: "stop" }).catch(() => {});
  } else {
    void bridge.send("travel", { direction, speed }).catch(() => {});
  }

  const startedAt = Date.now();
  movingTo = { x: target.x, y: target.y };
  moveTimer = setInterval(() => {
    const liveWindow = mainWindow;
    if (!liveWindow || liveWindow.isDestroyed()) {
      cancelSmoothMove(false);
      return;
    }

    const progress = Math.min(1, (Date.now() - startedAt) / durationMs);
    liveWindow.setPosition(
      Math.round(bounds.x + dx * progress),
      Math.round(bounds.y + dy * progress),
    );

    if (progress >= 1) {
      liveWindow.setPosition(target.x, target.y);
      if (moveTimer !== null) {
        clearInterval(moveTimer);
        moveTimer = null;
      }
      movingTo = null;
      void bridge.send("travel", { direction: "stop" }).catch(() => {});
    }
  }, 16);

  return {
    x: target.x,
    y: target.y,
    moving: true,
    speed,
    distance: Math.round(distance),
    duration_ms: durationMs,
  };
}

function registerIpc(): void {
  ipcMain.handle("pet:get-settings", () => settings);

  ipcMain.handle("pet:get-bootstrap", () => ({
    settings,
    pets: listPets(),
    activePet: getActivePet(settings.activePetId),
    notification: notificationCenter.snapshot(),
  }));

  ipcMain.handle(
    "pet:notification-choice",
    async (_event, value: { notificationId?: unknown; choiceId?: unknown }) => {
      const notificationId =
        typeof value?.notificationId === "string" ? value.notificationId : "";
      const choiceId = typeof value?.choiceId === "string" ? value.choiceId : "";
      if (!notificationId || !choiceId) {
        return { ok: false, error: "notificationId and choiceId are required" };
      }
      return notificationCenter.choose(notificationId, choiceId);
    },
  );

  ipcMain.handle("pet:save-settings", (_event, patch: Partial<PetSettings>) =>
    applySettings({ ...settings, ...patch }),
  );

  ipcMain.handle("pet:chat-send", (_event, value: unknown) =>
    petChat.send(typeof value === "string" ? value : ""),
  );

  // The renderer opens the chat panel at its content-friendly size; the
  // window grows or shrinks around the sprite to match.
  ipcMain.handle("pet:chat-expanded", (_event, value: unknown) => {
    const expanded = value === true;
    if (expanded !== chatExpanded) {
      chatExpanded = expanded;
      resizePetWindow();
    }
  });

  ipcMain.on("pet:focus-window", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.focus();
  });

  ipcMain.handle("pet:open-url", (_event, value: unknown) =>
    typeof value === "string" ? openValidatedUrl(value) : false,
  );

  ipcMain.handle("pet:move-by", (_event, delta: { dx?: number; dy?: number }) => {
    markSleepInteraction();
    cancelApproach();
    resetHover();
    cancelSmoothMove(true);
    if (!mainWindow) return;
    if (petDragActiveAt !== null) petDragActiveAt = Date.now();
    const dx = Number(delta?.dx);
    const dy = Number(delta?.dy);
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const bounds = mainWindow.getBounds();
    const next = dragWindowPosition(bounds, dx, dy, displayWorkAreas());
    mainWindow.setPosition(next.x, next.y);
  });

  ipcMain.on("pet:quit", () => {
    app.quit();
  });

  ipcMain.on("pet:sleep-interaction", () => {
    resetSleepIdleTimer();
  });

  ipcMain.on("pet:sleep-wake", () => {
    markSleepInteraction();
  });

  ipcMain.on("pet:drag-state", (_event, active: unknown) => {
    petDragActiveAt = active === true ? Date.now() : null;
    updateMousePassthrough();
  });

  ipcMain.on("pet:set-hit-regions", (_event, value: unknown) => {
    const regions = value as {
      pet?: unknown;
      bubble?: unknown;
      chat?: unknown;
    } | null;
    const pet = toHitRect(regions?.pet);
    if (!pet) {
      hitRegions = null;
      updateMousePassthrough();
      return;
    }
    hitRegions = {
      pet,
      bubble: toHitRect(regions?.bubble),
      chat: toHitRect(regions?.chat),
    };
    updateMousePassthrough();
  });

  ipcMain.on("pet:tray-icon", (_event, value: unknown) => {
    if (
      typeof value !== "string" ||
      !value.startsWith("data:image/png;base64,") ||
      value.length > 128 * 1024
    ) {
      return;
    }
    const image = nativeImage.createFromDataURL(value);
    if (image.isEmpty()) return;
    if (process.platform === "darwin") image.setTemplateImage(true);
    trayIconDataUrl = value;
    tray?.setImage(image);
  });

  ipcMain.on("pet:context-menu", () => {
    const window = mainWindow;
    if (!window) return;

    const petItems = listPets().map((pet) => ({
      label: pet.displayName,
      type: "radio" as const,
      checked: pet.id === settings.activePetId,
      click: () => {
        applySettings({ ...settings, activePetId: pet.id });
      },
    }));

    Menu.buildFromTemplate([
      { label: "Pet", submenu: petItems },
      { type: "separator" },
      {
        label: "Copy MCP config",
        submenu: [
          {
            label: "mcpServers JSON",
            click: () => copyMcpConfig("mcpServers"),
          },
          { type: "separator" },
          {
            label: "Server entry only",
            click: () => copyMcpConfig("entry"),
          },
          {
            label: "Server object (id, name, transport)",
            click: () => copyMcpConfig("object"),
          },
          {
            label: "Claude Code command",
            click: () => copyMcpConfig("cli"),
          },
        ],
      },
      { type: "separator" },
      { label: "Hide pet", click: () => hidePet() },
      { type: "separator" },
      { label: "Quit MCPet", click: () => app.quit() },
    ]).popup({ window });
  });

  ipcMain.on("pet:result", (_event, result: PetCommandResult) => {
    bridge.handleResult(result);
  });
}

async function handleCommand(
  command: PetCommandEnvelope["command"],
  payload: Record<string, unknown>,
): Promise<unknown> {
  if (!mainWindow || mainWindow.isDestroyed()) {
    throw new Error("pet window is not running");
  }
  if (
    command === "act" ||
    command === "look" ||
    command === "travel" ||
    command === "stop"
  ) {
    if (settings.duringAction.approach === "cancel") cancelApproach();
    resetHover();
  }
  return bridge.send(command, payload);
}

async function playScriptStep(step: PetScriptStep, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await handleCommand("act", {
    action_id: step.action_id,
    duration_ms: step.duration_ms,
  });
  if (signal.aborted || !step.message) return;
  await handleCommand("say", {
    text: step.message,
    ttl_ms: Math.min(60_000, Math.max(500, step.message_ttl_ms ?? step.duration_ms)),
  });
}

const INSTANCE_LOCK_NAME = "instance.lock";

function instanceLockPath(): string {
  const override = process.env["MCPET_INSTANCE_LOCK"]?.trim();
  if (override) return override;
  return join(app.getPath("appData"), "mcpet", INSTANCE_LOCK_NAME);
}

function releaseInstanceLock(): void {
  try {
    const lockPath = instanceLockPath();
    const owner = Number.parseInt(readFileSync(lockPath, "utf8").trim(), 10);
    if (owner === process.pid) unlinkSync(lockPath);
  } catch {
    // No lock, unreadable lock, or another process owns it.
  }
}

/**
 * Electron's single-instance lock is scoped to the userData directory, so a
 * launch with a different --user-data-dir could start a second pet. This
 * process-wide lock in the shared appData directory closes that hole.
 */
function acquireInstanceFileLock(): boolean {
  const lockPath = instanceLockPath();
  try {
    mkdirSync(dirname(lockPath), { recursive: true });
    writeFileSync(lockPath, `${process.pid}\n`, { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
  }

  try {
    const owner = Number.parseInt(readFileSync(lockPath, "utf8").trim(), 10);
    if (Number.isInteger(owner) && owner > 0 && owner !== process.pid) {
      let alive = true;
      try {
        process.kill(owner, 0);
      } catch (error) {
        alive = (error as NodeJS.ErrnoException).code === "EPERM";
      }
      if (alive) return false;
    }
  } catch {
    // Malformed lock: treat as stale and replace it.
  }

  try {
    unlinkSync(lockPath);
  } catch {
    return false;
  }

  try {
    writeFileSync(lockPath, `${process.pid}\n`, { flag: "wx" });
    return true;
  } catch {
    return false;
  }
}

process.on("exit", releaseInstanceLock);

const gotLock = app.requestSingleInstanceLock();
const gotFileLock = gotLock && acquireInstanceFileLock();
if (!gotLock || !gotFileLock) {
  if (gotLock) app.releaseSingleInstanceLock();
  app.quit();
} else {
  app.on("will-quit", releaseInstanceLock);
  app.on("second-instance", () => {
    showPet();
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    settings = loadSettings();
    registerIpc();
    createWindow();
    restartActivityScheduler();
    startSleepSchedule();
    mousePoll = setInterval(() => {
      updateMousePassthrough();
      updatePresence();
      updateGaze();
      updateHover();
      updateApproach();
      const now = Date.now();
      if (now - lastWindowHealthAt >= WINDOW_HEALTH_INTERVAL_MS) {
        lastWindowHealthAt = now;
        ensureWindowHealthy();
      }
    }, 50);
    mousePoll.unref?.();

    // A monitor being unplugged, rearranged, or rescaled can move the pet's
    // coordinates outside every remaining display.
    const handleDisplayChange = (): void => {
      recoverWindowOnScreen();
    };
    screen.on("display-removed", handleDisplayChange);
    screen.on("display-added", handleDisplayChange);
    screen.on("display-metrics-changed", handleDisplayChange);

    // Sleep and lock/unlock are when Windows most often rearranges z-order.
    const handleSessionResume = (): void => {
      ensureWindowHealthy();
    };
    powerMonitor.on("resume", handleSessionResume);
    powerMonitor.on("unlock-screen", handleSessionResume);

    try {
      controlApi = await startControlApi(
        {
          getStatus,
          dispatch: handleCommand,
          moveTo: (x, y, speed) => {
            cancelApproach();
            return movePetTo(x, y, speed);
          },
          stopMove: stopSmoothMove,
          startScript: (input) => scriptRunner.start(input),
          cancelScript: () => scriptRunner.cancel(),
          getActionCatalog,
          getLookSupport: petSupportsLook,
          setScale: setPetScale,
          notify: (input: NotificationInput) => notificationCenter.notify(input),
          chooseNotification: (notificationId, choiceId) =>
            notificationCenter.choose(notificationId, choiceId),
          subscribeAgentEvents,
          unsubscribeAgentEvents,
          chatCallback: (payload) => petChat.handleCallback(payload),
        },
        runtimeFilePath(),
      );
      console.log(`[mcpet] control API on 127.0.0.1:${controlApi.port}`);
    } catch (error) {
      console.error("[mcpet] failed to start control API:", error);
    }

    agentEventPipe.start();

    app.on("activate", () => {
      if (mainWindow) showPet();
      else createWindow();
    });
  });

  app.on("before-quit", () => {
    quitting = true;
    tray?.destroy();
    tray = null;
    if (readyToShowTimer !== null) {
      clearTimeout(readyToShowTimer);
      readyToShowTimer = null;
    }
    if (rendererRecoveryTimer !== null) {
      clearTimeout(rendererRecoveryTimer);
      rendererRecoveryTimer = null;
    }
    if (unresponsiveTimer !== null) {
      clearTimeout(unresponsiveTimer);
      unresponsiveTimer = null;
    }
    if (mousePoll !== null) {
      clearInterval(mousePoll);
      mousePoll = null;
    }
    cancelSmoothMove(false);
    scriptRunner.cancel();
    stopActivityScheduler();
    stopSleepSchedule();
    agentEventPipe.stop();
    controlApi?.close();
    controlApi = null;
  });

  app.on("window-all-closed", () => {
    app.quit();
  });
}
