import { randomBytes } from "node:crypto";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  COMPANION_EVENT_TYPES,
  EVENT_TO_ACTION,
  LOOK_ANGLES,
  MAX_ACTION_DURATION_MS,
  MAX_SCRIPT_STEPS,
  MIN_ACTION_DURATION_MS,
  AGENT_EVENT_TYPES,
  isLaunchableUrl,
  type CompanionEventType,
  type NotificationInput,
  type NotificationSeverity,
  type PetActionDescriptor,
  type PetCommandEnvelope,
  type PetNotification,
  type PetNotificationChoice,
  type PetScriptInput,
  type PetScriptStatus,
  type PetScriptStep,
  type PetSettings,
  type RuntimeFile,
  type AgentEventType,
} from "../shared/types";

const DEFAULT_PORT = 4380;
const PORT_ATTEMPTS = 10;
const MAX_BODY_BYTES = 64 * 1024;

export interface ControlApiDeps {
  getStatus(): Promise<unknown>;
  dispatch(
    command: PetCommandEnvelope["command"],
    payload: Record<string, unknown>,
  ): Promise<unknown>;
  moveTo(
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
  };
  stopMove(): void;
  startScript(input: PetScriptInput): PetScriptStatus;
  cancelScript(): void;
  getActionCatalog(): PetActionDescriptor[];
  getLookSupport(): boolean;
  setScale(scale: number): { scale: number };
  notify(input: NotificationInput): PetNotification;
  chooseNotification(
    notificationId: string,
    choiceId: string,
  ): Promise<{ ok: boolean; error?: string }>;
  subscribeAgentEvents(input: {
    agentId: string;
    threadId?: string | null;
    eventTypes?: AgentEventType[];
  }): Promise<PetSettings>;
  unsubscribeAgentEvents(): Promise<PetSettings>;
  /** Bridge reply/typing callback for the on-pet chat panel. */
  chatCallback(payload: Record<string, unknown>): boolean;
}

export interface ControlApi {
  port: number;
  token: string;
  close(): void;
}

function json(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function actionMap(
  actions: PetActionDescriptor[],
): Map<string, PetActionDescriptor> {
  return new Map(actions.map((action) => [action.id, action]));
}

function isEventType(value: unknown): value is CompanionEventType {
  return typeof value === "string" && (COMPANION_EVENT_TYPES as readonly string[]).includes(value);
}

function isAgentEventType(value: unknown): value is AgentEventType {
  return typeof value === "string" && (AGENT_EVENT_TYPES as readonly string[]).includes(value);
}

function notificationSeverity(value: unknown): NotificationSeverity | undefined {
  return value === "info" || value === "success" || value === "warning" || value === "error"
    ? value
    : undefined;
}

function parseActionDuration(
  value: unknown,
  field = "duration_ms",
): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${field} must be a number`);
  }
  const duration = Math.round(value);
  if (duration < MIN_ACTION_DURATION_MS || duration > MAX_ACTION_DURATION_MS) {
    throw new Error(
      `${field} must be between ${MIN_ACTION_DURATION_MS} and ${MAX_ACTION_DURATION_MS} ms`,
    );
  }
  return duration;
}

function parseScriptStep(
  value: unknown,
  index: number,
  actions: Map<string, PetActionDescriptor>,
): PetScriptStep {
  const prefix = `steps[${index}]`;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${prefix} must be an object`);
  }
  const raw = value as Record<string, unknown>;
  const hasAction = raw.action_id !== undefined;
  const hasEvent = raw.event_type !== undefined;
  if (hasAction && hasEvent) {
    throw new Error(`${prefix} needs at most one of action_id or event_type`);
  }

  if (raw.message !== undefined && typeof raw.message !== "string") {
    throw new Error(`${prefix}.message must be a string`);
  }
  const message = typeof raw.message === "string" ? raw.message.trim() : "";
  if (message.length > 280) {
    throw new Error(`${prefix}.message must be at most 280 characters`);
  }
  if (!hasAction && !hasEvent && !message) {
    throw new Error(`${prefix} needs action_id, event_type, or message`);
  }

  let actionId: string;
  let eventType: CompanionEventType | undefined;
  if (hasEvent) {
    if (!isEventType(raw.event_type)) {
      throw new Error(
        `${prefix}.event_type must be one of: ${COMPANION_EVENT_TYPES.join(", ")}`,
      );
    }
    eventType = raw.event_type;
    actionId = EVENT_TO_ACTION[eventType];
  } else if (hasAction) {
    if (typeof raw.action_id !== "string" || !actions.has(raw.action_id)) {
      throw new Error(
        `${prefix}.action_id must be one of: ${[...actions.keys()].join(", ")}`,
      );
    }
    actionId = raw.action_id;
  } else {
    // Bubble-only step: hold idle for the step duration.
    actionId = "idle";
  }

  const action = actions.get(actionId);
  if (!action) {
    throw new Error(`${prefix} resolves to an action the active pet does not provide`);
  }

  const duration = parseActionDuration(raw.duration_ms, `${prefix}.duration_ms`) ?? action.cycle_ms;

  let messageTtlMs: number | undefined;
  if (raw.message_ttl_ms !== undefined) {
    if (typeof raw.message_ttl_ms !== "number" || !Number.isFinite(raw.message_ttl_ms)) {
      throw new Error(`${prefix}.message_ttl_ms must be a number`);
    }
    messageTtlMs = Math.min(60_000, Math.max(500, Math.round(raw.message_ttl_ms)));
  }

  return {
    action_id: actionId,
    ...(eventType === undefined ? {} : { event_type: eventType }),
    ...(message ? { message } : {}),
    duration_ms: duration,
    ...(messageTtlMs === undefined ? {} : { message_ttl_ms: messageTtlMs }),
  };
}

function parseScript(
  body: Record<string, unknown>,
  actions: Map<string, PetActionDescriptor>,
): PetScriptInput {
  if (!Array.isArray(body.steps) || body.steps.length === 0) {
    throw new Error("steps must be a non-empty array");
  }
  if (body.steps.length > MAX_SCRIPT_STEPS) {
    throw new Error(`steps may contain at most ${MAX_SCRIPT_STEPS} entries`);
  }
  if (body.loop !== undefined && typeof body.loop !== "boolean") {
    throw new Error("loop must be a boolean");
  }
  if (body.name !== undefined && typeof body.name !== "string") {
    throw new Error("name must be a string");
  }
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";

  return {
    name: name || null,
    loop: body.loop === true,
    steps: body.steps.map((entry, index) =>
      parseScriptStep(entry, index, actions),
    ),
  };
}

function parseNotificationChoices(value: unknown): PetNotificationChoice[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error("choices must be an array");
  if (value.length > 4) throw new Error("choices may contain at most four entries");
  return value.map((entry) => {
    if (!entry || typeof entry !== "object") throw new Error("each choice must be an object");
    const raw = entry as Record<string, unknown>;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    const label = typeof raw.label === "string" ? raw.label.trim() : "";
    if (!id || id.length > 40 || !label || label.length > 40) {
      throw new Error("each choice needs an id and label of 1-40 characters");
    }
    return { id, label };
  });
}

function parseNotification(body: Record<string, unknown>): NotificationInput {
  const title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title || title.length > 80) {
    throw new Error("title must be 1-80 characters");
  }
  const text = typeof body.body === "string" ? body.body.trim() : "";
  if (text.length > 280) throw new Error("body must be at most 280 characters");
  const threadId =
    typeof body.thread_id === "string" && body.thread_id.trim()
      ? body.thread_id.trim().slice(0, 200)
      : undefined;
  const ttl =
    typeof body.ttl_ms === "number" && Number.isFinite(body.ttl_ms)
      ? Math.min(60_000, Math.max(500, Math.round(body.ttl_ms)))
      : undefined;
  return {
    title,
    body: text,
    severity: notificationSeverity(body.severity),
    source: "agent",
    choices: parseNotificationChoices(body.choices),
    thread_id: threadId,
    ttl_ms: ttl,
  };
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error("request body too large");
    chunks.push(buffer);
  }
  if (chunks.length === 0) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("request body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}

async function listenOnFreePort(server: Server): Promise<number> {
  for (let offset = 0; offset < PORT_ATTEMPTS; offset += 1) {
    const port = DEFAULT_PORT + offset;
    try {
      await listen(server, port);
      return port;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") continue;
      throw error;
    }
  }
  throw new Error(`no free control port in ${DEFAULT_PORT}-${DEFAULT_PORT + PORT_ATTEMPTS - 1}`);
}

export async function startControlApi(
  deps: ControlApiDeps,
  runtimePath: string,
): Promise<ControlApi> {
  const token = randomBytes(32).toString("hex");

  const server = createServer(async (req, res) => {
    try {
      if (req.headers.origin) {
        json(res, 403, { ok: false, error: "browser origins are not allowed" });
        return;
      }

      const host = String(req.headers.host ?? "");
      if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) {
        json(res, 403, { ok: false, error: "loopback host required" });
        return;
      }

      const url = new URL(req.url ?? "/", `http://${host}`);

      if (req.method === "GET" && url.pathname === "/api/health") {
        json(res, 200, { ok: true, app: "mcpet" });
        return;
      }

      if (req.headers.authorization !== `Bearer ${token}`) {
        json(res, 401, { ok: false, error: "missing or invalid bearer token" });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/status") {
        json(res, 200, await deps.getStatus());
        return;
      }

      // The configured bridge posts the routed agent's reply (or a typing
      // hint) here. The bearer token is the per-launch control token the
      // bridge received in the configured reply-token header.
      if (req.method === "POST" && url.pathname === "/api/chat/callback") {
        const body = await readJson(req);
        const handled = deps.chatCallback(body);
        json(res, 200, { ok: true, handled });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/actions") {
        json(res, 200, {
          ok: true,
          actions: deps.getActionCatalog(),
          look: {
            supported: deps.getLookSupport(),
            angles: LOOK_ANGLES,
          },
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/act") {
        const body = await readJson(req);
        const actions = actionMap(deps.getActionCatalog());
        const action =
          typeof body.action_id === "string"
            ? actions.get(body.action_id)
            : undefined;
        if (!action) {
          json(res, 400, {
            ok: false,
            error: "action_id must be one of the active pet's actions; call pet_actions to discover them",
          });
          return;
        }
        let durationMs: number | undefined;
        try {
          durationMs = parseActionDuration(body.duration_ms);
        } catch (error) {
          json(res, 400, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
          return;
        }
        deps.cancelScript();
        deps.stopMove();
        const result = await deps.dispatch("act", {
          action_id: action.id,
          ...(durationMs === undefined ? {} : { duration_ms: durationMs }),
        });
        json(res, 200, {
          ok: true,
          action_id: action.id,
          duration_ms: durationMs ?? null,
          result,
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/look") {
        const body = await readJson(req);
        const angle = Number(body.angle);
        if (!Number.isFinite(angle) || angle < 0 || angle > 360) {
          json(res, 400, { ok: false, error: "angle must be a number between 0 and 360" });
          return;
        }
        let ttlMs: number | undefined;
        if (body.ttl_ms !== undefined) {
          if (typeof body.ttl_ms !== "number" || !Number.isFinite(body.ttl_ms)) {
            json(res, 400, { ok: false, error: "ttl_ms must be a number" });
            return;
          }
          ttlMs = Math.min(60_000, Math.max(100, Math.round(body.ttl_ms)));
        }
        deps.cancelScript();
        deps.stopMove();
        const result = await deps.dispatch("look", {
          angle,
          ...(ttlMs === undefined ? {} : { ttl_ms: ttlMs }),
        });
        json(res, 200, {
          ok: true,
          requested_angle: angle,
          ...(result as Record<string, unknown>),
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/stop") {
        deps.cancelScript();
        deps.stopMove();
        const result = await deps.dispatch("stop", {});
        json(res, 200, { ok: true, ...(result as Record<string, unknown>) });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/say") {
        const body = await readJson(req);
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text || text.length > 280) {
          json(res, 400, { ok: false, error: "text must be 1-280 characters" });
          return;
        }
        const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
        if (rawUrl && (rawUrl.length > 2_048 || !isLaunchableUrl(rawUrl))) {
          json(res, 400, {
            ok: false,
            error: "url must be an allowed absolute URL up to 2048 characters",
          });
          return;
        }
        const ttlMs =
          typeof body.ttl_ms === "number" && Number.isFinite(body.ttl_ms)
            ? Math.min(60_000, Math.max(500, Math.round(body.ttl_ms)))
            : undefined;
        const result = await deps.dispatch("say", {
          text,
          ...(ttlMs === undefined ? {} : { ttl_ms: ttlMs }),
          ...(rawUrl ? { url: rawUrl } : {}),
        });
        json(res, 200, {
          ok: true,
          shown: true,
          text,
          ...(rawUrl ? { url: rawUrl } : {}),
          result,
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/event") {
        const body = await readJson(req);
        if (!isEventType(body.event_type)) {
          json(res, 400, {
            ok: false,
            error: `event_type must be one of: ${COMPANION_EVENT_TYPES.join(", ")}`,
          });
          return;
        }
        const actionId = EVENT_TO_ACTION[body.event_type];
        let durationMs: number | undefined;
        try {
          durationMs = parseActionDuration(body.duration_ms);
        } catch (error) {
          json(res, 400, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
          return;
        }
        let messageTtlMs: number | undefined;
        if (body.message_ttl_ms !== undefined) {
          if (typeof body.message_ttl_ms !== "number" || !Number.isFinite(body.message_ttl_ms)) {
            json(res, 400, { ok: false, error: "message_ttl_ms must be a number" });
            return;
          }
          messageTtlMs = Math.min(60_000, Math.max(500, Math.round(body.message_ttl_ms)));
        }
        deps.cancelScript();
        deps.stopMove();
        await deps.dispatch("act", {
          action_id: actionId,
          ...(durationMs === undefined ? {} : { duration_ms: durationMs }),
        });
        const message = typeof body.message === "string" ? body.message.trim().slice(0, 280) : "";
        if (message) {
          await deps.dispatch("say", {
            text: message,
            ...(messageTtlMs === undefined ? {} : { ttl_ms: messageTtlMs }),
          });
        }
        json(res, 200, {
          ok: true,
          event_type: body.event_type,
          action_id: actionId,
          duration_ms: durationMs ?? null,
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/script") {
        const body = await readJson(req);
        let input: PetScriptInput;
        try {
          input = parseScript(body, actionMap(deps.getActionCatalog()));
        } catch (error) {
          json(res, 400, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
          return;
        }
        deps.cancelScript();
        deps.stopMove();
        const script = deps.startScript(input);
        json(res, 200, { ok: true, script });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/move") {
        const body = await readJson(req);
        const x = Number(body.x);
        const y = Number(body.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          json(res, 400, { ok: false, error: "x and y must be finite numbers" });
          return;
        }
        let speed: number | undefined;
        if (body.speed !== undefined) {
          speed = Number(body.speed);
          if (!Number.isFinite(speed) || speed < 10 || speed > 5000) {
            json(res, 400, {
              ok: false,
              error: "speed must be between 10 and 5000 pixels per second",
            });
            return;
          }
        }
        deps.cancelScript();
        const position = deps.moveTo(Math.round(x), Math.round(y), speed);
        json(res, 200, { ok: true, ...position });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/scale") {
        const body = await readJson(req);
        const scale = Number(body.scale);
        if (!Number.isFinite(scale) || scale < 0.5 || scale > 3) {
          json(res, 400, { ok: false, error: "scale must be a number between 0.5 and 3" });
          return;
        }
        const result = deps.setScale(scale);
        json(res, 200, { ok: true, ...result });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/notify") {
        const body = await readJson(req);
        let input: NotificationInput;
        try {
          input = parseNotification(body);
        } catch (error) {
          json(res, 400, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
          return;
        }
        const notification = deps.notify(input);
        json(res, 200, { ok: true, notification });
        return;
      }

      const choiceMatch = url.pathname.match(/^\/api\/notifications\/([^/]+)\/choice$/);
      if (req.method === "POST" && choiceMatch) {
        const body = await readJson(req);
        const choiceId =
          typeof body.choice_id === "string" ? body.choice_id.trim() : "";
        if (!choiceId) {
          json(res, 400, { ok: false, error: "choice_id is required" });
          return;
        }
        const result = await deps.chooseNotification(
          decodeURIComponent(choiceMatch[1]),
          choiceId,
        );
        json(res, result.error === "choice not found" ? 400 : result.ok ? 200 : 404, result);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/subscribe-events") {
        const body = await readJson(req);
        const agentId =
          typeof body.agent_id === "string" ? body.agent_id.trim() : "";
        if (!agentId || agentId.length > 200) {
          json(res, 400, { ok: false, error: "agent_id must be 1-200 characters" });
          return;
        }
        const threadId =
          typeof body.thread_id === "string" && body.thread_id.trim()
            ? body.thread_id.trim().slice(0, 200)
            : null;
        let eventTypes: AgentEventType[] | undefined;
        if (body.event_types !== undefined) {
          if (!Array.isArray(body.event_types)) {
            json(res, 400, { ok: false, error: "event_types must be an array" });
            return;
          }
          const invalid = body.event_types.find((entry) => !isAgentEventType(entry));
          if (invalid !== undefined) {
            json(res, 400, {
              ok: false,
              error: `unknown event type: ${String(invalid)}`,
            });
            return;
          }
          eventTypes = body.event_types as AgentEventType[];
        }
        const settings = await deps.subscribeAgentEvents({
          agentId,
          threadId,
          eventTypes,
        });
        json(res, 200, { ok: true, settings });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/unsubscribe-events") {
        const settings = await deps.unsubscribeAgentEvents();
        json(res, 200, { ok: true, settings });
        return;
      }

      json(res, 404, { ok: false, error: "not found" });
    } catch (error) {
      json(res, 503, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  const port = await listenOnFreePort(server);

  const runtime: RuntimeFile = {
    port,
    token,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  };
  const persistRuntime = () => {
    mkdirSync(dirname(runtimePath), { recursive: true });
    writeFileSync(runtimePath, `${JSON.stringify(runtime, null, 2)}\n`);
  };
  persistRuntime();

  // The stdio MCP bridge discovers this file per request. Rewrite it while the
  // app is alive so a deleted or externally clobbered runtime file heals on its
  // own instead of leaving the bridge permanently unable to reconnect.
  const heartbeat = setInterval(() => {
    try {
      persistRuntime();
    } catch {
      // The next tick retries; a transient write failure is not fatal.
    }
  }, 5_000);
  heartbeat.unref?.();

  return {
    port,
    token,
    close() {
      clearInterval(heartbeat);
      server.close();
      try {
        unlinkSync(runtimePath);
      } catch {
        // The runtime file may already be gone.
      }
    },
  };
}
