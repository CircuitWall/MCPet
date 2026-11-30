import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  shell,
  screen,
} from "electron";
import { join } from "node:path";
import { loadSettings, runtimeFilePath, saveSettings } from "./config";
import { startControlApi, type ControlApi } from "./control-api";
import { SystemEventPipe } from "./jarela-events";
import { NotificationCenter } from "./notifications";
import { getActivePet, listPets } from "./pets";
import { RendererBridge } from "./renderer-bridge";
import { ScriptRunner } from "./scripts";
import {
  DEFAULT_SETTINGS,
  DEFAULT_SYSTEM_EVENT_TYPES,
  LOOK_ANGLES,
  LOOK_ANGLE_STEP,
  describePetActions,
  isHttpUrl,
  isLaunchableUrl,
  type NotificationInput,
  type PetActionDescriptor,
  type PetActionState,
  type PetCommandEnvelope,
  type PetCommandResult,
  type PetNotification,
  type PetNotificationChoice,
  type PetScriptStep,
  type PetSettings,
  type PetStatus,
  type SystemEventType,
} from "../shared/types";

app.setName("jarela-pet");

const PET_WINDOW_MIN_WIDTH = 360;
const PET_WINDOW_MIN_HEIGHT = 420;
const PET_WINDOW_SIDE_SPACE = 72;
const PET_WINDOW_TOP_SPACE = 108;

interface HitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface HitRegions {
  pet: HitRect;
  bubble: HitRect | null;
}

let mainWindow: BrowserWindow | null = null;
let settings: PetSettings = { ...DEFAULT_SETTINGS };
let controlApi: ControlApi | null = null;
let moveTimer: ReturnType<typeof setInterval> | null = null;
let movingTo: { x: number; y: number } | null = null;
let hitRegions: HitRegions | null = null;
let mousePassthrough: boolean | null = null;
let mousePoll: ReturnType<typeof setInterval> | null = null;
let eventThreadCache: { agentId: string; threadId: string } | null = null;
let gazeIndex: number | null | undefined;
let gazeSentAt = 0;
let lastCursorPoint: { x: number; y: number } | null = null;
let lastCursorMoveAt = 0;
let lookSupportCache: { petId: string; supported: boolean } | null = null;

const GAZE_DEAD_ZONE_PX = 16;
const GAZE_IDLE_DELAY_MS = 1_200;
const GAZE_MOVE_EPSILON_PX = 1;

const bridge = new RendererBridge(() => mainWindow);

const notificationCenter = new NotificationCenter({
  present: presentNotification,
  forwardChoice: forwardNotificationChoice,
  log: (message, error) => console.warn(`[jarela-pet] ${message}:`, error),
});

const scriptRunner = new ScriptRunner({
  playStep: (step, signal) => playScriptStep(step, signal),
  log: (message, error) => console.warn(`[jarela-pet] ${message}:`, error),
});

const systemEvents = new SystemEventPipe({
  getSettings: () => settings,
  notify: (input) => {
    notificationCenter.notify(input);
  },
  sendToAgent: sendSystemEventToAgent,
  log: (message, error) => console.warn(`[jarela-pet] ${message}:`, error),
});

function presentNotification(notification: PetNotification | null): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("pet:notification", notification);
  }
}

function jarelaBaseUrl(): string {
  return settings.jarelaUrl.replace(/\/+$/, "");
}

async function ensureEventThread(agentId: string): Promise<string> {
  if (settings.systemEventThreadId) return settings.systemEventThreadId;
  if (eventThreadCache?.agentId === agentId) return eventThreadCache.threadId;

  const base = jarelaBaseUrl();
  if (!isHttpUrl(base)) throw new Error("jarelaUrl must be an http(s) URL");

  const response = await fetch(`${base}/api/v1/threads`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent_id: agentId, title: "Pet system events" }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) {
    throw new Error(`failed to create event thread: HTTP ${response.status}`);
  }
  const data = (await response.json()) as { thread_id?: unknown };
  if (typeof data.thread_id !== "string" || !data.thread_id) {
    throw new Error("Jarela did not return a thread id");
  }
  eventThreadCache = { agentId, threadId: data.thread_id };
  return data.thread_id;
}

async function sendRunToThread(threadId: string, message: string): Promise<void> {
  const base = jarelaBaseUrl();
  if (!isHttpUrl(base)) throw new Error("jarelaUrl must be an http(s) URL");
  const response = await fetch(
    `${base}/api/v1/threads/${encodeURIComponent(threadId)}/run`,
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
  const agentId = settings.systemEventAgentId.trim();
  if (!agentId) return;
  const threadId = await ensureEventThread(agentId);
  await sendRunToThread(threadId, message);
}

async function forwardNotificationChoice(
  notification: PetNotification,
  choice: PetNotificationChoice,
): Promise<void> {
  const explicitThread = notification.thread_id?.trim();
  let threadId = explicitThread || settings.systemEventThreadId.trim();
  if (!threadId) {
    const agentId = settings.systemEventAgentId.trim();
    if (!agentId) return;
    threadId = await ensureEventThread(agentId);
  }
  await sendRunToThread(
    threadId,
    `Notification "${notification.title}": the user chose "${choice.label}" (choice id: ${choice.id}).`,
  );
}

async function subscribeSystemEvents(input: {
  agentId: string;
  threadId?: string | null;
  eventTypes?: SystemEventType[];
}): Promise<PetSettings> {
  const eventTypes =
    input.eventTypes ??
    (settings.systemEventTypes.length > 0
      ? settings.systemEventTypes
      : DEFAULT_SYSTEM_EVENT_TYPES);
  eventThreadCache = null;
  return applySettings({
    ...settings,
    systemEventsEnabled: true,
    systemEventAgentId: input.agentId.trim(),
    systemEventThreadId:
      input.threadId === undefined
        ? settings.systemEventThreadId
        : (input.threadId ?? "").trim(),
    systemEventTypes: Array.from(new Set(eventTypes)),
  });
}

async function unsubscribeSystemEvents(): Promise<PetSettings> {
  eventThreadCache = null;
  return applySettings({ ...settings, systemEventsEnabled: false });
}

function activeFrame() {
  return getActivePet(settings.activePetId).frame;
}

function petWindowSize(scale: number): { width: number; height: number } {
  const frame = activeFrame();
  return {
    width: Math.max(
      PET_WINDOW_MIN_WIDTH,
      Math.round(frame.width * scale + PET_WINDOW_SIDE_SPACE),
    ),
    height: Math.max(
      PET_WINDOW_MIN_HEIGHT,
      Math.round(frame.height * scale + PET_WINDOW_TOP_SPACE),
    ),
  };
}

function createWindow(): void {
  const workArea = screen.getPrimaryDisplay().workArea;
  const { width, height } = petWindowSize(settings.scale);
  const x = Math.max(workArea.x, workArea.x + workArea.width - width - 20);
  const y = Math.max(workArea.y, workArea.y + workArea.height - height - 20);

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
    title: "Jarela Pet",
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
    presentNotification(notificationCenter.snapshot());
  });
  mainWindow.setIgnoreMouseEvents(true);
  mousePassthrough = true;

  mainWindow.once("ready-to-show", () => {
    mainWindow?.showInactive();
  });

  mainWindow.on("closed", () => {
    cancelSmoothMove(false);
    bridge.rejectAll("pet window closed");
    hitRegions = null;
    mousePassthrough = null;
    gazeIndex = undefined;
    gazeSentAt = 0;
    lastCursorPoint = null;
    lastCursorMoveAt = 0;
    mainWindow = null;
  });

  const rendererUrl = process.env["ELECTRON_RENDERER_URL"];
  if (rendererUrl) {
    void mainWindow.loadURL(rendererUrl);
  } else {
    void mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }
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

  let ignore = true;
  if (hitRegions) {
    const bounds = petWindow.getBounds();
    const point = screen.getCursorScreenPoint();
    const contains = (rect: HitRect): boolean =>
      point.x >= bounds.x + rect.x &&
      point.x <= bounds.x + rect.x + rect.width &&
      point.y >= bounds.y + rect.y &&
      point.y <= bounds.y + rect.y + rect.height;
    ignore =
      !contains(hitRegions.pet) &&
      !(hitRegions.bubble !== null && contains(hitRegions.bubble));
  }

  if (mousePassthrough === ignore) return;
  mousePassthrough = ignore;
  petWindow.setIgnoreMouseEvents(ignore);
}

function resizePetWindow(): void {
  const petWindow = mainWindow;
  if (!petWindow || petWindow.isDestroyed()) return;

  const { width, height } = petWindowSize(settings.scale);
  const bounds = petWindow.getBounds();
  if (bounds.width === width && bounds.height === height) return;

  const x = Math.round(bounds.x + (bounds.width - width) / 2);
  const y = bounds.y + bounds.height - height;
  const workArea = screen.getDisplayNearestPoint({
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height,
  }).workArea;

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
  const previous = settings;
  settings = saveSettings(next);
  const petWindow = mainWindow;
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.setAlwaysOnTop(settings.alwaysOnTop, "floating");
    resizePetWindow();
    petWindow.webContents.send("pet:settings-changed", settings);
  }

  const eventSettingsChanged =
    previous.systemEventsEnabled !== settings.systemEventsEnabled ||
    previous.systemEventAgentId !== settings.systemEventAgentId ||
    previous.systemEventThreadId !== settings.systemEventThreadId ||
    previous.jarelaUrl !== settings.jarelaUrl ||
    previous.systemEventTypes.join("|") !== settings.systemEventTypes.join("|");
  if (eventSettingsChanged) {
    if (
      previous.systemEventAgentId !== settings.systemEventAgentId ||
      previous.systemEventThreadId !== settings.systemEventThreadId
    ) {
      eventThreadCache = null;
    }
    systemEvents.restart();
  }

  return settings;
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
    app: "jarela-pet",
    version: app.getVersion(),
    pet: getActivePet(settings.activePetId),
    pets: listPets(),
    settings,
    currentAction,
    action,
    bubble: rendererState.bubble ?? null,
    lookAngle: rendererState.lookAngle ?? null,
    window:
      mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : null,
    moving: movingTo !== null,
    moveTarget: movingTo,
    notification: notificationCenter.snapshot(),
    script: scriptRunner.snapshot(),
    systemEvents: {
      enabled: settings.systemEventsEnabled,
      agentId: settings.systemEventAgentId,
      threadId: settings.systemEventThreadId,
      eventTypes: settings.systemEventTypes,
    },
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

function openLaunchUrl(): Promise<boolean> {
  return openValidatedUrl(settings.launchUrl);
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

  ipcMain.handle("pet:open-jarela", () => openLaunchUrl());

  ipcMain.handle("pet:open-url", (_event, value: unknown) =>
    typeof value === "string" ? openValidatedUrl(value) : false,
  );

  ipcMain.handle("pet:move-by", (_event, delta: { dx?: number; dy?: number }) => {
    cancelSmoothMove(true);
    if (!mainWindow) return;
    const dx = Number(delta?.dx);
    const dy = Number(delta?.dy);
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const [x, y] = mainWindow.getPosition();
    mainWindow.setPosition(Math.round(x + dx), Math.round(y + dy));
  });

  ipcMain.on("pet:quit", () => {
    app.quit();
  });

  ipcMain.on("pet:set-hit-regions", (_event, value: unknown) => {
    const regions = value as { pet?: unknown; bubble?: unknown } | null;
    const pet = toHitRect(regions?.pet);
    if (!pet) {
      hitRegions = null;
      updateMousePassthrough();
      return;
    }
    hitRegions = { pet, bubble: toHitRect(regions?.bubble) };
    updateMousePassthrough();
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
        label: "Open Jarela",
        click: () => {
          void openLaunchUrl();
        },
      },
      { type: "separator" },
      { label: "Quit Jarela Pet", click: () => app.quit() },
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

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    mainWindow?.showInactive();
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    settings = loadSettings();
    registerIpc();
    createWindow();
    mousePoll = setInterval(() => {
      updateMousePassthrough();
      updateGaze();
    }, 50);
    mousePoll.unref?.();

    try {
      controlApi = await startControlApi(
        {
          getStatus,
          dispatch: handleCommand,
          moveTo: movePetTo,
          stopMove: stopSmoothMove,
          startScript: (input) => scriptRunner.start(input),
          cancelScript: () => scriptRunner.cancel(),
          getActionCatalog,
          getLookSupport: petSupportsLook,
          setScale: setPetScale,
          notify: (input: NotificationInput) => notificationCenter.notify(input),
          chooseNotification: (notificationId, choiceId) =>
            notificationCenter.choose(notificationId, choiceId),
          subscribeSystemEvents,
          unsubscribeSystemEvents,
        },
        runtimeFilePath(),
      );
      console.log(`[jarela-pet] control API on 127.0.0.1:${controlApi.port}`);
    } catch (error) {
      console.error("[jarela-pet] failed to start control API:", error);
    }

    systemEvents.start();

    app.on("activate", () => {
      if (mainWindow) mainWindow.showInactive();
      else createWindow();
    });
  });

  app.on("before-quit", () => {
    if (mousePoll !== null) {
      clearInterval(mousePoll);
      mousePoll = null;
    }
    cancelSmoothMove(false);
    scriptRunner.cancel();
    systemEvents.stop();
    controlApi?.close();
    controlApi = null;
  });

  app.on("window-all-closed", () => {
    app.quit();
  });
}
