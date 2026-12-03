import {
  DEFAULT_SETTINGS,
  LOOK_ANGLES,
  LOOK_ANGLE_STEP,
  PLACEHOLDER_PET,
  type PetAnimationInfo,
  type PetChatEvent,
  type PetCommandResult,
  type PetFrameSpec,
  type PetManifest,
  type PetNotification,
  type PetNotificationChoice,
  type PetSettings,
} from "../../shared/types";
import { renderMarkdown } from "./markdown";

const DEFAULT_BUBBLE_TTL_MS = 4_000;
const DRAG_IDLE_MS = 140;
const DRAG_RUN_MIN_SPEED = 0.06;
const DRAG_MAX_RATE = 2.5;
const DRAG_RATE_FACTOR = 2;
const HOP_ACTIONS = new Set(["jumping", "bounce"]);

const canvas = document.querySelector<HTMLCanvasElement>("#sprite");
const bubbleEl = document.querySelector<HTMLDivElement>("#bubble");
const bubbleTitleEl = document.querySelector<HTMLDivElement>("#bubble-title");
const bubbleTextEl = document.querySelector<HTMLDivElement>("#bubble-text");
const bubbleChoicesEl = document.querySelector<HTMLDivElement>("#bubble-choices");
const chatEl = document.querySelector<HTMLDivElement>("#chat");
const chatLogEl = document.querySelector<HTMLDivElement>("#chat-log");
const chatFormEl = document.querySelector<HTMLFormElement>("#chat-form");
const chatInputEl = document.querySelector<HTMLInputElement>("#chat-input");
const chatSendEl = document.querySelector<HTMLButtonElement>("#chat-send");
const petEl = document.querySelector<HTMLDivElement>("#pet");

if (!canvas || !bubbleEl || !bubbleTitleEl || !bubbleTextEl || !bubbleChoicesEl || !chatEl || !chatLogEl || !chatFormEl || !chatInputEl || !chatSendEl || !petEl) {
  throw new Error("mcpet renderer is missing DOM nodes");
}

const context = canvas.getContext("2d");
if (!context) throw new Error("2d canvas is unavailable");

const ctx: CanvasRenderingContext2D = context;
const bubble: HTMLDivElement = bubbleEl;
const bubbleTitle: HTMLDivElement = bubbleTitleEl;
const bubbleText: HTMLDivElement = bubbleTextEl;
const bubbleChoices: HTMLDivElement = bubbleChoicesEl;
const chat: HTMLDivElement = chatEl;
const chatLog: HTMLDivElement = chatLogEl;
const chatForm: HTMLFormElement = chatFormEl;
const chatInput: HTMLInputElement = chatInputEl;
const chatSend: HTMLButtonElement = chatSendEl;
const pet: HTMLDivElement = petEl;

let settings: PetSettings = { ...DEFAULT_SETTINGS };
let activePet: PetManifest = { ...PLACEHOLDER_PET };
let animations: Record<string, PetAnimationInfo> = { ...PLACEHOLDER_PET.animations };
let frameSpec: PetFrameSpec = { ...PLACEHOLDER_PET.frame };
let currentAction = "idle";
let frame = 0;
let frameStartedAt = performance.now();
let animationFrame = 0;
let bootstrapped = false;
let lastTrayIconDataUrl = "";
let bubbleTimer: number | null = null;
let bubbleUrl: string | null = null;
let activeNotification: PetNotification | null = null;
let lookIndex: number | null = null;
let lookTimer: number | null = null;
let autoLookIndex: number | null = null;
let actionRate = 1;
let actionStartedAt: number | null = null;
let actionDurationMs: number | null = null;
let actionEndsAt: number | null = null;
let traveling = false;
let dragIdleTimer: number | null = null;
let dragging:
  | {
      pointerId: number;
      startX: number;
      startY: number;
      lastX: number;
      lastY: number;
      lastMoveAt: number;
      vx: number;
      vy: number;
      moved: boolean;
    }
  | null = null;
let pendingHover: {
  action: string;
  jumpX: number;
  jumpY: number;
  message: string;
} | null = null;
let pendingWelcome = false;
let scheduledSleep = false;
let chatOpen = false;
let chatSending = false;
let pendingAgentMessage: HTMLDivElement | null = null;
let pendingAgentMarkdown = "";

const sprite = new Image();
sprite.addEventListener("load", sendTrayIcon);
sprite.src = "./pets/placeholder/spritesheet.svg";

function drawFallback(): void {
  const width = frameSpec.width;
  const height = frameSpec.height;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#e8a87c";
  ctx.beginPath();
  ctx.ellipse(width * 0.5, height * 0.58, width * 0.28, height * 0.28, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#3a2a2a";
  ctx.beginPath();
  ctx.arc(width * 0.41, height * 0.52, width * 0.026, 0, Math.PI * 2);
  ctx.arc(width * 0.59, height * 0.52, width * 0.026, 0, Math.PI * 2);
  ctx.fill();
}

function drawSpriteIndex(index: number): void {
  if (sprite.complete && sprite.naturalWidth > 0) {
    const column = index % frameSpec.columns;
    const row = Math.floor(index / frameSpec.columns);
    ctx.drawImage(
      sprite,
      column * frameSpec.width,
      row * frameSpec.height,
      frameSpec.width,
      frameSpec.height,
      0,
      0,
      frameSpec.width,
      frameSpec.height,
    );
  } else {
    drawFallback();
  }
}

const TRAY_ICON_SIZE = 32;

/**
 * Render the active pet's first (idle) frame as a mini icon for the tray.
 * The atlas cell carries transparent padding, so the opaque bounds are
 * cropped first and the result is scaled to fit a 32×32 icon.
 */
function trayIconDataUrl(): string | null {
  if (!sprite.complete || sprite.naturalWidth === 0) return null;
  const width = frameSpec.width;
  const height = frameSpec.height;
  if (width <= 0 || height <= 0) return null;

  const frameCanvas = document.createElement("canvas");
  frameCanvas.width = width;
  frameCanvas.height = height;
  const frameCtx = frameCanvas.getContext("2d", { willReadFrequently: true });
  if (!frameCtx) return null;
  frameCtx.drawImage(sprite, 0, 0, width, height, 0, 0, width, height);

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  try {
    const pixels = frameCtx.getImageData(0, 0, width, height).data;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (pixels[(y * width + x) * 4 + 3] === 0) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  } catch {
    minX = 0;
    minY = 0;
    maxX = width - 1;
    maxY = height - 1;
  }
  if (maxX < minX || maxY < minY) return null;

  const cropWidth = maxX - minX + 1;
  const cropHeight = maxY - minY + 1;
  const scale = Math.min(TRAY_ICON_SIZE / cropWidth, TRAY_ICON_SIZE / cropHeight);
  const drawWidth = Math.max(1, Math.round(cropWidth * scale));
  const drawHeight = Math.max(1, Math.round(cropHeight * scale));

  const iconCanvas = document.createElement("canvas");
  iconCanvas.width = TRAY_ICON_SIZE;
  iconCanvas.height = TRAY_ICON_SIZE;
  const iconCtx = iconCanvas.getContext("2d");
  if (!iconCtx) return null;
  iconCtx.imageSmoothingEnabled = true;
  iconCtx.imageSmoothingQuality = "high";
  iconCtx.drawImage(
    frameCanvas,
    minX,
    minY,
    cropWidth,
    cropHeight,
    Math.floor((TRAY_ICON_SIZE - drawWidth) / 2),
    Math.floor((TRAY_ICON_SIZE - drawHeight) / 2),
    drawWidth,
    drawHeight,
  );
  return iconCanvas.toDataURL("image/png");
}

function sendTrayIcon(): void {
  if (!bootstrapped) return;
  const dataUrl = trayIconDataUrl();
  if (!dataUrl || dataUrl === lastTrayIconDataUrl) return;
  lastTrayIconDataUrl = dataUrl;
  window.mcpet.setTrayIcon(dataUrl);
}

function animationFor(id: string): PetAnimationInfo | undefined {
  return Object.hasOwn(animations, id) ? animations[id] : undefined;
}

function currentAnimation(): PetAnimationInfo {
  return animationFor(currentAction) ?? animations.idle;
}

function canAutoGaze(): boolean {
  return (
    autoLookIndex !== null &&
    supportsLookDirections() &&
    !traveling &&
    dragging === null &&
    actionEndsAt === null &&
    currentAction === "idle"
  );
}

function effectiveLookIndex(): number | null {
  if (lookIndex !== null) return lookIndex;
  return canAutoGaze() ? autoLookIndex : null;
}

function drawFrame(): void {
  ctx.clearRect(0, 0, frameSpec.width, frameSpec.height);

  const look = effectiveLookIndex();
  if (look !== null) {
    const row = look < 8 ? 9 : 10;
    drawSpriteIndex(row * frameSpec.columns + (look % 8));
    return;
  }

  const animation = currentAnimation();
  const spriteIndex =
    animation.frames[Math.min(frame, animation.frames.length - 1)] ?? 0;
  drawSpriteIndex(spriteIndex);
}

function tick(now: number): void {
  if (effectiveLookIndex() === null) {
    if (actionEndsAt !== null && now >= actionEndsAt) {
      setAction("idle");
    } else {
      const animation = currentAnimation();
      const frameDuration = animation.durations[frame] ?? 1_000 / 8;
      if (now - frameStartedAt >= frameDuration / actionRate) {
        frame += 1;
        frameStartedAt = now;

        if (frame >= animation.frames.length) {
          if (animation.loop || traveling || actionEndsAt !== null) {
            frame = 0;
          } else {
            currentAction = animationFor(animation.fallback)
              ? animation.fallback
              : "idle";
            frame = 0;
            frameStartedAt = now;
            clearActionTiming();
          }
        }
        drawFrame();
      }
    }
  }
  flushDeferredInteractions();
  animationFrame = requestAnimationFrame(tick);
}

function clearActionTiming(): void {
  actionStartedAt = null;
  actionDurationMs = null;
  actionEndsAt = null;
}

function playHop(jumpX = 0, jumpY = 0): void {
  pet.style.setProperty("--leap-x", `${Math.round(jumpX)}px`);
  pet.style.setProperty("--leap-y", `${Math.round(jumpY)}px`);
  pet.classList.remove("hop");
  // Force a reflow so a repeated jump restarts the animation.
  void pet.offsetWidth;
  pet.classList.add("hop");
}

function wakeScheduledSleep(): void {
  if (!scheduledSleep) return;
  scheduledSleep = false;
  window.mcpet.notifySleepWake();
}

function setAction(
  action: string,
  durationMs?: number,
  leap?: { x: number; y: number },
): void {
  if (action !== "sleep") wakeScheduledSleep();
  clearLook();
  traveling = false;
  currentAction = animationFor(action) ? action : "idle";
  actionRate = 1;
  frame = 0;
  frameStartedAt = performance.now();
  if (durationMs === undefined) {
    clearActionTiming();
  } else {
    actionStartedAt = Date.now();
    actionDurationMs = durationMs;
    actionEndsAt = frameStartedAt + durationMs;
  }
  if (HOP_ACTIONS.has(currentAction)) playHop(leap?.x, leap?.y);
  else pet.classList.remove("hop");
  drawFrame();
}

function actionBusy(): boolean {
  return currentAction !== "idle" || actionEndsAt !== null;
}

function interactionBlocked(): boolean {
  return lookIndex !== null || traveling || dragging !== null;
}

function playHover(payload: {
  action: string;
  jumpX: number;
  jumpY: number;
  message: string;
}): void {
  const action = animationFor(payload.action)
    ? payload.action
    : animationFor("jumping")
      ? "jumping"
      : "idle";
  if (action === "idle") return;
  setAction(action, undefined, { x: payload.jumpX, y: payload.jumpY });
  if (payload.message) showBubble(payload.message, 1_500);
}

function playWelcome(): void {
  setAction("waving");
  showBubble(settings.welcomeBackMessage || "welcome back!", 2_500);
}

function flushDeferredInteractions(): void {
  if (interactionBlocked() || actionBusy()) return;
  if (pendingWelcome) {
    pendingWelcome = false;
    playWelcome();
    return;
  }
  if (pendingHover) {
    const payload = pendingHover;
    pendingHover = null;
    playHover(payload);
  }
}

function setTravel(direction: "left" | "right", speed: number): void {
  wakeScheduledSleep();
  clearLook();
  clearActionTiming();
  clearDragIdleTimer();
  traveling = true;
  const travelAction = direction === "left" ? "running-left" : "running-right";
  currentAction = animationFor(travelAction) ? travelAction : "idle";
  actionRate = Math.min(3, Math.max(1, speed / 500));
  frame = 0;
  frameStartedAt = performance.now();
  drawFrame();
}

function setDragRun(action: string, rate: number): void {
  wakeScheduledSleep();
  actionRate = rate;
  if (currentAction === action && lookIndex === null && !traveling && actionEndsAt === null) {
    return;
  }
  clearLook();
  clearActionTiming();
  traveling = false;
  currentAction = animationFor(action) ? action : "idle";
  frame = 0;
  frameStartedAt = performance.now();
  drawFrame();
}

function clearDragIdleTimer(): void {
  if (dragIdleTimer !== null) {
    window.clearTimeout(dragIdleTimer);
    dragIdleTimer = null;
  }
}

function scheduleDragIdle(): void {
  clearDragIdleTimer();
  dragIdleTimer = window.setTimeout(() => {
    dragIdleTimer = null;
    if (dragging?.moved) setAction("idle");
  }, DRAG_IDLE_MS);
}

function clearLookTimer(): void {
  if (lookTimer !== null) {
    window.clearTimeout(lookTimer);
    lookTimer = null;
  }
}

function clearLook(): void {
  clearLookTimer();
  lookIndex = null;
}

function lookIndexForAngle(angle: number): number {
  const normalized = ((angle % 360) + 360) % 360;
  return Math.round(normalized / LOOK_ANGLE_STEP) % LOOK_ANGLES.length;
}

function supportsLookDirections(): boolean {
  if (activePet.spriteVersionNumber !== 2) return false;
  if (frameSpec.columns !== 8 || frameSpec.rows < 11) return false;
  return (
    !sprite.complete ||
    (sprite.naturalWidth >= 8 * frameSpec.width &&
      sprite.naturalHeight >= 11 * frameSpec.height)
  );
}

function setLook(index: number, ttlMs?: number): void {
  wakeScheduledSleep();
  clearLookTimer();
  clearActionTiming();
  traveling = false;
  currentAction = "idle";
  actionRate = 1;
  frame = 0;
  frameStartedAt = performance.now();
  lookIndex = index;
  drawFrame();

  if (ttlMs !== undefined) {
    lookTimer = window.setTimeout(() => {
      lookTimer = null;
      lookIndex = null;
      drawFrame();
    }, Math.min(60_000, Math.max(100, Math.round(ttlMs))));
  }
}

function sendHitRegions(): void {
  const toRect = (rect: DOMRect) => ({
    x: rect.left,
    y: rect.top,
    width: rect.width,
    height: rect.height,
  });
  const bubbleVisible = !bubble.classList.contains("hidden");
  const chatVisible = !chat.classList.contains("hidden");
  window.mcpet.setHitRegions({
    pet: toRect(pet.getBoundingClientRect()),
    bubble: bubbleVisible ? toRect(bubble.getBoundingClientRect()) : null,
    chat: chatVisible ? toRect(chat.getBoundingClientRect()) : null,
  });
}

function clearBubbleContent(): void {
  bubbleTitle.textContent = "";
  bubbleText.textContent = "";
  bubbleTitle.hidden = true;
  bubbleText.hidden = true;
  bubbleChoices.replaceChildren();
  bubble.title = "";
  bubbleUrl = null;
}

function hideBubble(): void {
  if (bubbleTimer !== null) {
    window.clearTimeout(bubbleTimer);
    bubbleTimer = null;
  }
  activeNotification = null;
  bubble.classList.add("hidden");
  clearBubbleContent();
  sendHitRegions();
}

function showBubble(text: string, ttlMs = DEFAULT_BUBBLE_TTL_MS, url?: string): void {
  const trimmed = text.trim();
  if (!trimmed) {
    hideBubble();
    return;
  }
  // A notification card outranks transient agent speech while it is open.
  if (activeNotification) return;

  if (bubbleTimer !== null) window.clearTimeout(bubbleTimer);
  clearBubbleContent();
  bubbleUrl = url?.trim() || null;
  bubbleText.textContent = trimmed.slice(0, 280);
  bubbleText.hidden = false;
  bubble.title = bubbleUrl ?? "";
  bubble.classList.remove("hidden");
  sendHitRegions();
  bubbleTimer = window.setTimeout(() => {
    bubbleTimer = null;
    hideBubble();
  }, Math.min(60_000, Math.max(500, ttlMs)));
}

function showNotification(notification: PetNotification): void {
  if (bubbleTimer !== null) {
    window.clearTimeout(bubbleTimer);
    bubbleTimer = null;
  }
  activeNotification = notification;
  clearBubbleContent();

  bubbleTitle.textContent = notification.title;
  bubbleTitle.hidden = !notification.title;
  bubbleText.textContent = notification.body;
  bubbleText.hidden = !notification.body;

  for (const choice of notification.choices) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "bubble-choice";
    button.textContent = choice.label;
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      chooseNotification(choice);
    });
    bubbleChoices.append(button);
  }

  bubble.classList.remove("hidden");
  sendHitRegions();
}

function chooseNotification(choice: PetNotificationChoice): void {
  const notification = activeNotification;
  if (!notification) return;

  // Auto-dismiss immediately; the result is forwarded to the subscribed agent
  // in the main process.
  hideBubble();
  void window.mcpet.chooseNotification(notification.id, choice.id).catch(() => {});
}

function applyScale(): void {
  document.documentElement.style.setProperty("--pet-scale", String(settings.scale));
  const hopLift = Math.min(100, Math.round(125 * settings.scale));
  document.documentElement.style.setProperty("--hop-lift", `${hopLift}px`);
  document.documentElement.style.setProperty(
    "--hop-lift-mid",
    `${Math.round(hopLift * 0.5)}px`,
  );
  document.documentElement.style.setProperty(
    "--hop-lift-low",
    `${Math.round(hopLift * 0.12)}px`,
  );
  sendHitRegions();
}

function applyPetFrame(pet: PetManifest): void {
  frameSpec = { ...pet.frame };
  animations = pet.animations;

  ctx.canvas.width = frameSpec.width;
  ctx.canvas.height = frameSpec.height;
  document.documentElement.style.setProperty("--cell-width", `${frameSpec.width}px`);
  document.documentElement.style.setProperty("--cell-height", `${frameSpec.height}px`);

  if (!animationFor(currentAction)) {
    currentAction = "idle";
    frame = 0;
    frameStartedAt = performance.now();
    clearActionTiming();
  }
  drawFrame();
  sendHitRegions();
}

function setActivePet(pet: PetManifest): void {
  const changed = pet.id !== activePet.id || pet.spritesheetPath !== activePet.spritesheetPath;
  if (changed) clearLook();
  activePet = pet;
  applyPetFrame(pet);
  if (!changed) return;
  sprite.src = `./pets/${pet.id}/${pet.spritesheetPath}`;
}

async function loadBootstrap(): Promise<void> {
  try {
    const bootstrap = await window.mcpet.getBootstrap();
    settings = bootstrap.settings;
    applyScale();
    setActivePet(bootstrap.activePet);
    if (bootstrap.notification) showNotification(bootstrap.notification);
    else if (activeNotification) hideBubble();
  } catch {
    settings = { ...DEFAULT_SETTINGS };
    applyScale();
    setActivePet({ ...PLACEHOLDER_PET });
  }
  bootstrapped = true;
  sendTrayIcon();
}

function sendResult(result: PetCommandResult): void {
  window.mcpet.sendResult(result);
}

function scrollChat(): void {
  chatLog.scrollTop = chatLog.scrollHeight;
  // Streaming text changes the panel height; keep the click-through hole
  // aligned with the visible box.
  if (chatOpen) sendHitRegions();
}

function appendChatMessage(
  role: "user" | "agent" | "error",
  text: string,
): HTMLDivElement {
  const el = document.createElement("div");
  el.className = `chat-msg ${role}`;
  el.textContent = text;
  chatLog.append(el);
  scrollChat();
  return el;
}

/** Render agent Markdown (GFM) and strip anything unsafe before insertion. */
function ensureAgentMessage(): HTMLDivElement {
  if (!pendingAgentMessage) {
    pendingAgentMessage = document.createElement("div");
    pendingAgentMessage.className = "chat-msg agent";
    chatLog.append(pendingAgentMessage);
  }
  return pendingAgentMessage;
}

function discardPendingAgent(): void {
  if (pendingAgentMessage) {
    pendingAgentMessage.remove();
    pendingAgentMessage = null;
  }
  pendingAgentMarkdown = "";
}

function setChatSending(sending: boolean): void {
  chatSending = sending;
  chatSend.disabled = sending;
  chatInput.placeholder = sending ? "Waiting for the agent…" : "Message the agent…";
}

async function openChat(): Promise<void> {
  if (chatOpen) {
    window.mcpet.focusWindow();
    chatInput.focus();
    return;
  }
  chatOpen = true;
  try {
    // Make room for the panel before showing it, so a wide transcript is
    // never clipped by the pet window while it grows.
    await window.mcpet.setChatExpanded(true);
  } catch {
    // The window may be closing; show the panel in the space that exists.
  }
  if (!chatOpen) return;
  chat.classList.remove("hidden");
  hideBubble();
  sendHitRegions();
  window.mcpet.focusWindow();
  chatInput.focus();
}

function closeChat(): void {
  if (!chatOpen) return;
  chatOpen = false;
  chat.classList.add("hidden");
  chatInput.blur();
  sendHitRegions();
  void window.mcpet.setChatExpanded(false).catch(() => {});
}

function toggleChat(): void {
  if (chatOpen) closeChat();
  else void openChat();
}

/**
 * True while the user is actually typing in the chat box. A focused input in
 * a pet window that lost OS focus does not count.
 */
function chatInputActive(): boolean {
  return document.hasFocus() && document.activeElement === chatInput;
}

/**
 * An agent-driven action takes over the pet, so dismiss the chat box unless
 * the user is mid-message.
 */
function closeChatForPetAction(): void {
  if (!chatOpen || chatInputActive()) return;
  closeChat();
}

async function sendChatMessage(): Promise<void> {
  const text = chatInput.value.trim();
  if (!text || chatSending) return;

  appendChatMessage("user", text);
  chatInput.value = "";
  pendingAgentMessage = null;
  pendingAgentMarkdown = "";
  setChatSending(true);
  wakeScheduledSleep();

  try {
    const result = await window.mcpet.chatSend(text);
    if (!result.ok) {
      // The main process emits a chat error event for these failures; this
      // path covers an IPC-level rejection as well.
      setChatSending(false);
    }
  } catch {
    discardPendingAgent();
    appendChatMessage("error", "Could not reach the host.");
    setChatSending(false);
  }
}

function handleChatEvent(event: PetChatEvent): void {
  if (event.type === "delta") {
    pendingAgentMarkdown += event.text;
    ensureAgentMessage().innerHTML = renderMarkdown(pendingAgentMarkdown);
    scrollChat();
    return;
  }
  if (event.type === "reset") {
    pendingAgentMarkdown = "";
    if (pendingAgentMessage) pendingAgentMessage.innerHTML = "";
    return;
  }
  if (event.type === "done") {
    if (pendingAgentMessage) {
      if (pendingAgentMarkdown.trim()) {
        pendingAgentMessage.innerHTML = renderMarkdown(pendingAgentMarkdown);
      } else {
        pendingAgentMessage.remove();
      }
    }
    pendingAgentMessage = null;
    pendingAgentMarkdown = "";
    setChatSending(false);
    return;
  }
  // error
  if (pendingAgentMessage && !pendingAgentMarkdown.trim()) {
    pendingAgentMessage.remove();
  }
  pendingAgentMessage = null;
  pendingAgentMarkdown = "";
  appendChatMessage("error", event.message);
  setChatSending(false);
}

function handlePetClick(): void {
  setAction("waving");
  toggleChat();
}

pet.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  window.mcpet.notifySleepInteraction();
  dragging = {
    pointerId: event.pointerId,
    startX: event.screenX,
    startY: event.screenY,
    lastX: event.screenX,
    lastY: event.screenY,
    lastMoveAt: performance.now(),
    vx: 0,
    vy: 0,
    moved: false,
  };
  window.mcpet.setDragging(true);
  pet.setPointerCapture(event.pointerId);
  pet.classList.add("dragging");
});

pet.addEventListener("pointermove", (event) => {
  if (!dragging || event.pointerId !== dragging.pointerId) return;

  const now = performance.now();
  const elapsed = Math.max(1, now - dragging.lastMoveAt);
  const dx = event.screenX - dragging.lastX;
  const dy = event.screenY - dragging.lastY;
  dragging.lastX = event.screenX;
  dragging.lastY = event.screenY;
  dragging.lastMoveAt = now;

  const instantVx = dx / elapsed;
  const instantVy = dy / elapsed;
  const smoothing = dragging.moved ? 0.6 : 0;
  dragging.vx = dragging.vx * smoothing + instantVx * (1 - smoothing);
  dragging.vy = dragging.vy * smoothing + instantVy * (1 - smoothing);

  if (!dragging.moved && Math.abs(event.screenX - dragging.startX) + Math.abs(event.screenY - dragging.startY) > 4) {
    dragging.moved = true;
    setAction("idle");
  }

  if (!dragging.moved) return;

  void window.mcpet.moveBy(dx, dy);

  if (Math.abs(dragging.vx) > Math.abs(dragging.vy) && Math.abs(dragging.vx) >= DRAG_RUN_MIN_SPEED) {
    const action = dragging.vx > 0 ? "running-right" : "running-left";
    const rate = Math.min(DRAG_MAX_RATE, Math.max(1, Math.abs(dragging.vx) * DRAG_RATE_FACTOR));
    setDragRun(action, rate);
    scheduleDragIdle();
  }
});

function finishDrag(pointerId?: number): void {
  if (!dragging || (pointerId !== undefined && dragging.pointerId !== pointerId)) return;
  window.mcpet.notifySleepInteraction();
  const wasClick = !dragging.moved;
  const wasMoved = dragging.moved;
  dragging = null;
  window.mcpet.setDragging(false);
  clearDragIdleTimer();
  pet.classList.remove("dragging");
  if (wasClick) handlePetClick();
  else if (wasMoved) setAction("idle");
}

pet.addEventListener("pointerup", (event) => finishDrag(event.pointerId));
pet.addEventListener("pointercancel", () => finishDrag());
// A release the page never saw (focus change, display change) must not leave
// the drag, and the solid window, stuck.
pet.addEventListener("lostpointercapture", (event) => finishDrag(event.pointerId));
window.addEventListener("blur", () => finishDrag());
pet.addEventListener("animationend", (event) => {
  if (event.animationName === "pet-hop") pet.classList.remove("hop");
});

chatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void sendChatMessage();
});

// Markdown links open through the validated URL bridge instead of navigating
// the pet window.
chatLog.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const anchor = target.closest("a");
  if (!anchor) return;
  event.preventDefault();
  event.stopPropagation();
  const href = anchor.getAttribute("href") ?? "";
  if (href) void window.mcpet.openUrl(href);
});

chatInput.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    closeChat();
  }
});

window.mcpet.onChatEvent(handleChatEvent);

bubble.addEventListener("click", (event) => {
  event.stopPropagation();
  if (bubbleUrl) void window.mcpet.openUrl(bubbleUrl);
});

window.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  window.mcpet.notifySleepInteraction();
  window.mcpet.showContextMenu();
});

window.addEventListener("resize", sendHitRegions);

sprite.addEventListener("load", () => drawFrame());
sprite.addEventListener("error", () => drawFallback());

window.mcpet.onCommand(({ id, command, payload }) => {
  // Status polls are not actions; everything else (act, say, look, travel,
  // stop) comes from the control API or a script and dismisses the chat box.
  if (command !== "status") closeChatForPetAction();
  try {
    if (command === "act") {
      const action = String(payload.action_id ?? "");
      if (!animationFor(action)) {
        throw new Error(
          `unknown action: ${action}; call pet_actions for this pet's action set`,
        );
      }
      let durationMs: number | undefined;
      if (payload.duration_ms !== undefined && payload.duration_ms !== null) {
        durationMs = Number(payload.duration_ms);
        if (!Number.isFinite(durationMs) || durationMs < 100 || durationMs > 600_000) {
          throw new Error("duration_ms must be between 100 and 600000");
        }
        durationMs = Math.round(durationMs);
      }
      setAction(action, durationMs);
      sendResult({
        id,
        ok: true,
        result: { action_id: action, shown: true, duration_ms: durationMs ?? null },
      });
      return;
    }

    if (command === "look") {
      if (!supportsLookDirections()) {
        throw new Error("active pet does not support look directions (V2 sprite sheet required)");
      }
      const angle = Number(payload.angle);
      if (!Number.isFinite(angle)) throw new Error("angle must be a number");
      const ttlRaw = payload.ttl_ms;
      const ttlMs = ttlRaw === undefined ? undefined : Number(ttlRaw);
      if (ttlMs !== undefined && (!Number.isFinite(ttlMs) || ttlMs <= 0)) {
        throw new Error("ttl_ms must be a positive number");
      }
      const index = lookIndexForAngle(angle);
      setLook(index, ttlMs);
      sendResult({
        id,
        ok: true,
        result: { angle: index * LOOK_ANGLE_STEP, index, shown: true },
      });
      return;
    }

    if (command === "travel") {
      const direction = String(payload.direction ?? "");
      if (direction === "stop") {
        setAction("idle");
        sendResult({ id, ok: true, result: { moving: false } });
        return;
      }
      if (direction !== "left" && direction !== "right") {
        throw new Error("direction must be left, right, or stop");
      }
      const speed = Number(payload.speed ?? 600);
      setTravel(direction, Number.isFinite(speed) ? speed : 600);
      sendResult({ id, ok: true, result: { moving: true, direction } });
      return;
    }

    if (command === "say") {
      const text = String(payload.text ?? "");
      const ttlMs = Number(payload.ttl_ms ?? DEFAULT_BUBBLE_TTL_MS);
      const url = typeof payload.url === "string" ? payload.url.trim() : "";
      showBubble(
        text,
        Number.isFinite(ttlMs) ? ttlMs : DEFAULT_BUBBLE_TTL_MS,
        url || undefined,
      );
      sendResult({
        id,
        ok: true,
        result: { shown: true, text, ...(url ? { url } : {}) },
      });
      return;
    }

    if (command === "stop") {
      setAction("idle");
      if (!activeNotification) hideBubble();
      sendResult({ id, ok: true, result: { stopped: true } });
      return;
    }

    if (command === "status") {
      const now = performance.now();
      const remainingMs =
        actionEndsAt === null ? null : Math.max(0, Math.round(actionEndsAt - now));
      const look = effectiveLookIndex();
      sendResult({
        id,
        ok: true,
        result: {
          currentAction,
          action: {
            id: currentAction,
            duration_ms: actionDurationMs,
            started_at:
              actionStartedAt === null ? null : new Date(actionStartedAt).toISOString(),
            ends_at:
              remainingMs === null ? null : new Date(Date.now() + remainingMs).toISOString(),
            remaining_ms: remainingMs,
          },
          bubble: bubble.classList.contains("hidden") ? null : bubbleText.textContent,
          lookAngle: look === null ? null : look * LOOK_ANGLE_STEP,
          pet: activePet,
        },
      });
      return;
    }

    throw new Error(`unknown command: ${command}`);
  } catch (error) {
    sendResult({
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

window.mcpet.onSettingsChanged((next) => {
  settings = next;
  applyScale();
  void loadBootstrap();
});

window.mcpet.onNotification((notification) => {
  if (notification) {
    closeChatForPetAction();
    showNotification(notification);
  } else if (activeNotification) hideBubble();
});

window.mcpet.onGaze((index) => {
  const next =
    typeof index === "number" &&
    Number.isInteger(index) &&
    index >= 0 &&
    index < LOOK_ANGLES.length
      ? index
      : null;
  if (next === autoLookIndex) return;
  autoLookIndex = next;
  drawFrame();
});

window.mcpet.onPresence((event) => {
  if (event.away) {
    pendingWelcome = false;
    return;
  }
  if (!event.returned || interactionBlocked()) return;

  if (actionBusy()) {
    const policy = settings.duringAction.welcomeBack;
    if (policy === "suppress") return;
    if (policy === "defer") {
      pendingWelcome = true;
      return;
    }
  }
  playWelcome();
});

window.mcpet.onHover((event) => {
  if (interactionBlocked()) return;

  const requested = typeof event?.action === "string" ? event.action : "";
  const action = animationFor(requested)
    ? requested
    : animationFor("jumping")
      ? "jumping"
      : "idle";
  if (action === "idle") return;
  const payload = {
    action,
    jumpX: Number.isFinite(event.jumpX) ? event.jumpX : 0,
    jumpY: Number.isFinite(event.jumpY) ? event.jumpY : 0,
    message: settings.hoverMessage.trim(),
  };

  if (actionBusy()) {
    const policy = settings.duringAction.hover;
    if (policy === "suppress") return;
    if (policy === "queue") {
      pendingHover = payload;
      return;
    }
  }
  playHover(payload);
});

window.mcpet.onActivity((event) => {
  if (
    currentAction !== "idle" ||
    lookIndex !== null ||
    traveling ||
    dragging !== null ||
    actionEndsAt !== null
  ) {
    return;
  }
  const requested = typeof event?.action === "string" ? event.action : "";
  const action = animationFor(requested) ? requested : null;
  if (!action) return;

  const rawDuration = Number(event.durationMs);
  const durationMs = Number.isFinite(rawDuration) && rawDuration > 0
    ? Math.min(600_000, Math.max(100, Math.round(rawDuration)))
    : undefined;
  setAction(action, durationMs);

  const message = typeof event.message === "string" ? event.message.trim() : "";
  if (message) {
    const rawTtl = Number(event.messageTtlMs);
    const ttl = Number.isFinite(rawTtl) && rawTtl > 0 ? rawTtl : durationMs ?? 2_500;
    showBubble(message, Math.min(60_000, Math.max(500, Math.round(ttl))));
  }
});

window.mcpet.onSleepMode((event) => {
  if (event.active) {
    if (!animationFor("sleep") || actionBusy() || interactionBlocked()) return;
    scheduledSleep = true;
    setAction("sleep");
    return;
  }
  if (!scheduledSleep) return;
  scheduledSleep = false;
  if (currentAction === "sleep") setAction("idle");
});

async function start(): Promise<void> {
  await loadBootstrap();
  drawFrame();
  sendHitRegions();
  animationFrame = requestAnimationFrame(tick);
}

void start();

window.addEventListener("beforeunload", () => {
  cancelAnimationFrame(animationFrame);
  if (bubbleTimer !== null) window.clearTimeout(bubbleTimer);
  clearLookTimer();
  clearDragIdleTimer();
});
