#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

if (process.env.JARELA_PET_DEBUG === "1") {
  console.error(
    "[jarela-pet-mcp] boot",
    process.cwd(),
    process.env.APPDATA,
    process.env.JARELA_PET_DEBUG,
  );
}

process.on("uncaughtException", (error) => {
  console.error("[jarela-pet-mcp] uncaught exception:", error);
});
process.on("unhandledRejection", (error) => {
  console.error("[jarela-pet-mcp] unhandled rejection:", error);
});

const EVENT_TYPES = [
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
];

const MIN_DURATION_MS = 100;
const MAX_DURATION_MS = 600_000;
const MAX_SCRIPT_STEPS = 50;

const DURATION_SCHEMA = z
  .number()
  .int()
  .min(MIN_DURATION_MS)
  .max(MAX_DURATION_MS)
  .describe(
    `How long the action plays, in milliseconds (${MIN_DURATION_MS}-${MAX_DURATION_MS}). Frames loop as needed, then the pet returns to idle. Omit to play one natural cycle.`,
  );

const ACTION_ID_SCHEMA = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .describe(
    "Action ID from pet_actions. The active pet may expose custom action sets from its pet.json; call pet_actions first when unsure.",
  );

const SCRIPT_STEP_SCHEMA = z
  .object({
    action_id: ACTION_ID_SCHEMA
      .optional()
      .describe("Animation to play for this step. Use instead of event_type."),
    event_type: z
      .enum(EVENT_TYPES)
      .optional()
      .describe("Semantic status mapped to an action. Use instead of action_id."),
    message: z
      .string()
      .trim()
      .max(280)
      .optional()
      .describe("Optional speech bubble text, up to 280 characters."),
    duration_ms: z
      .number()
      .int()
      .min(MIN_DURATION_MS)
      .max(MAX_DURATION_MS)
      .optional()
      .describe("How long the step lasts. Defaults to one animation cycle."),
    message_ttl_ms: z
      .number()
      .int()
      .min(500)
      .max(60_000)
      .optional()
      .describe("How long the bubble stays visible. Defaults to the step duration, capped at 60 seconds."),
  })
  .refine(
    (step) => {
      const hasAction = step.action_id !== undefined;
      const hasEvent = step.event_type !== undefined;
      if (hasAction && hasEvent) return false;
      return hasAction || hasEvent || Boolean(step.message?.trim());
    },
    {
      message:
        "Each step needs exactly one of action_id or event_type, or a message for a bubble-only step.",
    },
  );

const DEFAULT_MCP_CONFIG = {
  serverName: "jarela-pet",
  requestTimeoutMs: 5_000,
};

const RETRY_DELAYS_MS = [200, 400, 800, 1_600, 3_000];
const RUNTIME_WAIT_MS = 2_000;

function readMcpConfig() {
  try {
    const configPath = join(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "jarela-pet.config.json",
    );
    const raw = JSON.parse(readFileSync(configPath, "utf8"));
    const mcp = raw && typeof raw === "object" ? raw.mcp : undefined;
    const serverName =
      mcp && typeof mcp.serverName === "string" && mcp.serverName.trim()
        ? mcp.serverName.trim()
        : DEFAULT_MCP_CONFIG.serverName;
    const requestTimeoutMs = Number.isFinite(mcp?.requestTimeoutMs)
      ? Math.min(60_000, Math.max(100, Math.round(mcp.requestTimeoutMs)))
      : DEFAULT_MCP_CONFIG.requestTimeoutMs;
    return { serverName, requestTimeoutMs };
  } catch {
    return { ...DEFAULT_MCP_CONFIG };
  }
}

const MCP_CONFIG = readMcpConfig();

function userDataDir() {
  if (process.platform === "win32") {
    return join(process.env.APPDATA ?? join(os.homedir(), "AppData", "Roaming"), "jarela-pet");
  }
  if (process.platform === "darwin") {
    return join(os.homedir(), "Library", "Application Support", "jarela-pet");
  }
  return join(process.env.XDG_CONFIG_HOME ?? join(os.homedir(), ".config"), "jarela-pet");
}

function readRuntime() {
  try {
    return JSON.parse(readFileSync(join(userDataDir(), "runtime.json"), "utf8"));
  } catch {
    if (process.env.JARELA_PET_DEBUG === "1") {
      console.error("[jarela-pet-mcp] runtime not readable from", userDataDir());
    }
    return null;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function connection() {
  const envUrl = process.env.JARELA_PET_URL?.trim() || null;
  const envToken = process.env.JARELA_PET_TOKEN?.trim() || null;
  let runtime = readRuntime();

  // The app writes runtime.json as it starts. If a tool call lands in the gap
  // between app launches, wait briefly for the new file instead of failing on
  // the first attempt.
  if ((!envUrl || !envToken) && !runtime) {
    const deadline = Date.now() + RUNTIME_WAIT_MS;
    while (!runtime && Date.now() < deadline) {
      await sleep(150);
      runtime = readRuntime();
    }
  }

  if (process.env.JARELA_PET_DEBUG === "1") {
    console.error("[jarela-pet-mcp] connection", {
      envUrl,
      envToken,
      runtime,
      dataDir: userDataDir(),
    });
  }

  const baseUrl = envUrl ?? (runtime ? `http://127.0.0.1:${runtime.port}` : null);
  const token = envToken ?? runtime?.token ?? null;
  if (!baseUrl || !token) {
    throw new Error("Jarela Pet is not running (runtime.json not found). Start the pet app first.");
  }
  return { baseUrl, token };
}

function isTransient(error) {
  const message = error instanceof Error ? error.message : String(error);
  return /fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket|network|timeout|aborted|not running|runtime\.json|unauthorized|401/i.test(message);
}

async function request(path, options = {}) {
  let lastError;
  const maxAttempts = RETRY_DELAYS_MS.length + 1;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const { baseUrl, token } = await connection();
      const response = await fetch(`${baseUrl}${path}`, {
        method: options.method ?? "GET",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
          ...(options.headers ?? {}),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(MCP_CONFIG.requestTimeoutMs),
      });

      const data = await response.json().catch(() => ({}));

      // A pet restart rotates the bearer token. Re-read runtime.json before
      // surfacing a 401, and keep waiting through short restarts.
      if (response.status === 401) {
        lastError = new Error(data.error ?? "Jarela Pet rejected the bearer token");
        if (attempt < maxAttempts - 1) {
          await sleep(RETRY_DELAYS_MS[attempt]);
          continue;
        }
        throw lastError;
      }

      if (!response.ok || data.ok === false) {
        throw new Error(data.error ?? `Jarela Pet HTTP ${response.status}`);
      }
      return data;
    } catch (error) {
      lastError = error;
      if (attempt < maxAttempts - 1 && isTransient(error)) {
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw error;
    }
  }

  throw lastError;
}

function result(value) {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
    structuredContent: value,
  };
}

function failure(error) {
  return {
    content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
    isError: true,
  };
}

async function tool(fn) {
  try {
    return result(await fn());
  } catch (error) {
    return failure(error);
  }
}

const server = new McpServer({ name: MCP_CONFIG.serverName, version: "0.1.0" });

server.tool(
  "pet_status",
  "Report whether the Jarela Pet app is running, which pet is active, and what it is doing. Includes the current action with its duration and time remaining, and the running script (step index, current step, message, and progress) when one is active. Also reports user status based on system-wide mouse and keyboard activity: userStatus.atComputer, userStatus.state (active/idle/away), userStatus.idleForMs, and the away timeout. Call this first if you are unsure the pet is available.",
  {},
  { readOnlyHint: true, idempotentHint: true },
  async () => tool(() => request("/api/status")),
);

server.tool(
  "pet_actions",
  "List the animation actions this pet can play, each action's frame durations and default cycle duration (cycle_ms), and whether it supports look directions. The active pet's pet.json can add or override action sets, so call this before pet_act, pet_script, or pet_look if you do not know what is available.",
  {},
  { readOnlyHint: true, idempotentHint: true },
  async () => tool(() => request("/api/actions")),
);

server.tool(
  "pet_act",
  "Play an animation on the desktop pet. Does not move the window. Use pet_actions first to discover valid IDs and their loop/fallback behavior. With duration_ms the animation plays until that time elapses, then returns to idle. Without it, a non-looping action finishes one cycle and hands off to its fallback; a looping action keeps playing until another action or pet_stop. Prefer pet_event for semantic status changes.",
  {
    action_id: ACTION_ID_SCHEMA,
    duration_ms: DURATION_SCHEMA.optional(),
  },
  { idempotentHint: true },
  async ({ action_id, duration_ms }) =>
    tool(() => request("/api/act", { method: "POST", body: { action_id, duration_ms } })),
);

server.tool(
  "pet_look",
  "Point the pet's gaze in a compass-like direction. Angles run clockwise from straight up: 0 = up, 90 = right, 180 = down, 270 = left; values snap to the nearest 22.5 degrees. Requires a V2 pet pack (check look.supported from pet_actions). The pose holds until another animation, pet_stop, or ttl_ms elapses.",
  {
    angle: z.number().min(0).max(360).describe("Gaze angle in degrees, clockwise from up."),
    ttl_ms: z
      .number()
      .int()
      .min(100)
      .max(60_000)
      .optional()
      .describe("How long to hold the gaze before returning to idle. Omit to hold until changed."),
  },
  { idempotentHint: true },
  async ({ angle, ttl_ms }) =>
    tool(() => request("/api/look", { method: "POST", body: { angle, ttl_ms } })),
);

server.tool(
  "pet_stop",
  "Stop the current animation or look pose and hide the speech bubble, returning the pet to idle.",
  {},
  { idempotentHint: true },
  async () => tool(() => request("/api/stop", { method: "POST" })),
);

server.tool(
  "pet_say",
  "Show a short speech bubble on the desktop pet. Max 280 characters. Optionally attach a URL that opens when the bubble is clicked. Do not send code, logs, secrets, or file paths. The bubble is presentation, not a chat channel.",
  {
    text: z.string().trim().min(1).max(280).describe("Short bubble text."),
    ttl_ms: z.number().int().min(500).max(60_000).optional().describe("How long the bubble stays visible."),
    url: z
      .string()
      .trim()
      .max(2_048)
      .optional()
      .describe(
        "Optional URL opened when the bubble is clicked. http/https and custom protocols are allowed; file:, javascript:, data:, vbscript:, and about: are rejected.",
      ),
  },
  { idempotentHint: true },
  async ({ text, ttl_ms, url }) =>
    tool(() => request("/api/say", { method: "POST", body: { text, ttl_ms, url } })),
);

server.tool(
  "pet_event",
  "Set a semantic companion status on the pet: thinking, working, editing, running, testing, waiting, waving, success, error, or celebrating. Maps to an animation and optionally shows a short bubble. Use duration_ms to hold the status animation longer (it loops until then) and message_ttl_ms to control the bubble. Use pet_event for Jarela run/task/dream status mirroring; use pet_script for multi-step sequences.",
  {
    event_type: z.enum(EVENT_TYPES).describe("Semantic status event."),
    message: z.string().trim().max(280).optional().describe("Optional short bubble text."),
    duration_ms: DURATION_SCHEMA.optional(),
    message_ttl_ms: z
      .number()
      .int()
      .min(500)
      .max(60_000)
      .optional()
      .describe("How long the bubble stays visible, in milliseconds."),
  },
  { idempotentHint: true },
  async ({ event_type, message, duration_ms, message_ttl_ms }) =>
    tool(() =>
      request("/api/event", {
        method: "POST",
        body: { event_type, message, duration_ms, message_ttl_ms },
      }),
    ),
);

server.tool(
  "pet_script",
  "Run a scripted sequence of pet actions. Each step plays an action (or a semantic event_type) for duration_ms and can show a speech bubble. A step with only a message holds idle while the bubble is shown. Steps run automatically in order; pet_status reports the running script with the current step index, resolved action, message, duration, and remaining time. Set loop to repeat until stopped. Starting a script cancels the previous one; pet_stop, pet_act, pet_event, pet_look, or pet_move also stop it.",
  {
    steps: z
      .array(SCRIPT_STEP_SCHEMA)
      .min(1)
      .max(MAX_SCRIPT_STEPS)
      .describe("Ordered script steps (1-50)."),
    loop: z
      .boolean()
      .optional()
      .describe("Repeat the whole script until stopped. Defaults to false."),
    name: z
      .string()
      .trim()
      .max(80)
      .optional()
      .describe("Optional label reported by pet_status."),
  },
  { idempotentHint: true },
  async ({ steps, loop, name }) =>
    tool(() => request("/api/script", { method: "POST", body: { steps, loop, name } })),
);

server.tool(
  "pet_move",
  "Move the desktop pet so the center of its sprite is at screen coordinate (x, y). Coordinates are in Electron screen pixels (device-independent). The pet stays inside the display work area, so positions near an edge are clamped. With speed, the pet runs smoothly at that many screen pixels per second and idles on arrival; without speed it jumps instantly. The response reports the window position, distance, and duration.",
  {
    x: z.number().int().describe("Target screen X for the center of the pet."),
    y: z.number().int().describe("Target screen Y for the center of the pet."),
    speed: z
      .number()
      .min(10)
      .max(5000)
      .optional()
      .describe("Travel speed in screen pixels per second. Omit to jump instantly."),
  },
  { idempotentHint: true },
  async ({ x, y, speed }) =>
    tool(() => request("/api/move", { method: "POST", body: { x, y, speed } })),
);

server.tool(
  "pet_scale",
  "Set the pet's zoom factor between 0.5 and 3. The window resizes to fit the sprite and stays on screen. Use 1.5 for the default size.",
  {
    scale: z.number().min(0.5).max(3).describe("Size multiplier; 1.5 is the default."),
  },
  { idempotentHint: true },
  async ({ scale }) => tool(() => request("/api/scale", { method: "POST", body: { scale } })),
);

const transport = new StdioServerTransport();
await server.connect(transport);
