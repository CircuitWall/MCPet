import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CHAT,
  DEFAULT_WEBHOOK,
  type PetChatEvent,
  type PetSettings,
} from "../shared/types";
import { PetChat } from "./chat";

const WEBHOOK_URL = "http://127.0.0.1:4312/api/v1/bridges/b1/webhook";
const EVENT = "mcpet.chat";
const CALLBACK = { url: "http://127.0.0.1:4380/api/chat/callback", token: "tok" };

function settings(overrides: {
  url?: string;
  chat?: Partial<typeof DEFAULT_CHAT>;
} = {}): PetSettings {
  return {
    webhook: {
      ...DEFAULT_WEBHOOK,
      enabled: true,
      url: overrides.url ?? WEBHOOK_URL,
      events: DEFAULT_WEBHOOK.events,
    },
    chat: {
      ...DEFAULT_CHAT,
      eventType: EVENT,
      ...(overrides.chat ?? {}),
    },
  } as unknown as PetSettings;
}

function jsonResponse(body: unknown, status = 202): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Fetch double with typed arguments so request assertions stay checked. */
function webhookFetch(
  body: unknown = { accepted: true, routed: true },
  status = 202,
): ReturnType<typeof vi.fn> {
  return vi.fn(async (_url: string, _init?: RequestInit) =>
    jsonResponse(body, status),
  );
}

function createChat(
  fetchMock: ReturnType<typeof vi.fn>,
  options: {
    url?: string;
    chat?: Partial<typeof DEFAULT_CHAT>;
    callback?: typeof CALLBACK | null;
    settings?: PetSettings;
  } = {},
): { chat: PetChat; events: PetChatEvent[] } {
  vi.stubGlobal("fetch", fetchMock);
  const events: PetChatEvent[] = [];
  const chat = new PetChat({
    getSettings: () =>
      options.settings ??
      settings({ url: options.url, chat: options.chat }),
    getCallbackTarget: () =>
      options.callback === undefined ? CALLBACK : options.callback,
    emit: (event) => events.push(event),
  });
  return { chat, events };
}

function reply(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { type: "reply", remote_id: EVENT, text: "hello", ...overrides };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("PetChat.send", () => {
  it("posts the configured chat event with reply headers", () => {
    const fetchMock = webhookFetch();
    const { chat } = createChat(fetchMock);

    void chat.send("hello");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(WEBHOOK_URL);
    expect(init.redirect).toBe("error");
    const headers = init.headers as Record<string, string>;
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["X-Reply-Url"]).toBe(CALLBACK.url);
    expect(headers["X-Reply-Token"]).toBe(CALLBACK.token);
    expect(headers["X-Device-Name"]).toBe(DEFAULT_CHAT.deviceName);

    const body = JSON.parse(String(init.body)) as {
      type: string;
      role: string;
      id: string;
      data: { text: string; at: string };
    };
    expect(body.type).toBe(EVENT);
    expect(body.role).toBe(DEFAULT_CHAT.role);
    expect(body.id).toMatch(/^mcpet-chat-/);
    expect(body.data.text).toBe("hello");
    expect(Number.isNaN(Date.parse(body.data.at))).toBe(false);

    expect(chat.handleCallback(reply({ text: "**hi**" }))).toBe(true);
  });

  it("uses configurable event and callback field names", () => {
    const custom = createChat(webhookFetch(), {
      chat: {
        eventType: "custom.talk",
        role: "companion",
        deviceName: "DeskPet",
        callback: {
          typeField: "kind",
          replyType: "answer",
          typingType: "busy",
          textField: "body",
          remoteField: "conversation",
          deliveryIdField: "request",
        },
      },
    });
    void custom.chat.send("hi");
    const requestInit = (vi.mocked(fetch).mock.calls[0] as unknown as [
      string,
      RequestInit,
    ])[1];
    const body = JSON.parse(String(requestInit.body)) as {
      type: string;
      role: string;
    };
    expect(body.type).toBe("custom.talk");
    expect(body.role).toBe("companion");
    expect(requestInit.headers).toMatchObject({ "X-Device-Name": "DeskPet" });

    expect(
      custom.chat.handleCallback({
        kind: "answer",
        conversation: "custom.talk",
        body: "custom reply",
      }),
    ).toBe(true);
  });

  it("forwards the callback text and finishes the turn once", async () => {
    const fetchMock = webhookFetch();
    const { chat, events } = createChat(fetchMock);

    const promise = chat.send("hello");
    expect(chat.handleCallback(reply({ text: "first" }))).toBe(true);
    expect(chat.handleCallback(reply({ text: "duplicate" }))).toBe(false);
    await expect(promise).resolves.toEqual({ ok: true });
    expect(events).toEqual([
      { type: "delta", text: "first" },
      { type: "done" },
    ]);
  });

  it("accepts a reply that arrives before the webhook response resolves", async () => {
    let resolveFetch!: (response: Response) => void;
    const fetchMock = vi.fn(
      (_url: string, _init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const { chat, events } = createChat(fetchMock);

    const promise = chat.send("hello");
    chat.handleCallback(reply({ text: "early" }));
    resolveFetch(jsonResponse({ accepted: true, routed: true }));
    await expect(promise).resolves.toEqual({ ok: true });
    expect(events).toEqual([
      { type: "delta", text: "early" },
      { type: "done" },
    ]);
  });

  it("ignores callbacks for other remote ids", async () => {
    const fetchMock = webhookFetch();
    const { chat, events } = createChat(fetchMock);
    const promise = chat.send("hello");
    expect(chat.handleCallback(reply({ remote_id: "other", text: "no" }))).toBe(
      false,
    );
    chat.handleCallback(reply({ text: "yes" }));
    await promise;
    expect(events).toEqual([
      { type: "delta", text: "yes" },
      { type: "done" },
    ]);
  });

  it("matches a callback delivery id when the bridge echoes one", async () => {
    const fetchMock = webhookFetch();
    const { chat } = createChat(fetchMock);
    const promise = chat.send("hello");
    const request = fetchMock.mock.calls[0][1] as RequestInit;
    const id = (JSON.parse(String(request.body)) as { id: string }).id;

    expect(
      chat.handleCallback(reply({ text: "stale", delivery_id: `${id}-older` })),
    ).toBe(false);
    expect(chat.handleCallback(reply({ text: "current", delivery_id: id }))).toBe(
      true,
    );
    await expect(promise).resolves.toEqual({ ok: true });
  });

  it("allows a follow-up once an early callback settles the turn", async () => {
    const deferred: Array<(response: Response) => void> = [];
    const fetchMock = vi.fn(
      (_url: string, _init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          deferred.push(resolve);
        }),
    );
    const { chat } = createChat(fetchMock);

    const first = chat.send("one");
    chat.handleCallback(reply({ text: "first reply" }));
    const second = chat.send("two");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    chat.handleCallback(reply({ text: "second reply" }));
    for (const resolve of deferred) {
      resolve(jsonResponse({ accepted: true, routed: true }));
    }
    await expect(first).resolves.toEqual({ ok: true });
    await expect(second).resolves.toEqual({ ok: true });
  });

  it("reports an unrouted event instead of waiting", async () => {
    const fetchMock = webhookFetch({ accepted: true, routed: false });
    const { chat, events } = createChat(fetchMock);
    const result = await chat.send("hello");
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/No route matches/);
    expect(events).toEqual([
      { type: "error", message: "No route matches mcpet.chat." },
    ]);
  });

  it("reports an HTTP failure from the webhook", async () => {
    const fetchMock = webhookFetch({ error: "bad" }, 400);
    const { chat } = createChat(fetchMock);
    const result = await chat.send("hello");
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/HTTP 400/);
  });

  it("requires a loopback webhook URL and a callback target", async () => {
    const fetchMock = vi.fn();
    const noUrl = createChat(fetchMock, { url: "" });
    await expect(noUrl.chat.send("hello")).resolves.toMatchObject({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();

    const remote = createChat(fetchMock, {
      url: "http://10.0.0.5:4312/api/v1/bridges/b1/webhook",
    });
    const remoteResult = await remote.chat.send("hello");
    expect(remoteResult.ok).toBe(false);
    expect(remoteResult.error).toMatch(/loopback/);
    expect(fetchMock).not.toHaveBeenCalled();

    const noCallback = createChat(fetchMock, { callback: null });
    await expect(noCallback.chat.send("hello")).resolves.toMatchObject({
      ok: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("honours the chat enabled flag", async () => {
    const fetchMock = vi.fn();
    const { chat } = createChat(fetchMock, { chat: { enabled: false } });
    const result = await chat.send("hello");
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/disabled/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a second message while a reply is pending", async () => {
    let resolveFetch!: (response: Response) => void;
    const fetchMock = vi.fn(
      (_url: string, _init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const { chat } = createChat(fetchMock);
    const first = chat.send("one");
    await expect(chat.send("two")).resolves.toEqual({
      ok: false,
      error: "the pet is still replying",
    });
    chat.handleCallback(reply({ text: "done" }));
    resolveFetch(jsonResponse({ accepted: true, routed: true }));
    await expect(first).resolves.toEqual({ ok: true });
  });

  it("times out when no callback arrives", async () => {
    vi.useFakeTimers();
    const fetchMock = webhookFetch();
    const { chat, events } = createChat(fetchMock);

    const promise = chat.send("hello");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(DEFAULT_CHAT.replyTimeoutMs);
    await expect(promise).resolves.toEqual({
      ok: false,
      error: "The host did not reply in time.",
    });
    expect(events).toEqual([
      { type: "error", message: "The host did not reply in time." },
    ]);
  });

  it("rejects an empty message without emitting", async () => {
    const fetchMock = vi.fn();
    const { chat, events } = createChat(fetchMock);
    await expect(chat.send("   ")).resolves.toEqual({
      ok: false,
      error: "message is empty",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });
});
