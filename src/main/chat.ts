import type { PetChatEvent, PetSettings } from "../shared/types";

export interface ChatCallbackTarget {
  url: string;
  token: string;
}

export interface ChatDeps {
  getSettings(): PetSettings;
  emit(event: PetChatEvent): void;
  /** Loopback callback the bridge posts replies to; null until the API is up. */
  getCallbackTarget(): ChatCallbackTarget | null;
}

const MAX_MESSAGE_CHARS = 8_000;

interface PendingReply {
  id: string;
  promise: Promise<{ ok: boolean; error?: string }>;
  resolve(result: { ok: boolean; error?: string }): void;
  timer: ReturnType<typeof setTimeout>;
  settled: boolean;
}

/**
 * The reply callback posts to a loopback control API, so the bridge must be
 * local too; a remote webhook URL would only leak the control token.
 */
function isLoopbackHttpUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    return (
      host === "127.0.0.1" ||
      host === "localhost" ||
      host === "[::1]" ||
      host === "::1"
    );
  } catch {
    return false;
  }
}

/**
 * Talks to an agent through a configurable webhook bridge and receives the
 * reply on the bridge's per-delivery callback.
 *
 * The pet never writes to host threads: it posts one chat event (event type,
 * role, and device label from `chat`) with the reply headers from `webhook`,
 * and the routed agent answers through the callback URL. Delivery is
 * final-text only unless the bridge streams deltas.
 */
export class PetChat {
  private pending: PendingReply | null = null;
  private sequence = 0;

  constructor(private readonly deps: ChatDeps) {}

  async send(text: string): Promise<{ ok: boolean; error?: string }> {
    const message = text.trim().slice(0, MAX_MESSAGE_CHARS);
    if (!message) return { ok: false, error: "message is empty" };
    if (this.pending) {
      this.emit({ type: "error", message: "The pet is still replying." });
      return { ok: false, error: "the pet is still replying" };
    }

    const settings = this.deps.getSettings();
    const { chat, webhook } = settings;
    const webhookUrl = webhook.url.trim();
    const callback = this.deps.getCallbackTarget();
    if (!chat.enabled) {
      const error = "Pet chat is disabled (chat.enabled).";
      this.emit({ type: "error", message: error });
      return { ok: false, error };
    }
    if (!isLoopbackHttpUrl(webhookUrl)) {
      const error = "Pet chat needs a loopback webhook URL (webhook.url).";
      this.emit({ type: "error", message: error });
      return { ok: false, error };
    }
    if (!callback) {
      const error = "The pet control API is not ready yet.";
      this.emit({ type: "error", message: error });
      return { ok: false, error };
    }

    const id = `mcpet-chat-${Date.now()}-${++this.sequence}`;
    const pending = this.createPending(id, chat.replyTimeoutMs);
    try {
      const response = await fetch(webhookUrl, {
        method: "POST",
        redirect: "error",
        headers: {
          "content-type": "application/json",
          [webhook.replyHeaders.url]: callback.url,
          [webhook.replyHeaders.token]: callback.token,
          [webhook.replyHeaders.device]: chat.deviceName,
        },
        body: JSON.stringify({
          type: chat.eventType,
          role: chat.role,
          data: { text: message, at: new Date().toISOString() },
          id,
        }),
        signal: AbortSignal.timeout(webhook.requestTimeoutMs),
      });

      let result: Record<string, unknown> | null = null;
      try {
        const parsed = (await response.json()) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          result = parsed as Record<string, unknown>;
        }
      } catch {
        // A non-JSON body is treated as a transport failure below.
      }

      if (!response.ok) {
        throw new Error(`Webhook returned HTTP ${response.status}`);
      }
      if (result?.accepted !== true) {
        throw new Error("The webhook bridge is not running.");
      }
      if (result?.routed !== true) {
        throw new Error(`No route matches ${chat.eventType}.`);
      }

      return await pending.promise;
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      const message =
        /fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|timed out|timeout|aborted/i.test(
          raw,
        )
          ? "Could not reach the host. Is it running?"
          : raw;
      this.settleError(message);
      return { ok: false, error: message };
    } finally {
      clearTimeout(pending.timer);
      // A callback can settle this turn before the POST resolves; a
      // follow-up may already own `pending`. Never clear the successor.
      if (this.pending === pending) this.pending = null;
    }
  }

  /**
   * Handle a bridge callback. Field names come from `chat.callback`, so the
   * receiver owns the wire schema. Returns true when the payload belonged to
   * the in-flight chat turn (including duplicates that are ignored).
   */
  handleCallback(payload: Record<string, unknown>): boolean {
    const settings = this.deps.getSettings();
    const { chat } = settings;
    const fields = chat.callback;
    const kind = payload[fields.typeField];
    const remote = payload[fields.remoteField];
    if (kind === fields.typingType) {
      return remote === chat.eventType && this.pending !== null;
    }
    if (kind !== fields.replyType) return false;
    if (remote !== chat.eventType) return false;
    const pending = this.pending;
    if (!pending || pending.settled) return false;
    // When the bridge echoes the triggering delivery id, a late reply from an
    // older turn cannot settle this one.
    const deliveryId = payload[fields.deliveryIdField];
    if (
      typeof deliveryId === "string" &&
      deliveryId.length > 0 &&
      deliveryId !== pending.id
    ) {
      return false;
    }

    const text = payload[fields.textField];
    if (typeof text === "string" && text) {
      this.emit({ type: "delta", text });
    }
    pending.settled = true;
    clearTimeout(pending.timer);
    this.pending = null;
    this.emit({ type: "done" });
    pending.resolve({ ok: true });
    return true;
  }

  private createPending(id: string, timeoutMs: number): PendingReply {
    let resolve!: (result: { ok: boolean; error?: string }) => void;
    const promise = new Promise<{ ok: boolean; error?: string }>((settle) => {
      resolve = settle;
    });
    const pending: PendingReply = {
      id,
      promise,
      resolve,
      settled: false,
      timer: setTimeout(() => {
        this.settleError("The host did not reply in time.");
      }, timeoutMs),
    };
    this.pending = pending;
    return pending;
  }

  /** Emit to the renderer without letting a closing window break the turn. */
  private emit(event: PetChatEvent): void {
    try {
      this.deps.emit(event);
    } catch {
      // The frame may be gone; the turn state still has to settle.
    }
  }

  private settleError(message: string): void {
    const pending = this.pending;
    if (!pending || pending.settled) return;
    pending.settled = true;
    clearTimeout(pending.timer);
    this.pending = null;
    this.emit({ type: "error", message });
    pending.resolve({ ok: false, error: message });
  }
}
