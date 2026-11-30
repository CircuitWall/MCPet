import { randomUUID } from "node:crypto";
import type {
  NotificationInput,
  NotificationSeverity,
  PetNotification,
  PetNotificationChoice,
} from "../shared/types";

const MAX_TITLE = 80;
const MAX_BODY = 280;
const MAX_CHOICES = 4;
const MAX_CHOICE_LABEL = 40;
const MAX_THREAD_ID = 200;
const DEFAULT_TTL_MS = 8_000;

export interface NotificationCenterDeps {
  present(notification: PetNotification | null): void;
  forwardChoice(
    notification: PetNotification,
    choice: PetNotificationChoice,
  ): Promise<void>;
  log?(message: string, error?: unknown): void;
}

function normalizeSeverity(value: unknown): NotificationSeverity {
  return value === "success" || value === "warning" || value === "error"
    ? value
    : "info";
}

function normalizeChoices(value: unknown): PetNotificationChoice[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const choices: PetNotificationChoice[] = [];
  for (const entry of value) {
    if (choices.length >= MAX_CHOICES) break;
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as Record<string, unknown>;
    const id = typeof raw.id === "string" ? raw.id.trim().slice(0, MAX_CHOICE_LABEL) : "";
    const label =
      typeof raw.label === "string" ? raw.label.trim().slice(0, MAX_CHOICE_LABEL) : "";
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    choices.push({ id, label });
  }
  return choices;
}

function normalizeThreadId(value: unknown): string | null {
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, MAX_THREAD_ID)
    : null;
}

export class NotificationCenter {
  private current: PetNotification | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: NotificationCenterDeps) {}

  notify(input: NotificationInput): PetNotification {
    const title = input.title.trim().slice(0, MAX_TITLE);
    if (!title) throw new Error("notification title is required");

    const notification: PetNotification = {
      id: randomUUID(),
      title,
      body: (input.body ?? "").trim().slice(0, MAX_BODY),
      severity: normalizeSeverity(input.severity),
      source: input.source ?? "agent",
      choices: normalizeChoices(input.choices),
      created_at: new Date().toISOString(),
      thread_id: normalizeThreadId(input.thread_id),
    };

    this.clearTimer();
    this.current = notification;
    this.deps.present(notification);

    // A notification with choices stays until the user picks one. A plain
    // notification is a transient bubble and clears itself.
    if (notification.choices.length === 0) {
      const ttlMs = Math.min(
        60_000,
        Math.max(500, Math.round(input.ttl_ms ?? DEFAULT_TTL_MS)),
      );
      this.timer = setTimeout(() => {
        this.timer = null;
        this.clear(notification.id);
      }, ttlMs);
      this.timer.unref?.();
    }

    return notification;
  }

  dismiss(id: string): boolean {
    if (!this.current || this.current.id !== id) return false;
    this.clear(id);
    return true;
  }

  clear(id?: string): void {
    if (id && (!this.current || this.current.id !== id)) return;
    this.clearTimer();
    this.current = null;
    this.deps.present(null);
  }

  snapshot(): PetNotification | null {
    if (!this.current) return null;
    return {
      ...this.current,
      choices: this.current.choices.map((choice) => ({ ...choice })),
    };
  }

  async choose(
    notificationId: string,
    choiceId: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const notification = this.current;
    if (!notification || notification.id !== notificationId) {
      return { ok: false, error: "notification not found" };
    }
    const choice = notification.choices.find((entry) => entry.id === choiceId);
    if (!choice) return { ok: false, error: "choice not found" };

    // Auto-dismiss before doing any network work. The UI should never leave a
    // stale card behind while the result is forwarded to the agent.
    this.clear(notification.id);
    void this.deps
      .forwardChoice(notification, choice)
      .catch((error) => this.deps.log?.("failed to forward notification choice", error));

    return { ok: true };
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
