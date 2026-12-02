import { afterEach, describe, expect, it, vi } from "vitest";
import type { PetSettings } from "../shared/types";
import {
  WebhookClient,
  renderTemplate,
  type PresenceObservation,
} from "./webhook";

const URL = "http://127.0.0.1:4312/api/v1/bridges/b1/webhook";

function settings(overrides: {
  enabled?: boolean;
  url?: string;
  userInput?: { enabled?: boolean; minIntervalMs?: number };
  userPresence?: { enabled?: boolean; minIntervalMs?: number };
} = {}): PetSettings {
  return {
    webhook: {
      enabled: overrides.enabled ?? true,
      url: overrides.url ?? URL,
      requestTimeoutMs: 5_000,
      replyHeaders: {
        url: "X-Reply-Url",
        token: "X-Reply-Token",
        device: "X-Device-Name",
      },
      events: {
        userInput: {
          enabled: overrides.userInput?.enabled ?? true,
          minIntervalMs: overrides.userInput?.minIntervalMs ?? 0,
          template: {
            type: "input",
            data: {
              idle: "{{idleForMs}}",
              state: "{{state}}",
              previous: "{{previousState}}",
              present: "{{present}}",
            },
          },
        },
        userPresence: {
          enabled: overrides.userPresence?.enabled ?? true,
          minIntervalMs: overrides.userPresence?.minIntervalMs ?? 0,
          template: {
            type: "presence",
            data: {
              state: "{{state}}",
              previous: "{{previousState}}",
              present: "{{present}}",
              awayForMs: "{{awayForMs}}",
            },
          },
        },
      },
    },
  } as unknown as PetSettings;
}

function observation(overrides: Partial<PresenceObservation>): PresenceObservation {
  return {
    state: "active",
    away: false,
    idleForMs: 0,
    awayForMs: null,
    at: 1_000,
    ...overrides,
  };
}

function fetchMock(): ReturnType<typeof vi.fn> {
  return vi.fn(async () => new Response("{}", { status: 202 }));
}

function setUp(
  fetch: ReturnType<typeof vi.fn>,
  settingsValue = settings(),
): { client: WebhookClient; log: ReturnType<typeof vi.fn> } {
  vi.stubGlobal("fetch", fetch);
  const log = vi.fn();
  const client = new WebhookClient({
    getSettings: () => settingsValue,
    log,
  });
  return { client, log };
}

function postedBodies(fetch: ReturnType<typeof vi.fn>): unknown[] {
  return fetch.mock.calls.map(([, init]) =>
    JSON.parse(String((init as RequestInit).body)),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("renderTemplate", () => {
  it("keeps the JSON type of a whole-string placeholder", () => {
    expect(renderTemplate("{{idleForMs}}", { idleForMs: 0 })).toBe(0);
    expect(renderTemplate("{{present}}", { present: false })).toBe(false);
    expect(renderTemplate("{{previousState}}", { previousState: null })).toBeNull();
    expect(renderTemplate(" {{idleForMs}} ", { idleForMs: 12 })).toBe(12);
  });

  it("interpolates embedded placeholders as text", () => {
    expect(
      renderTemplate("state={{state}} idle={{idleForMs}}ms", {
        state: "active",
        idleForMs: 1200,
      }),
    ).toBe("state=active idle=1200ms");
  });

  it("leaves unknown placeholders untouched", () => {
    expect(renderTemplate("{{unknown}}/{{state}}", { state: "away" })).toBe(
      "{{unknown}}/away",
    );
  });

  it("renders objects and arrays recursively", () => {
    expect(
      renderTemplate(
        {
          type: "x",
          data: { idle: "{{idleForMs}}", states: ["{{state}}", "{{state}}"] },
        },
        { idleForMs: 3, state: "idle" },
      ),
    ).toEqual({ type: "x", data: { idle: 3, states: ["idle", "idle"] } });
  });

  it("passes numbers, booleans, and null through unchanged", () => {
    expect(renderTemplate(42, {})).toBe(42);
    expect(renderTemplate(null, {})).toBeNull();
    expect(renderTemplate(true, {})).toBe(true);
  });
});

describe("WebhookClient", () => {
  it("never posts on the first observation", () => {
    const fetch = fetchMock();
    const { client } = setUp(fetch);
    client.observe(observation({ away: true, state: "away", idleForMs: 300_000 }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("posts presence transitions with rendered types", async () => {
    const fetch = fetchMock();
    const { client } = setUp(fetch);

    client.observe(observation({ state: "active" }));
    client.observe(observation({ state: "away", away: true, idleForMs: 300_000, awayForMs: 0, at: 2_000 }));
    client.observe(observation({ state: "away", away: true, idleForMs: 400_000, awayForMs: 100_000, at: 3_000 }));
    client.observe(observation({ state: "active", at: 4_000 }));

    const bodies = postedBodies(fetch);
    expect(bodies).toEqual([
      {
        type: "presence",
        data: {
          state: "away",
          previous: "active",
          present: false,
          awayForMs: 0,
        },
      },
      {
        type: "presence",
        data: {
          state: "active",
          previous: "away",
          present: true,
          awayForMs: 100_000,
        },
      },
      {
        type: "input",
        data: {
          idle: 400_000,
          state: "active",
          previous: "away",
          present: true,
        },
      },
    ]);
    expect(fetch).toHaveBeenCalledWith(
      URL,
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("defers a throttled presence transition instead of dropping it", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000_000));
    const fetch = fetchMock();
    const { client } = setUp(
      fetch,
      settings({ userPresence: { minIntervalMs: 1_000 } }),
    );

    client.observe(observation({ state: "active" }));
    client.observe(
      observation({
        state: "away",
        away: true,
        idleForMs: 300_000,
        awayForMs: 0,
        at: 2_000,
      }),
    );
    expect(fetch).toHaveBeenCalledTimes(1);

    // The return happens inside the presence throttle window. The input
    // event is independent of that throttle and posts immediately.
    vi.setSystemTime(new Date(1_000_400));
    client.observe(observation({ state: "active", at: 3_000 }));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(postedBodies(fetch)[1]).toEqual({
      type: "input",
      data: {
        idle: 300_000,
        state: "active",
        previous: "away",
        present: true,
      },
    });

    // The next sample inside the window flushes the deferred transition.
    vi.setSystemTime(new Date(1_001_000));
    client.observe(observation({ state: "active", at: 4_000 }));
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(postedBodies(fetch)[2]).toEqual({
      type: "presence",
      data: {
        state: "active",
        previous: "away",
        present: true,
        awayForMs: 0,
      },
    });
  });

  it("does not post input for a quiet stretch below the away timeout", () => {
    const fetch = fetchMock();
    const { client } = setUp(fetch);

    client.observe(observation({ state: "idle", idleForMs: 65_000, at: 1_000 }));
    client.observe(observation({ state: "idle", idleForMs: 65_500, at: 1_500 }));
    client.observe(observation({ state: "active", idleForMs: 0, at: 2_000 }));
    client.observe(observation({ idleForMs: 5_000, at: 2_500 }));
    client.observe(observation({ idleForMs: 0, at: 3_000 }));

    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not post while the user stays active", () => {
    const fetch = fetchMock();
    const { client } = setUp(fetch);

    client.observe(observation({ idleForMs: 5_000, at: 1_000 }));
    client.observe(observation({ idleForMs: 0, at: 1_500 }));
    client.observe(observation({ idleForMs: 5_000, at: 2_000 }));
    client.observe(observation({ idleForMs: 0, at: 2_500 }));

    expect(fetch).not.toHaveBeenCalled();
  });

  it("throttles user input by minIntervalMs", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000_000));
    const fetch = fetchMock();
    const { client } = setUp(
      fetch,
      settings({ userInput: { minIntervalMs: 30_000 } }),
    );
    const inputs = () =>
      postedBodies(fetch).filter(
        (body) => (body as { type?: string }).type === "input",
      );

    client.observe(observation({ state: "active" }));
    client.observe(
      observation({ state: "away", away: true, idleForMs: 300_000 }),
    );
    client.observe(observation({ state: "active", idleForMs: 0 }));
    expect(inputs()).toHaveLength(1);

    vi.setSystemTime(new Date(1_010_000));
    client.observe(
      observation({ state: "away", away: true, idleForMs: 300_000 }),
    );
    client.observe(observation({ state: "active", idleForMs: 0 }));
    expect(inputs()).toHaveLength(1);

    vi.setSystemTime(new Date(1_040_000));
    client.observe(
      observation({ state: "away", away: true, idleForMs: 300_000 }),
    );
    client.observe(observation({ state: "active", idleForMs: 0 }));
    expect(inputs()).toHaveLength(2);
  });

  it("does not post input while the user is away", () => {
    const fetch = fetchMock();
    const { client } = setUp(fetch);

    client.observe(observation({ away: true, state: "away", idleForMs: 300_000 }));
    client.observe(observation({ away: true, state: "away", idleForMs: 0 }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("respects the per-event enabled flags and the master switch", () => {
    const fetch = fetchMock();
    const disabled = setUp(
      fetch,
      settings({ userInput: { enabled: false } }),
    ).client;
    disabled.observe(observation({ state: "active" }));
    disabled.observe(
      observation({ state: "away", away: true, idleForMs: 300_000 }),
    );
    disabled.observe(observation({ state: "active", idleForMs: 0 }));
    const bodies = postedBodies(fetch);
    expect(bodies).toHaveLength(2);
    expect(bodies.every((body) => (body as { type?: string }).type === "presence"))
      .toBe(true);

    const other = fetchMock();
    const { client } = setUp(other, settings({ enabled: false }));
    client.observe(observation({ state: "active" }));
    client.observe(
      observation({ state: "away", away: true, idleForMs: 300_000 }),
    );
    client.observe(observation({ state: "active", idleForMs: 0 }));
    expect(other).not.toHaveBeenCalled();
  });

  it("warns once about an invalid URL and skips posts", () => {
    const fetch = fetchMock();
    const { client, log } = setUp(fetch, settings({ url: "" }));

    client.observe(observation({ state: "active" }));
    client.observe(
      observation({ away: true, state: "away", idleForMs: 300_000 }),
    );
    client.observe(observation({ state: "active", idleForMs: 0 }));
    client.observe(
      observation({ away: true, state: "away", idleForMs: 300_000 }),
    );
    client.observe(observation({ state: "active", idleForMs: 0 }));

    expect(fetch).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).toMatch(/url is not http/);
  });
});
