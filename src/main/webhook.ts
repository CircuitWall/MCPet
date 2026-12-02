import {
  isHttpUrl,
  type WebhookEventName,
  type PetSettings,
} from "../shared/types";

export type UserState = "active" | "idle" | "away";

/** One poll sample of the user's system-wide activity and presence. */
export interface PresenceObservation {
  state: UserState;
  away: boolean;
  idleForMs: number;
  awayForMs: number | null;
  /** Epoch milliseconds of the sample. */
  at: number;
}

export interface WebhookClientDeps {
  getSettings(): PetSettings;
  log?(message: string, error?: unknown): void;
}

const MAX_BODY_BYTES = 64 * 1024;
const WHOLE_PLACEHOLDER = /^\{\{\s*([A-Za-z0-9_]+)\s*\}\}$/;
const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

/**
 * Render a JSON template by substituting `{{name}}` placeholders.
 *
 * A string that is exactly one placeholder keeps the placeholder's JSON type,
 * so `"idle_for_ms": "{{idleForMs}}"` posts a number. Embedded placeholders
 * are stringified in place.
 */
export function renderTemplate(
  template: unknown,
  context: Record<string, unknown>,
): unknown {
  if (typeof template === "string") {
    const whole = WHOLE_PLACEHOLDER.exec(template.trim());
    if (whole && Object.hasOwn(context, whole[1])) return context[whole[1]];
    return template.replace(PLACEHOLDER, (match, key: string) => {
      if (!Object.hasOwn(context, key)) return match;
      const value = context[key];
      return value === null ? "null" : String(value);
    });
  }
  if (Array.isArray(template)) {
    return template.map((entry) => renderTemplate(entry, context));
  }
  if (template !== null && typeof template === "object") {
    const rendered: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(template)) {
      rendered[key] = renderTemplate(value, context);
    }
    return rendered;
  }
  return template;
}

/**
 * Posts user input and presence transitions to a configured webhook.
 *
 * The body is whatever `template` renders to, so the wire schema belongs to
 * the configuration file. Input events are posted only when the user returns
 * from an away period, never for ordinary activity or a shorter quiet
 * stretch. Posts are coalesced by each event's `minIntervalMs`; receiving
 * bridges warn that senders must coalesce because every routed event can
 * start an agent run.
 */
export class WebhookClient {
  private prevIdleMs: number | null = null;
  private prevState: UserState | null = null;
  private prevAway: boolean | null = null;
  private lastAwayForMs: number | null = null;
  private readonly lastPostAt: Record<WebhookEventName, number> = {
    userInput: 0,
    userPresence: 0,
  };
  private sequence = 0;
  private warnedUrl: string | null = null;
  private queuedPresence: Record<string, unknown> | null = null;

  constructor(private readonly deps: WebhookClientDeps) {}

  /**
   * Feed one activity sample. Samples arrive from the same 50 ms poll that
   * schedules presence, so ordering is stable.
   */
  observe(observation: PresenceObservation): void {
    const previousIdleMs = this.prevIdleMs;
    const previousState = this.prevState;
    const previousAway = this.prevAway;
    const previousAwayForMs = this.lastAwayForMs;

    this.prevIdleMs = observation.idleForMs;
    this.prevState = observation.state;
    this.prevAway = observation.away;
    if (observation.away) this.lastAwayForMs = observation.awayForMs;

    // Bring forward a presence transition held back by its throttle window
    // before deciding what the current sample means.
    this.flushQueuedPresence();

    // First sample only establishes the baseline; never post on startup.
    if (previousAway === null) return;

    if (observation.away !== previousAway) {
      const context = this.context(
        "userPresence",
        observation,
        previousState,
        observation.away ? observation.awayForMs : previousAwayForMs,
      );
      // A throttled transition is deferred, never dropped: the next samples
      // flush it instead of leaving the host on a stale presence state.
      this.queuedPresence =
        this.post("userPresence", context) === "throttled" ? context : null;

      // A return from away is the only user input worth reporting: the user
      // was quiet for the full away timeout. Report the idle span that just
      // ended instead of the near-zero the post-input sample carries.
      // Ordinary activity, and quiet stretches below the away timeout, stay
      // silent.
      if (previousAway && !observation.away) {
        this.post(
          "userInput",
          this.context(
            "userInput",
            observation,
            previousState,
            previousAwayForMs,
            previousIdleMs ?? observation.idleForMs,
          ),
        );
      }
      return;
    }
  }

  private flushQueuedPresence(): void {
    const context = this.queuedPresence;
    if (!context) return;
    this.queuedPresence = null;
    if (this.post("userPresence", context) === "throttled") {
      this.queuedPresence = context;
    }
  }

  private context(
    event: WebhookEventName,
    observation: PresenceObservation,
    previousState: UserState | null,
    awayForMs: number | null,
    idleForMs: number = observation.idleForMs,
  ): Record<string, unknown> {
    return {
      event,
      at: new Date(observation.at).toISOString(),
      timestamp: observation.at,
      id: `mcpet-${event}-${observation.at}-${++this.sequence}`,
      state: observation.state,
      present: !observation.away,
      away: observation.away,
      previousState,
      idleForMs,
      awayForMs,
    };
  }

  private post(
    event: WebhookEventName,
    context: Record<string, unknown>,
  ): "sent" | "throttled" | "skipped" {
    const webhook = this.deps.getSettings().webhook;
    const config = webhook.events[event];
    if (!webhook.enabled || !config.enabled) return "skipped";

    const url = webhook.url.trim();
    if (!isHttpUrl(url)) {
      if (this.warnedUrl !== url) {
        this.warnedUrl = url;
        this.deps.log?.(
          `Webhook is enabled but its url is not http(s): "${url}"`,
        );
      }
      return "skipped";
    }
    this.warnedUrl = null;

    const now = Date.now();
    if (now - this.lastPostAt[event] < config.minIntervalMs) {
      return "throttled";
    }
    this.lastPostAt[event] = now;

    const rendered = renderTemplate(config.template, context);
    let body: string | undefined;
    try {
      body = JSON.stringify(rendered);
    } catch (error) {
      this.deps.log?.("Webhook template did not serialize", error);
      return "skipped";
    }
    if (body === undefined) return "skipped";
    if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
      this.deps.log?.("Webhook body exceeds 64 KiB; skipped");
      return "skipped";
    }

    void this.send(url, body, webhook.requestTimeoutMs);
    return "sent";
  }

  private async send(url: string, body: string, timeoutMs: number): Promise<void> {
    try {
      const response = await fetch(url, {
        method: "POST",
        // Event payloads can carry activity metadata; never follow a redirect
        // that would replay them somewhere else.
        redirect: "error",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        this.deps.log?.(
          `Webhook returned HTTP ${response.status}`,
          text.slice(0, 300),
        );
      }
    } catch (error) {
      this.deps.log?.("Webhook request failed", error);
    }
  }
}
