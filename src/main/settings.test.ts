import { describe, expect, it } from "vitest";
import {
  DEFAULT_AGENT_EVENT_TYPES,
  DEFAULT_CHAT,
  DEFAULT_MCP_SERVER_NAME,
  DEFAULT_SERVER,
  DEFAULT_SETTINGS,
  DEFAULT_WEBHOOK,
  MAX_APPROACH_COOLDOWN_MS,
  MAX_WEBHOOK_INTERVAL_MS,
  MIN_WEBHOOK_INTERVAL_MS,
} from "../shared/types";
import {
  defaultSettings,
  migrateLegacyConfig,
  normalizeSettings,
  projectMcpSettings,
  serializedSettings,
  type ProjectConfig,
  type StoredSettings,
} from "./settings";

const TEMPLATE = {
  type: "test.event",
  data: { idle: "{{idleForMs}}" },
};

function project(overrides: ProjectConfig = {}): ProjectConfig {
  return { ...overrides };
}

/** Malformed stored values are part of the contract under test. */
function stored(value: Record<string, unknown>): StoredSettings {
  return value as unknown as StoredSettings;
}

describe("defaultSettings", () => {
  it("returns the built-in defaults for an empty project config", () => {
    expect(defaultSettings(project())).toEqual(DEFAULT_SETTINGS);
  });

  it("applies project values and clamps bounds", () => {
    const settings = defaultSettings(
      project({
        defaultPet: "pikachu",
        scale: 99,
        server: { url: "http://127.0.0.1:9999" },
        webhook: {
          enabled: true,
          url: "http://127.0.0.1:4312/hook",
          requestTimeoutMs: 1,
          replyHeaders: { url: "X-Custom-Url", token: "bad header", device: "" },
          events: {
            userInput: { enabled: false, minIntervalMs: 10 },
            userPresence: { enabled: true, minIntervalMs: 999_999_999 },
          },
        },
        chat: {
          enabled: true,
          eventType: "bad event!",
          role: "device",
          deviceName: "  Desk pet  ",
          replyTimeoutMs: 10,
          callback: { typeField: "kind", replyType: "answer" },
        },
        agentEvents: { enabled: true, agentId: "a1", threadId: "t1" },
      }),
    );
    expect(settings.activePetId).toBe("pikachu");
    expect(settings.scale).toBe(3);
    expect(settings.server.url).toBe("http://127.0.0.1:9999");
    expect(settings.webhook.enabled).toBe(true);
    expect(settings.webhook.requestTimeoutMs).toBe(500);
    expect(settings.webhook.replyHeaders.url).toBe("X-Custom-Url");
    expect(settings.webhook.replyHeaders.token).toBe(
      DEFAULT_WEBHOOK.replyHeaders.token,
    );
    expect(settings.webhook.replyHeaders.device).toBe(
      DEFAULT_WEBHOOK.replyHeaders.device,
    );
    expect(settings.webhook.events.userInput.enabled).toBe(false);
    expect(settings.webhook.events.userInput.minIntervalMs).toBe(
      MIN_WEBHOOK_INTERVAL_MS,
    );
    expect(settings.webhook.events.userPresence.minIntervalMs).toBe(
      MAX_WEBHOOK_INTERVAL_MS,
    );
    expect(settings.chat.eventType).toBe(DEFAULT_CHAT.eventType);
    expect(settings.chat.deviceName).toBe("Desk pet");
    expect(settings.chat.replyTimeoutMs).toBe(1_000);
    expect(settings.chat.callback.typeField).toBe("kind");
    expect(settings.chat.callback.replyType).toBe("answer");
    expect(settings.chat.callback.typingType).toBe(
      DEFAULT_CHAT.callback.typingType,
    );
    expect(settings.agentEvents).toEqual({
      enabled: true,
      agentId: "a1",
      threadId: "t1",
      types: DEFAULT_AGENT_EVENT_TYPES,
    });
  });

  it("falls back to the default templates when a project omits them", () => {
    const settings = defaultSettings(
      project({
        webhook: {
          enabled: true,
          url: "http://127.0.0.1:4312/hook",
          events: { userInput: { enabled: true } },
        },
      }),
    );
    expect(settings.webhook.events.userInput.template).toEqual(
      DEFAULT_WEBHOOK.events.userInput.template,
    );
    expect(settings.webhook.events.userPresence.template).toEqual(
      DEFAULT_WEBHOOK.events.userPresence.template,
    );
  });

  it("deep-clones templates so callers cannot mutate the defaults", () => {
    const first = defaultSettings(project());
    (first.webhook.events.userInput.template as { type: string }).type =
      "mutated";

    const second = defaultSettings(project());
    expect(
      (second.webhook.events.userInput.template as { type: string }).type,
    ).toBe("mcpet.user_input");
  });

  it("freezes the shared default templates against shallow-copy mutation", () => {
    const template = DEFAULT_SETTINGS.webhook.events.userInput
      .template as { type: string };
    expect(Object.isFrozen(template)).toBe(true);
    expect(() => {
      template.type = "mutated";
    }).toThrow();
  });

  it("prefers grouped behavior values over flat legacy keys", () => {
    const settings = defaultSettings(
      project({
        awayTimeoutMs: 10_000,
        userStatus: { awayTimeoutMs: 120_000 },
        hoverAction: "jumping",
        petActions: { hover: { action: "bounce" } },
      }),
    );
    expect(settings.awayTimeoutMs).toBe(120_000);
    expect(settings.hoverAction).toBe("bounce");
  });

  it("normalizes the approach cooldown and prefers the grouped key", () => {
    expect(
      defaultSettings(
        project({
          petActions: { approach: { cooldownMs: 5_000 } },
          approachCooldownMs: 9_000,
        }),
      ).approachCooldownMs,
    ).toBe(5_000);
    expect(
      defaultSettings(project({ approachCooldownMs: 7_500 })).approachCooldownMs,
    ).toBe(7_500);
    expect(
      defaultSettings(project({ petActions: { approach: { cooldownMs: -1 } } }))
        .approachCooldownMs,
    ).toBe(0);
    expect(
      defaultSettings(
        project({ petActions: { approach: { cooldownMs: 9_999_999 } } }),
      ).approachCooldownMs,
    ).toBe(MAX_APPROACH_COOLDOWN_MS);
  });

  it("accepts legacy project keys", () => {
    const settings = defaultSettings(
      project({
        jarelaUrl: "http://127.0.0.1:8080",
        systemEventsEnabled: true,
        systemEventAgentId: "legacy-agent",
        systemEventTypes: ["task_completed"],
      }),
    );
    expect(settings.server.url).toBe("http://127.0.0.1:8080");
    expect(settings.agentEvents.enabled).toBe(true);
    expect(settings.agentEvents.agentId).toBe("legacy-agent");
    expect(settings.agentEvents.types).toEqual(["task_completed"]);
  });
});

describe("normalizeSettings", () => {
  it("merges a stored config over project defaults", () => {
    const normalized = normalizeSettings(
      stored({
        activePetId: "claude",
        scale: "2",
        alwaysOnTop: false,
        server: { url: "http://127.0.0.1:5555", threadsPath: "threads" },
        userStatus: { awayTimeoutMs: 90_000 },
        webhook: {
          enabled: true,
          url: "http://127.0.0.1:4312/api/v1/bridges/x/webhook",
          events: { userInput: { enabled: false, template: TEMPLATE } },
        },
        chat: { enabled: false, deviceName: "Desk" },
        agentEvents: { enabled: true, agentId: "a1" },
      }),
      project({ defaultPet: "pikachu", scale: 1 }),
    );
    expect(normalized.activePetId).toBe("claude");
    expect(normalized.scale).toBe(2);
    expect(normalized.alwaysOnTop).toBe(false);
    expect(normalized.server.url).toBe("http://127.0.0.1:5555");
    expect(normalized.server.threadsPath).toBe("/threads");
    expect(normalized.awayTimeoutMs).toBe(90_000);
    expect(normalized.webhook.enabled).toBe(true);
    expect(normalized.webhook.events.userInput.enabled).toBe(false);
    expect(normalized.webhook.events.userInput.template).toEqual(TEMPLATE);
    expect(normalized.chat.enabled).toBe(false);
    expect(normalized.chat.deviceName).toBe("Desk");
    expect(normalized.agentEvents.enabled).toBe(true);
    expect(normalized.agentEvents.agentId).toBe("a1");
  });

  it("accepts legacy stored keys", () => {
    const normalized = normalizeSettings(
      stored({
        jarelaUrl: "http://127.0.0.1:7777",
        jarelaWebhook: {
          enabled: true,
          url: "http://127.0.0.1:4312/hook",
        },
        systemEventsEnabled: true,
        systemEventAgentId: "legacy",
      }),
      project(),
    );
    expect(normalized.server.url).toBe("http://127.0.0.1:7777");
    expect(normalized.webhook.enabled).toBe(true);
    expect(normalized.agentEvents.enabled).toBe(true);
    expect(normalized.agentEvents.agentId).toBe("legacy");
  });

  it("ignores malformed values without throwing", () => {
    const normalized = normalizeSettings(
      stored({
        scale: "not-a-number",
        server: { url: "file:///etc/passwd", eventsPath: "has space" },
        webhook: {
          enabled: "yes",
          url: 42,
          requestTimeoutMs: "x",
          events: [],
        },
        chat: { eventType: "", callback: [] },
        agentEvents: { types: ["task_completed", "nope", "task_completed"] },
      }),
      project(),
    );
    expect(normalized.scale).toBe(DEFAULT_SETTINGS.scale);
    expect(normalized.server.url).toBe(DEFAULT_SERVER.url);
    expect(normalized.server.eventsPath).toBe(DEFAULT_SERVER.eventsPath);
    expect(normalized.webhook.enabled).toBe(DEFAULT_WEBHOOK.enabled);
    expect(normalized.webhook.url).toBe(DEFAULT_WEBHOOK.url);
    expect(normalized.webhook.requestTimeoutMs).toBe(
      DEFAULT_WEBHOOK.requestTimeoutMs,
    );
    expect(normalized.webhook.events.userInput.enabled).toBe(
      DEFAULT_WEBHOOK.events.userInput.enabled,
    );
    expect(normalized.chat.eventType).toBe(DEFAULT_CHAT.eventType);
    expect(normalized.agentEvents.types).toEqual(["task_completed"]);
  });

  it("round-trips server, webhook, chat, and agent events", () => {
    const source = normalizeSettings(
      stored({
        server: { url: "http://127.0.0.1:5555" },
        webhook: {
          enabled: true,
          url: "http://127.0.0.1:4312/api/v1/bridges/x/webhook",
          replyHeaders: { url: "X-Custom-Url" },
          events: {
            userInput: { enabled: true, minIntervalMs: 45_000, template: TEMPLATE },
            userPresence: { enabled: false },
          },
        },
        chat: { enabled: true, eventType: "mcpet.chat", deviceName: "Desk" },
        agentEvents: { enabled: true, agentId: "a1", types: ["health_alert"] },
      }),
      project(),
    );
    const restored = normalizeSettings(
      serializedSettings(source) as unknown as StoredSettings,
      project(),
    );
    expect(restored.server).toEqual(source.server);
    expect(restored.webhook).toEqual(source.webhook);
    expect(restored.chat).toEqual(source.chat);
    expect(restored.agentEvents).toEqual(source.agentEvents);
  });

  it("serializes grouped behavior keys", () => {
    const serialized = serializedSettings(defaultSettings(project())) as {
      userStatus: { awayTimeoutMs: number };
      petActions: {
        hover: { action: string };
        approach: { cooldownMs: number };
      };
    };
    expect(serialized.userStatus.awayTimeoutMs).toBe(
      DEFAULT_SETTINGS.awayTimeoutMs,
    );
    expect(serialized.petActions.hover.action).toBe(
      DEFAULT_SETTINGS.hoverAction,
    );
    expect(serialized.petActions.approach.cooldownMs).toBe(
      DEFAULT_SETTINGS.approachCooldownMs,
    );
  });
});

describe("migrateLegacyConfig", () => {
  it("maps pre-rename keys and event types", () => {
    const migrated = migrateLegacyConfig({
      activePetId: "claude",
      jarelaUrl: "http://127.0.0.1:4312",
      openJarelaOnPetClick: false,
      launchUrl: "http://127.0.0.1:4312",
      openUrlOnPetClick: false,
      jarelaWebhook: {
        enabled: true,
        url: "http://127.0.0.1:4312/api/v1/bridges/x/webhook",
        events: {
          userInput: { enabled: true, template: { type: "jarela_pet.user_input" } },
        },
      },
      systemEventsEnabled: true,
      systemEventAgentId: "a1",
    });
    expect(migrated.server).toMatchObject({ url: "http://127.0.0.1:4312" });
    expect(migrated.agentEvents).toMatchObject({
      enabled: true,
      agentId: "a1",
    });
    const webhook = migrated.webhook as {
      replyHeaders: { url: string };
      events: { userInput: { template: { type: string } } };
    };
    expect(webhook.replyHeaders.url).toBe("X-Jarela-Reply-Url");
    expect(webhook.events.userInput.template.type).toBe("mcpet.user_input");
    expect(
      (migrated.chat as { callback: { remoteField: string } }).callback.remoteField,
    ).toBe("remote_jid");
    expect(migrated).not.toHaveProperty("jarelaUrl");
    expect(migrated).not.toHaveProperty("jarelaWebhook");
    expect(migrated).not.toHaveProperty("systemEventsEnabled");
    expect(migrated).not.toHaveProperty("launchUrl");
    expect(migrated).not.toHaveProperty("openUrlOnPetClick");
    expect(migrated).not.toHaveProperty("openJarelaOnPetClick");
  });

  it("leaves unrelated strings untouched", () => {
    const migrated = migrateLegacyConfig({
      notes: "https://example.com/jarela_pet.notes",
    });
    expect(migrated.notes).toBe("https://example.com/jarela_pet.notes");
  });
});

describe("projectMcpSettings", () => {
  it("uses the project server name", () => {
    expect(projectMcpSettings(project({ mcp: { serverName: "  desk-pet  " } })))
      .toEqual({ serverName: "desk-pet" });
  });

  it("falls back to the default server name", () => {
    expect(projectMcpSettings(project()).serverName).toBe(
      DEFAULT_MCP_SERVER_NAME,
    );
    expect(
      projectMcpSettings(project({ mcp: { serverName: "   " } })).serverName,
    ).toBe(DEFAULT_MCP_SERVER_NAME);
  });
});
