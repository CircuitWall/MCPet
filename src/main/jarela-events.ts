import {
  SYSTEM_EVENT_TYPES,
  type NotificationInput,
  type NotificationSeverity,
  type PetSettings,
  type SystemEventType,
} from "../shared/types";

const MAX_MESSAGE_CHARS = 2_000;
const MAX_PREVIEW_CHARS = 180;

export interface SystemEventPipeDeps {
  getSettings(): PetSettings;
  notify(input: NotificationInput): void;
  sendToAgent(message: string): Promise<void>;
  log?(message: string, error?: unknown): void;
}

function safeLine(value: unknown, max = MAX_PREVIEW_CHARS): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function isSystemEventType(value: unknown): value is SystemEventType {
  return (
    typeof value === "string" &&
    (SYSTEM_EVENT_TYPES as readonly string[]).includes(value)
  );
}

function severity(value: unknown, fallback: NotificationSeverity): NotificationSeverity {
  return value === "success" || value === "warning" || value === "error"
    ? value
    : fallback;
}

function mapEvent(event: Record<string, unknown>): {
  notification: NotificationInput;
  agentMessage: string;
  dedupeKey: string;
} | null {
  const type = event.type;
  if (!isSystemEventType(type)) return null;
  const ts = typeof event.ts === "number" ? event.ts : Date.now();

  if (type === "task_completed") {
    if (event.silent === true) return null;
    const status = event.status;
    if (status !== "done" && status !== "error") return null;
    const preview = safeLine(event.preview);
    const error = safeLine(event.error);
    const title = status === "done" ? "Task complete" : "Task failed";
    const body =
      status === "done"
        ? preview || "A background task finished."
        : error || "A background task failed.";
    const notification: NotificationInput = {
      title,
      body,
      severity: status === "done" ? "success" : "error",
      source: "jarela",
    };
    const agentMessage = [
      "Jarela system event: task_completed",
      `status: ${status}`,
      `task_id: ${safeLine(event.task_id, 80)}`,
      `agent_id: ${safeLine(event.agent_id, 80)}`,
      `thread_id: ${safeLine(event.thread_id, 120)}`,
      preview ? `preview: ${preview}` : "",
      error ? `error: ${error}` : "",
      "",
      "This is an event, not a user request. Decide whether the user needs a notification. If you need a choice, call pet_notify with up to four choices; the selected result will be sent back to this thread.",
    ]
      .filter(Boolean)
      .join("\n")
      .slice(0, MAX_MESSAGE_CHARS);
    return {
      notification,
      agentMessage,
      dedupeKey: `task:${safeLine(event.task_id, 80)}:${ts}`,
    };
  }

  if (type === "health_alert") {
    const recovered = event.status === "recovered";
    const label = safeLine(event.label, 60) || "An integration";
    const notification: NotificationInput = {
      title: recovered ? `${label} recovered` : `${label} needs attention`,
      body: recovered
        ? "The probe is green again."
        : event.status === "transient"
          ? "The probe is temporarily failing."
          : "The probe is failing. Open Jarela setup to review it.",
      severity: recovered
        ? "success"
        : severity(event.status === "transient" ? "warning" : "error", "error"),
      source: "jarela",
    };
    const agentMessage = [
      "Jarela system event: health_alert",
      `probe: ${safeLine(event.probe, 80)}`,
      `label: ${label}`,
      `category: ${safeLine(event.category, 40)}`,
      `status: ${safeLine(event.status, 40)}`,
      "",
      "This is an event, not a user request. Decide whether the user needs a notification. Avoid repeating details that may contain a secret.",
    ]
      .join("\n")
      .slice(0, MAX_MESSAGE_CHARS);
    return {
      notification,
      agentMessage,
      dedupeKey: `health:${safeLine(event.probe, 80)}:${safeLine(event.status, 40)}:${ts}`,
    };
  }

  // bridge_message_received
  const sender = safeLine(event.push_name, 60) || "a contact";
  const notification: NotificationInput = {
    title: "New message",
    body: `From ${sender}. Open Jarela to reply.`,
    severity: "info",
    source: "jarela",
  };
  const agentMessage = [
    "Jarela system event: bridge_message_received",
    `bridge_id: ${safeLine(event.bridge_id, 80)}`,
    `sender: ${sender}`,
    `is_group: ${event.is_group === true}`,
    `thread_id: ${safeLine(event.thread_id, 120)}`,
    "",
    "This is an event, not a user request. Do not reveal the message preview. Decide whether the user needs a notification.",
  ]
    .join("\n")
    .slice(0, MAX_MESSAGE_CHARS);
  return {
    notification,
    agentMessage,
    dedupeKey: `bridge:${safeLine(event.bridge_id, 80)}:${safeLine(event.thread_id, 120)}:${ts}`,
  };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

export class SystemEventPipe {
  private controller: AbortController | null = null;
  private readonly seen = new Set<string>();
  private forwardQueue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: SystemEventPipeDeps) {}

  start(): void {
    this.stop();
    const settings = this.deps.getSettings();
    if (
      !settings.systemEventsEnabled ||
      !settings.systemEventAgentId.trim() ||
      settings.systemEventTypes.length === 0
    ) {
      return;
    }

    const controller = new AbortController();
    this.controller = controller;
    void this.run(settings, controller.signal).catch((error) => {
      if (!controller.signal.aborted) {
        this.deps.log?.("system event pipe stopped", error);
      }
    });
  }

  restart(): void {
    this.start();
  }

  stop(): void {
    this.controller?.abort();
    this.controller = null;
  }

  private enqueueForward(message: string): void {
    this.forwardQueue = this.forwardQueue
      .then(() => this.deps.sendToAgent(message))
      .catch((error) => this.deps.log?.("failed to forward system event", error));
  }

  private handleEvent(
    settings: PetSettings,
    event: Record<string, unknown>,
  ): void {
    if (!isSystemEventType(event.type)) return;
    if (!settings.systemEventTypes.includes(event.type)) return;

    const mapped = mapEvent(event);
    if (!mapped) return;
    if (this.seen.has(mapped.dedupeKey)) return;
    this.seen.add(mapped.dedupeKey);
    if (this.seen.size > 200) {
      const oldest = this.seen.values().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }

    this.deps.notify(mapped.notification);
    this.enqueueForward(mapped.agentMessage);
  }

  private async run(settings: PetSettings, signal: AbortSignal): Promise<void> {
    const base = settings.jarelaUrl.replace(/\/+$/, "");
    let since = Date.now();
    let backoff = 1_000;

    while (!signal.aborted) {
      try {
        const url = `${base}/api/v1/events?since=${since}`;
        const response = await fetch(url, {
          headers: { accept: "text/event-stream" },
          signal,
        });
        if (!response.ok || !response.body) {
          throw new Error(`Jarela event stream returned ${response.status}`);
        }

        backoff = 1_000;
        await this.readStream(response.body, signal, (event) => {
          if (typeof event.ts === "number") since = Math.max(since, event.ts);
          this.handleEvent(settings, event);
        });
      } catch (error) {
        if (signal.aborted) return;
        this.deps.log?.("Jarela event stream disconnected", error);
      }

      if (!signal.aborted) await sleep(backoff, signal);
      backoff = Math.min(30_000, backoff * 2);
    }
  }

  private async readStream(
    body: ReadableStream<Uint8Array>,
    signal: AbortSignal,
    onEvent: (event: Record<string, unknown>) => void,
  ): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });

        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = block
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (data) {
            try {
              const parsed = JSON.parse(data) as unknown;
              if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                onEvent(parsed as Record<string, unknown>);
              }
            } catch {
              // Ignore malformed fragments; the next block may still be valid.
            }
          }
          boundary = buffer.indexOf("\n\n");
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
}
